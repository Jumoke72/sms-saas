import { Controller, Get, Inject, Injectable, Module, Query } from '@nestjs/common';
import { assertCanSomewhere, ctx } from '../../common/context.js';
import { Db, type Trx } from '../../db/database.js';

export interface AuditEntry {
  action: string;
  entity: string;
  entityId?: string | null;
  schoolId?: string | null;
  actorId?: string | null;
  detail?: Record<string, unknown>;
}

/**
 * Writes the audit row in the caller's transaction, so a change and its audit entry commit or roll back together.
 * Never put secrets or full personal records in `detail`: ids and changed field names are enough.
 */
export async function recordAudit(trx: Trx, tenantId: string, entry: AuditEntry): Promise<void> {
  await trx
    .insertInto('app.audit_log')
    .values({
      tenant_id: tenantId,
      actor_id: entry.actorId === undefined ? (ctx().user?.id ?? null) : entry.actorId,
      action: entry.action,
      entity: entry.entity,
      entity_id: entry.entityId ?? null,
      school_id: entry.schoolId ?? null,
      detail: JSON.stringify(entry.detail ?? {}),
    })
    .execute();
}

@Injectable()
export class AuditService {
  constructor(@Inject(Db) private readonly db: Db) {}

  list(limit: number) {
    const scope = assertCanSomewhere('audit.read');
    return this.db.tx(async (trx) => {
      let q = trx
        .selectFrom('app.audit_log')
        .select(['id', 'at', 'actor_id', 'action', 'entity', 'entity_id', 'school_id', 'detail'])
        .orderBy('id', 'desc')
        .limit(limit);
      if (scope !== 'all') q = q.where('school_id', 'in', scope.length ? scope : ['00000000-0000-0000-0000-000000000000']);
      const rows = await q.execute();
      return rows.map((r) => ({
        id: String(r.id),
        at: r.at,
        actorId: r.actor_id,
        action: r.action,
        entity: r.entity,
        entityId: r.entity_id,
        schoolId: r.school_id,
        detail: r.detail,
      }));
    });
  }
}

@Controller('audit')
export class AuditController {
  constructor(@Inject(AuditService) private readonly audit: AuditService) {}

  @Get()
  list(@Query('limit') limit?: string) {
    const n = Math.min(Math.max(Number(limit) || 50, 1), 200);
    return this.audit.list(n);
  }
}

@Module({ controllers: [AuditController], providers: [AuditService] })
export class AuditModule {}
