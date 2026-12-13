import { Controller, Get, HttpCode, Inject, Injectable, Logger, Module, Post } from '@nestjs/common';
import { sql } from 'kysely';
import { naira, type NotificationRow } from '@sms/shared';
import { currentUser } from '../../common/context.js';
import { Db, one, rows, type Trx } from '../../db/database.js';
import { SMS_SENDER, createSmsSender, type SmsSender } from './sender.js';

/**
 * Turns outbox events into notifications for the right people. In-app notifications are written here;
 * the same loop is where SMS, WhatsApp and email providers plug in (D4) — one place fans out, channels differ.
 *
 * The relay runs per tenant because the outbox, like everything else, is behind row-level security.
 */
@Injectable()
export class OutboxRelay {
  private readonly log = new Logger('OutboxRelay');

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(SMS_SENDER) private readonly sms: SmsSender,
  ) {}

  /** One pass over every active tenant. Returns how many events were handled, mostly for the tests. */
  async run(batchSize = 50): Promise<number> {
    const tenants = await this.db.control.selectFrom('cp.tenant').select('id').where('status', '=', 'active').execute();
    let handled = 0;
    for (const tenant of tenants) {
      handled += await this.db.txFor(tenant.id, async (trx) => {
        const events = await rows(
          trx,
          sql<{ id: string; topic: string; payload: Record<string, string> }>`
            select id, topic, payload from app.outbox
            where published_at is null order by id limit ${batchSize} for update skip locked`,
        );
        for (const event of events) {
          try {
            await this.handle(trx, tenant.id, event.topic, event.payload);
          } catch (err) {
            // A bad event must not wedge the queue: log it and mark it handled.
            this.log.error(`event ${event.id} (${event.topic}) failed: ${(err as Error).message}`);
          }
          await sql`update app.outbox set published_at = now() where id = ${event.id}`.execute(trx);
        }
        return events.length;
      });
    }
    return handled;
  }

  private async handle(trx: Trx, tenantId: string, topic: string, payload: Record<string, string>): Promise<void> {
    if (topic === 'attendance.absent') {
      const student = await one(
        trx,
        sql<{ name: string }>`select first_name || ' ' || last_name as name from app.student where id = ${payload.studentId}`,
      );
      if (!student) return;
      await this.notifyGuardians(trx, tenantId, [payload.studentId!], 'attendance.absent', 'Marked absent', (childName) =>
        `${childName ?? student.name} was marked absent at the morning register on ${payload.date}. If this is unexpected, message the class teacher.`);
      return;
    }
    if (topic === 'fee.paid') {
      await this.notifyGuardians(trx, tenantId, [payload.studentId!], 'fee.paid', 'Payment received', (childName) =>
        `Receipt ${payload.receiptNumber}: ${naira(Number(payload.amountKobo))} received for ${childName}. ${Number(payload.balanceKobo) > 0 ? `${naira(Number(payload.balanceKobo))} is still outstanding on ${payload.invoiceNumber}.` : `${payload.invoiceNumber} is now fully paid. Thank you.`}`);
      return;
    }
    if (topic === 'fee.reminder') {
      await this.notifyGuardians(trx, tenantId, [payload.studentId!], 'fee.reminder', 'School fees reminder', (childName) =>
        `${naira(Number(payload.balanceKobo))} is outstanding on ${childName}'s school fees (${payload.invoiceNumber}), due ${payload.dueOn}. Open the portal to pay by card, transfer or USSD.`);
      return;
    }
    if (topic === 'exam.published') {
      const children = await rows(
        trx,
        sql<{ studentId: string }>`select student_id as "studentId" from app.exam_summary where exam_id = ${payload.examId}`,
      );
      await this.notifyGuardians(trx, tenantId, children.map((c) => c.studentId), 'exam.published', 'Results published', (childName) =>
        `${payload.name} results for ${childName} are ready in the portal.`);
      return;
    }
    if (topic === 'payroll.approved') {
      const slips = await rows(
        trx,
        sql<{ userId: string; netKobo: number }>`select user_id as "userId", net_kobo::float as "netKobo" from app.payslip where run_id = ${payload.runId}`,
      );
      for (const slip of slips) {
        await sql`
          insert into app.notification (tenant_id, user_id, kind, title, body)
          values (${tenantId}, ${slip.userId}, 'payroll.approved', 'Payslip ready',
                  ${`Your ${payload.month?.slice(0, 7)} payslip is ready: net pay ${naira(slip.netKobo)}. Open Account > My payslips to see the breakdown.`})`.execute(trx);
      }
      return;
    }
    this.log.warn(`no handler for outbox topic ${topic}`);
  }

  /** One in-app notification per guardian per child. SMS, WhatsApp and email are logged until providers arrive in D4. */
  private async notifyGuardians(trx: Trx, tenantId: string, studentIds: string[], kind: string, title: string, body: (childName: string) => string): Promise<void> {
    if (studentIds.length === 0) return;
    const links = await rows(
      trx,
      sql<{ userId: string; phone: string | null; childName: string }>`
        select g.user_id as "userId", u.phone, s.first_name || ' ' || s.last_name as "childName"
        from app.student_guardian g
        join app.user_account u on u.tenant_id = g.tenant_id and u.id = g.user_id and u.status = 'active'
        join app.student s on s.tenant_id = g.tenant_id and s.id = g.student_id
        where g.student_id = any(${studentIds}::uuid[]) and g.portal_access`,
    );
    for (const link of links) {
      const text = body(link.childName);
      await sql`
        insert into app.notification (tenant_id, user_id, kind, title, body)
        values (${tenantId}, ${link.userId}, ${kind}, ${title}, ${text})`.execute(trx);
      if (link.phone) await this.sms.send(link.phone, text);
    }
  }
}

@Injectable()
export class NotificationsService {
  constructor(@Inject(Db) private readonly db: Db) {}

  mine(): Promise<NotificationRow[]> {
    const user = currentUser();
    return this.db.tx((trx) =>
      rows(
        trx,
        sql<NotificationRow>`
          select id, kind, title, body, created_at::text as "createdAt", read_at::text as "readAt"
          from app.notification where user_id = ${user.id} order by created_at desc limit 100`,
      ),
    );
  }

  async markAllRead(): Promise<{ read: number }> {
    const user = currentUser();
    return this.db.tx(async (trx) => {
      const updated = await rows(trx, sql<{ id: string }>`update app.notification set read_at = now() where user_id = ${user.id} and read_at is null returning id`);
      return { read: updated.length };
    });
  }
}

@Controller('my/notifications')
export class NotificationsController {
  constructor(@Inject(NotificationsService) private readonly notifications: NotificationsService) {}

  @Get()
  mine() {
    return this.notifications.mine();
  }

  @Post('read')
  @HttpCode(200)
  markAllRead() {
    return this.notifications.markAllRead();
  }
}

@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService, OutboxRelay, { provide: SMS_SENDER, useFactory: createSmsSender }],
  exports: [OutboxRelay],
})
export class NotificationsModule {}
