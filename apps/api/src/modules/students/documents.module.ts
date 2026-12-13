import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Post,
  StreamableFile,
} from '@nestjs/common';
import { sql } from 'kysely';
import { documentUploadSchema, type DocumentUploadInput, type StudentDocument } from '@sms/shared';
import { assertCanInSchool, currentTenant, currentUser } from '../../common/context.js';
import { parseBody, parseId } from '../../common/http.js';
import { assertClassInScope, classScope, requireSchool } from '../../common/scope.js';
import { Db, one, rows, type Trx } from '../../db/database.js';
import { recordAudit } from '../audit/audit.js';

const MAX_BYTES = 5 * 1024 * 1024;

/**
 * File bodies on disk, keyed by tenant. The same interface moves to S3-compatible object storage in D7:
 * only this class changes, and the storage key in the database stays the same shape.
 */
@Injectable()
export class FileStorage {
  private readonly root = process.env.FILE_STORAGE_DIR ?? join(process.cwd(), 'var', 'files');

  private path(key: string): string {
    if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(key)) throw new NotFoundException('Not found');
    return join(this.root, key);
  }

  async put(tenantId: string, id: string, body: Buffer): Promise<string> {
    const key = `${tenantId}/${id}`;
    await mkdir(join(this.root, tenantId), { recursive: true });
    await writeFile(this.path(key), body);
    return key;
  }

  get(key: string): Promise<Buffer> {
    return readFile(this.path(key));
  }

  async remove(key: string): Promise<void> {
    await unlink(this.path(key)).catch(() => undefined);
  }
}

@Injectable()
export class DocumentsService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(FileStorage) private readonly storage: FileStorage,
  ) {}

  list(studentId: string): Promise<StudentDocument[]> {
    return this.db.tx(async (trx) => {
      await this.loadStudent(trx, studentId, 'student.read');
      return rows(
        trx,
        sql<StudentDocument>`
          select d.id, d.kind, d.file_name as "fileName", d.content_type as "contentType", d.size,
                 u.full_name as "uploadedBy", d.created_at::text as "createdAt"
          from app.student_document d
          left join app.user_account u on u.tenant_id = d.tenant_id and u.id = d.uploaded_by
          where d.student_id = ${studentId} order by d.created_at desc`,
      );
    });
  }

  async upload(studentId: string, input: DocumentUploadInput): Promise<{ id: string }> {
    const tenant = currentTenant();
    const body = Buffer.from(input.data, 'base64');
    if (body.length === 0 || body.length > MAX_BYTES) throw new BadRequestException('Files can be up to 5 MB');
    return this.db.tx(async (trx) => {
      const student = await this.loadStudent(trx, studentId, 'document.manage');
      const doc = await one(
        trx,
        sql<{ id: string }>`
          insert into app.student_document (tenant_id, id, school_id, student_id, kind, file_name, content_type, size, storage_key, uploaded_by)
          values (${tenant.id}, gen_random_uuid(), ${student.schoolId}, ${studentId}, ${input.kind}, ${input.fileName}, ${input.contentType}, ${body.length}, 'pending', ${currentUser().id})
          returning id`,
      );
      const key = await this.storage.put(tenant.id, doc!.id, body);
      await sql`update app.student_document set storage_key = ${key} where id = ${doc!.id}`.execute(trx);
      await recordAudit(trx, tenant.id, { action: 'document.upload', entity: 'student', entityId: studentId, schoolId: student.schoolId, detail: { kind: input.kind, size: body.length } });
      return { id: doc!.id };
    });
  }

  /** Reads of documents are audited: files often hold identity papers. */
  async download(documentId: string): Promise<{ file: Buffer; fileName: string; contentType: string }> {
    const tenant = currentTenant();
    return this.db.tx(async (trx) => {
      const doc = await one(
        trx,
        sql<{ id: string; studentId: string; key: string; fileName: string; contentType: string }>`
          select id, student_id as "studentId", storage_key as key, file_name as "fileName", content_type as "contentType"
          from app.student_document where id = ${documentId}`,
      );
      if (!doc || doc.key === 'pending') throw new NotFoundException('Not found');
      const student = await this.loadStudent(trx, doc.studentId, 'student.read');
      await recordAudit(trx, tenant.id, { action: 'document.read', entity: 'student', entityId: doc.studentId, schoolId: student.schoolId, detail: { documentId } });
      return { file: await this.storage.get(doc.key), fileName: doc.fileName, contentType: doc.contentType };
    });
  }

  async remove(documentId: string): Promise<void> {
    const tenant = currentTenant();
    await this.db.tx(async (trx) => {
      const doc = await one(trx, sql<{ id: string; studentId: string; key: string }>`select id, student_id as "studentId", storage_key as key from app.student_document where id = ${documentId}`);
      if (!doc) throw new NotFoundException('Not found');
      const student = await this.loadStudent(trx, doc.studentId, 'document.manage');
      await sql`delete from app.student_document where id = ${documentId}`.execute(trx);
      await this.storage.remove(doc.key);
      await recordAudit(trx, tenant.id, { action: 'document.delete', entity: 'student', entityId: doc.studentId, schoolId: student.schoolId, detail: { documentId } });
    });
  }

  /** The same reach rules as the student record: role plus, for teachers, their own classes only. */
  private async loadStudent(trx: Trx, studentId: string, permission: 'student.read' | 'document.manage') {
    const student = await one(
      trx,
      sql<{ id: string; schoolId: string; classId: string | null }>`
        select s.id, s.school_id as "schoolId", e.class_id as "classId"
        from app.student s
        left join app.enrolment e on e.tenant_id = s.tenant_id and e.student_id = s.id and e.ends_on is null
        where s.id = ${studentId}`,
    );
    if (!student) throw new NotFoundException('Not found');
    await requireSchool(trx, student.schoolId);
    assertClassInScope(await classScope(trx, permission, student.schoolId), student.classId);
    return student;
  }
}

@Controller('students/:studentId/documents')
export class DocumentsController {
  constructor(@Inject(DocumentsService) private readonly documents: DocumentsService) {}

  @Get()
  list(@Param('studentId') studentId: string) {
    return this.documents.list(parseId(studentId));
  }

  @Post()
  upload(@Param('studentId') studentId: string, @Body() body: unknown) {
    return this.documents.upload(parseId(studentId), parseBody(documentUploadSchema, body));
  }

  @Get(':documentId')
  @Header('Cache-Control', 'no-store')
  async download(@Param('studentId') studentId: string, @Param('documentId') documentId: string) {
    parseId(studentId);
    const doc = await this.documents.download(parseId(documentId));
    return new StreamableFile(doc.file, {
      type: doc.contentType,
      disposition: `attachment; filename="${doc.fileName.replace(/[^\w. -]/g, '_')}"`,
    });
  }

  @Delete(':documentId')
  @HttpCode(204)
  remove(@Param('studentId') studentId: string, @Param('documentId') documentId: string) {
    parseId(studentId);
    return this.documents.remove(parseId(documentId));
  }
}

@Module({ controllers: [DocumentsController], providers: [DocumentsService, FileStorage] })
export class DocumentsModule {}
