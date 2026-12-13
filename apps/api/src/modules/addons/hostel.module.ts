import { Body, ConflictException, Controller, Get, HttpCode, Inject, Injectable, Module, NotFoundException, Param, Post } from '@nestjs/common';
import { sql } from 'kysely';
import { allocationSchema, maintenanceSchema, roomSchema, visitorSchema, type MaintenanceRow, type RoomRow, type VisitorRow } from '@sms/shared';
import { assertCanInSchool, currentTenant } from '../../common/context.js';
import { parseBody, parseId } from '../../common/http.js';
import { isDuplicate, requireModule, requireSchool } from '../../common/scope.js';
import { Db, one, rows, type Trx } from '../../db/database.js';
import { recordAudit } from '../audit/audit.js';

/** Hostel: rooms and allocations, the visitor book, maintenance requests. */
@Injectable()
export class HostelService {
  constructor(@Inject(Db) private readonly db: Db) {}

  private async enter(trx: Trx, schoolId: string) {
    assertCanInSchool('hostel.manage', schoolId);
    await requireSchool(trx, schoolId);
    await requireModule(trx, schoolId, 'hostel');
  }

  rooms(schoolId: string): Promise<RoomRow[]> {
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      const roomsList = await rows(
        trx,
        sql<Omit<RoomRow, 'occupants'>>`
          select r.id, r.name, r.capacity,
                 (select count(*)::int from app.maintenance_request m where m.room_id = r.id and m.status = 'open') as "openIssues"
          from app.hostel_room r where r.school_id = ${schoolId} order by r.name`,
      );
      const occupants = await rows(
        trx,
        sql<RoomRow['occupants'][number] & { roomId: string }>`
          select a.room_id as "roomId", a.student_id as "studentId", s.first_name || ' ' || s.last_name as name, a.from_date::text as since
          from app.hostel_allocation a join app.student s on s.tenant_id = a.tenant_id and s.id = a.student_id
          where a.school_id = ${schoolId} and a.to_date is null order by s.last_name`,
      );
      return roomsList.map((r) => ({ ...r, occupants: occupants.filter((o) => o.roomId === r.id).map(({ roomId: _r, ...o }) => o) }));
    });
  }

  async addRoom(schoolId: string, input: { name: string; capacity: number }): Promise<{ id: string }> {
    const tenant = currentTenant();
    try {
      return await this.db.tx(async (trx) => {
        await this.enter(trx, schoolId);
        const room = await one(
          trx,
          sql<{ id: string }>`insert into app.hostel_room (tenant_id, school_id, name, capacity) values (${tenant.id}, ${schoolId}, ${input.name}, ${input.capacity}) returning id`,
        );
        await recordAudit(trx, tenant.id, { action: 'hostel.room_add', entity: 'room', entityId: room!.id, schoolId });
        return room!;
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException('A room with that name already exists');
      throw err;
    }
  }

  /** Allocating closes any open allocation elsewhere, so history survives moves, like enrolment. */
  async allocate(schoolId: string, input: { studentId: string; roomId: string; fromDate: string }): Promise<void> {
    const tenant = currentTenant();
    await this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      const room = await one(
        trx,
        sql<{ id: string; capacity: number; occupants: number }>`
          select r.id, r.capacity, (select count(*)::int from app.hostel_allocation a where a.room_id = r.id and a.to_date is null) as occupants
          from app.hostel_room r where r.id = ${input.roomId} and r.school_id = ${schoolId} for update`,
      );
      if (!room) throw new NotFoundException('Not found');
      if (room.occupants >= room.capacity) throw new ConflictException('That room is full');
      const student = await one(trx, sql<{ id: string }>`select id from app.student where id = ${input.studentId} and school_id = ${schoolId} and status = 'enrolled'`);
      if (!student) throw new NotFoundException('Not found');
      await sql`update app.hostel_allocation set to_date = ${input.fromDate} where student_id = ${input.studentId} and to_date is null`.execute(trx);
      await sql`
        insert into app.hostel_allocation (tenant_id, school_id, room_id, student_id, from_date)
        values (${tenant.id}, ${schoolId}, ${input.roomId}, ${input.studentId}, ${input.fromDate})`.execute(trx);
      await recordAudit(trx, tenant.id, { action: 'hostel.allocate', entity: 'student', entityId: input.studentId, schoolId, detail: { roomId: input.roomId } });
    });
  }

  async logVisitor(schoolId: string, input: { studentId: string; visitorName: string; relationship?: string; note?: string }): Promise<{ id: string }> {
    const tenant = currentTenant();
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      const student = await one(trx, sql<{ id: string }>`select id from app.student where id = ${input.studentId} and school_id = ${schoolId}`);
      if (!student) throw new NotFoundException('Not found');
      const entry = await one(
        trx,
        sql<{ id: string }>`
          insert into app.visitor_log (tenant_id, school_id, student_id, visitor_name, relationship, note)
          values (${tenant.id}, ${schoolId}, ${input.studentId}, ${input.visitorName}, ${input.relationship ?? null}, ${input.note ?? null}) returning id`,
      );
      return entry!;
    });
  }

  visitors(schoolId: string): Promise<VisitorRow[]> {
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      return rows(
        trx,
        sql<VisitorRow>`
          select v.id, s.first_name || ' ' || s.last_name as "studentName", v.visitor_name as "visitorName", v.relationship, v.at::text as at, v.note
          from app.visitor_log v join app.student s on s.tenant_id = v.tenant_id and s.id = v.student_id
          where v.school_id = ${schoolId} order by v.at desc limit 100`,
      );
    });
  }

  async addMaintenance(schoolId: string, input: { roomId: string; note: string }): Promise<{ id: string }> {
    const tenant = currentTenant();
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      const room = await one(trx, sql<{ id: string }>`select id from app.hostel_room where id = ${input.roomId} and school_id = ${schoolId}`);
      if (!room) throw new NotFoundException('Not found');
      const request = await one(
        trx,
        sql<{ id: string }>`insert into app.maintenance_request (tenant_id, school_id, room_id, note) values (${tenant.id}, ${schoolId}, ${input.roomId}, ${input.note}) returning id`,
      );
      return request!;
    });
  }

  maintenance(schoolId: string): Promise<MaintenanceRow[]> {
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      return rows(
        trx,
        sql<MaintenanceRow>`
          select m.id, r.name as "roomName", m.note, m.status, m.created_at::text as "createdAt"
          from app.maintenance_request m join app.hostel_room r on r.tenant_id = m.tenant_id and r.id = m.room_id
          where m.school_id = ${schoolId} order by m.status desc, m.created_at desc limit 100`,
      );
    });
  }

  async resolveMaintenance(schoolId: string, requestId: string): Promise<void> {
    await this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      const done = await one(trx, sql<{ id: string }>`update app.maintenance_request set status = 'done', resolved_at = now() where id = ${requestId} and school_id = ${schoolId} returning id`);
      if (!done) throw new NotFoundException('Not found');
    });
  }
}

