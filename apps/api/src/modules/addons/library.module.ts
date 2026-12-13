import { Body, ConflictException, Controller, Get, HttpCode, Inject, Injectable, Module, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { sql } from 'kysely';
import { bookSchema, loanSchema, naira, returnSchema, toKobo, type BookRow, type LoanRow } from '@sms/shared';
import { assertCanInSchool, currentTenant, currentUser } from '../../common/context.js';
import { parseBody, parseId } from '../../common/http.js';
import { isDuplicate, requireModule, requireSchool } from '../../common/scope.js';
import { Db, one, rows, type Trx } from '../../db/database.js';
import { recordAudit } from '../audit/audit.js';

/** Library: catalogue, issue and return, with late fines posted onto the student's term invoice. */
@Injectable()
export class LibraryService {
  constructor(@Inject(Db) private readonly db: Db) {}

  private async enter(trx: Trx, schoolId: string, permission: 'library.manage' | 'school.read' = 'library.manage') {
    assertCanInSchool(permission, schoolId);
    await requireSchool(trx, schoolId);
    await requireModule(trx, schoolId, 'library');
  }

  books(schoolId: string, q?: string): Promise<BookRow[]> {
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      const like = q ? `%${q.toLowerCase().replace(/[%_\\]/g, '\\$&')}%` : null;
      return rows(
        trx,
        sql<BookRow>`
          select b.id, b.title, b.author, b.isbn, b.category, b.copies,
                 (select count(*)::int from app.book_loan l where l.book_id = b.id and l.returned_on is null) as "onLoan"
          from app.book b where b.school_id = ${schoolId}
          ${like ? sql`and (lower(b.title) like ${like} or lower(coalesce(b.author, '')) like ${like} or lower(coalesce(b.isbn, '')) like ${like})` : sql``}
          order by b.title limit 200`,
      );
    });
  }

  async addBook(schoolId: string, input: { title: string; author?: string; isbn?: string; category?: string; copies: number }): Promise<{ id: string }> {
    const tenant = currentTenant();
    try {
      return await this.db.tx(async (trx) => {
        await this.enter(trx, schoolId);
        const book = await one(
          trx,
          sql<{ id: string }>`
            insert into app.book (tenant_id, school_id, title, author, isbn, category, copies)
            values (${tenant.id}, ${schoolId}, ${input.title}, ${input.author ?? null}, ${input.isbn ?? null}, ${input.category ?? null}, ${input.copies}) returning id`,
        );
        await recordAudit(trx, tenant.id, { action: 'library.book_add', entity: 'book', entityId: book!.id, schoolId });
        return book!;
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException('A book with that ISBN is already in the catalogue');
      throw err;
    }
  }

  loans(schoolId: string, open: boolean): Promise<LoanRow[]> {
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      return rows(
        trx,
        sql<LoanRow>`
          select l.id, b.title as "bookTitle", l.student_id as "studentId", st.first_name || ' ' || st.last_name as "studentName",
                 c.name as "className", l.issued_on::text as "issuedOn", l.due_on::text as "dueOn", l.returned_on::text as "returnedOn",
                 l.fine_kobo::float as "fineKobo",
                 (l.returned_on is null and l.due_on < (now() at time zone sc.timezone)::date) as overdue
          from app.book_loan l
          join app.book b on b.tenant_id = l.tenant_id and b.id = l.book_id
          join app.student st on st.tenant_id = l.tenant_id and st.id = l.student_id
          join app.school sc on sc.tenant_id = l.tenant_id and sc.id = l.school_id
          left join app.enrolment e on e.tenant_id = l.tenant_id and e.student_id = st.id and e.ends_on is null
          left join app.class c on c.tenant_id = l.tenant_id and c.id = e.class_id
          where l.school_id = ${schoolId} ${open ? sql`and l.returned_on is null` : sql``}
          order by l.issued_on desc limit 200`,
      );
    });
  }

  async issue(schoolId: string, input: { bookId: string; studentId: string; dueOn: string }): Promise<{ id: string }> {
    const tenant = currentTenant();
    return this.db.tx(async (trx) => {
      await this.enter(trx, schoolId);
      const book = await one(
        trx,
        sql<{ id: string; copies: number; out: number }>`
          select b.id, b.copies, (select count(*)::int from app.book_loan l where l.book_id = b.id and l.returned_on is null) as out
          from app.book b where b.id = ${input.bookId} and b.school_id = ${schoolId} for update`,
      );
      if (!book) throw new NotFoundException('Not found');
      if (book.out >= book.copies) throw new ConflictException('Every copy of this book is already out');
      const student = await one(trx, sql<{ id: string }>`select id from app.student where id = ${input.studentId} and school_id = ${schoolId} and status = 'enrolled'`);
      if (!student) throw new NotFoundException('Not found');
      const loan = await one(
        trx,
        sql<{ id: string }>`
          insert into app.book_loan (tenant_id, school_id, book_id, student_id, issued_on, due_on, issued_by)
          select ${tenant.id}, ${schoolId}, ${input.bookId}, ${input.studentId}, (now() at time zone sc.timezone)::date, ${input.dueOn}, ${currentUser().id}
          from app.school sc where sc.id = ${schoolId} returning id`,
      );
      await recordAudit(trx, tenant.id, { action: 'library.issue', entity: 'book', entityId: input.bookId, schoolId, detail: { studentId: input.studentId } });
      return loan!;
    });
  }

  /** Returns the book; a fine lands as a line on the student's current-term fee invoice when one exists. */
  async giveBack(loanId: string, fineNaira: number): Promise<{ returned: true; finePosted: boolean }> {
    const tenant = currentTenant();
    return this.db.tx(async (trx) => {
      const loan = await one(
        trx,
        sql<{ id: string; schoolId: string; studentId: string; bookTitle: string; returnedOn: string | null }>`
          select l.id, l.school_id as "schoolId", l.student_id as "studentId", b.title as "bookTitle", l.returned_on::text as "returnedOn"
          from app.book_loan l join app.book b on b.tenant_id = l.tenant_id and b.id = l.book_id
          where l.id = ${loanId} for update`,
      );
      if (!loan) throw new NotFoundException('Not found');
      await this.enter(trx, loan.schoolId);
      if (loan.returnedOn) throw new ConflictException('This loan is already returned');
      const fine = toKobo(fineNaira);
      await sql`
        update app.book_loan set returned_on = (select (now() at time zone timezone)::date from app.school where id = ${loan.schoolId}), fine_kobo = ${fine}
        where id = ${loanId}`.execute(trx);
      let finePosted = false;
      if (fine > 0) {
        const invoice = await one(
          trx,
          sql<{ id: string; number: string }>`
            select i.id, i.number from app.invoice i
            join app.term t on t.tenant_id = i.tenant_id and t.id = i.term_id and t.is_current
            where i.student_id = ${loan.studentId} for update`,
        );
        if (invoice) {
          await sql`
            insert into app.invoice_line (tenant_id, invoice_id, description, amount_kobo)
            values (${tenant.id}, ${invoice.id}, ${`Library fine: ${loan.bookTitle}`}, ${fine})`.execute(trx);
          await sql`
            update app.invoice set total_kobo = total_kobo + ${fine},
              status = case when paid_kobo >= total_kobo + ${fine} then 'paid' when paid_kobo > 0 then 'part_paid' else status end
            where id = ${invoice.id}`.execute(trx);
          await sql`
            update app.invoice set status = 'part_paid' where id = ${invoice.id} and status = 'paid' and paid_kobo < total_kobo`.execute(trx);
          await sql`
            insert into app.ledger_entry (tenant_id, school_id, kind, amount_kobo, invoice_id, description)
            values (${tenant.id}, ${loan.schoolId}, 'invoice_issued', ${fine}, ${invoice.id}, ${`Library fine (${naira(fine)}) added to ${invoice.number}`})`.execute(trx);
          finePosted = true;
        }
      }
      await recordAudit(trx, tenant.id, { action: 'library.return', entity: 'book_loan', entityId: loanId, schoolId: loan.schoolId, detail: { fineKobo: fine, finePosted } });
      return { returned: true, finePosted };
    });
  }
}

@Controller('schools/:schoolId/library')
export class LibraryController {
  constructor(@Inject(LibraryService) private readonly library: LibraryService) {}

  @Get('books')
  books(@Param('schoolId') schoolId: string, @Query('q') q?: string) {
    return this.library.books(parseId(schoolId), q?.trim().slice(0, 80) || undefined);
  }

  @Post('books')
  addBook(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.library.addBook(parseId(schoolId), parseBody(bookSchema, body));
  }

  @Get('loans')
  loans(@Param('schoolId') schoolId: string, @Query('open') open?: string) {
    return this.library.loans(parseId(schoolId), open !== 'false');
  }

  @Post('loans')
  issue(@Param('schoolId') schoolId: string, @Body() body: unknown) {
    return this.library.issue(parseId(schoolId), parseBody(loanSchema, body));
  }

  @Post('loans/:loanId/return')
  @HttpCode(200)
  giveBack(@Param('schoolId') schoolId: string, @Param('loanId') loanId: string, @Body() body: unknown) {
    parseId(schoolId);
    return this.library.giveBack(parseId(loanId), parseBody(returnSchema, body).fineNaira);
  }
}

@Module({ controllers: [LibraryController], providers: [LibraryService] })
export class LibraryModule {}