@Controller('schools/:schoolId/hostel')
export class HostelController {
  constructor(@Inject(HostelService) private readonly hostel: HostelService) {}

  @Get('rooms')
  rooms(@Param('schoolId') schoolId: string) {
    return this.hostel.rooms(parseId(schoolId));
  }

  @Post('rooms')
  addRoom(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.hostel.addRoom(parseId(schoolId), parseBody(roomSchema, body));
  }

  @Post('allocations')
  async allocate(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    await this.hostel.allocate(parseId(schoolId), parseBody(allocationSchema, body));
    return { ok: true };
  }

  @Get('visitors')
  visitors(@Param('schoolId') schoolId: string) {
    return this.hostel.visitors(parseId(schoolId));
  }

  @Post('visitors')
  logVisitor(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.hostel.logVisitor(parseId(schoolId), parseBody(visitorSchema, body));
  }

  @Get('maintenance')
  maintenance(@Param('schoolId') schoolId: string) {
    return this.hostel.maintenance(parseId(schoolId));
  }

  @Post('maintenance')
  addMaintenance(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.hostel.addMaintenance(parseId(schoolId), parseBody(maintenanceSchema, body));
  }

  @Post('maintenance/:requestId/resolve')
  @HttpCode(204)
  async resolve(@Param('schoolId') schoolId: string, @Param('requestId') requestId: string) {
    await this.hostel.resolveMaintenance(parseId(schoolId), parseId(requestId));
  }
}

@Module({ controllers: [HostelController], providers: [HostelService] })
export class HostelModule {}
