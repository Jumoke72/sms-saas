import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { sql } from 'kysely';
import { CLASS_SCOPED_ROLES, ROLE_PERMISSIONS, type Permission } from '@sms/shared';
import { one, rows, type Trx } from '../db/database.js';
import { assertCanInSchool, currentUser } from './context.js';

/** Row-level security already hides other tenants' schools, so an id from another tenant is simply not found. */
export async function requireSchool(trx: Trx, schoolId: string): Promise<{ id: string; name: string; today: string; lateAfter: string }> {
  const school = await one(
    trx,
    sql<{ id: string; name: string; today: string; lateAfter: string }>`
      select id, name, (now() at time zone timezone)::date::text as today, late_after::text as "lateAfter"
      from app.school where id = ${schoolId} and status = 'active'`,
  );
  if (!school) throw new NotFoundException('Not found');
  return school;
}

/** The module's entitlement row is the feature switch: no active row, no access. */
export async function requireModule(trx: Trx, schoolId: string, moduleKey: string): Promise<void> {
  const row = await one(trx, sql<{ active: boolean }>`select active from app.entitlement where school_id = ${schoolId} and module_key = ${moduleKey}`);
  if (!row?.active) throw new ForbiddenException('This module is not switched on for this school');
}

export async function currentSession(trx: Trx, schoolId: string): Promise<{ id: string; name: string; startsOn: string; endsOn: string }> {
  const session = await one(
    trx,
    sql<{ id: string; name: string; startsOn: string; endsOn: string }>`
      select id, name, starts_on::text as "startsOn", ends_on::text as "endsOn"
      from app.academic_session where school_id = ${schoolId} and is_current`,
  );
  if (!session) throw new ConflictException('Set up the current academic session first, under School set-up');
  return session;
}

/**
 * Which classes in a school the caller may use `permission` on.
 *
 * This is the relationship half of authorisation. An administrator's role covers every class. A teacher's role
 * permits the action, but only for classes they are assigned to in the current session.
 */
export async function classScope(trx: Trx, permission: Permission, schoolId: string): Promise<'all' | string[]> {
  assertCanInSchool(permission, schoolId);
  const user = currentUser();
  const granting = user.roles.filter((a) => (a.schoolId === null || a.schoolId === schoolId) && ROLE_PERMISSIONS[a.role].includes(permission));
  if (granting.some((a) => !CLASS_SCOPED_ROLES.includes(a.role))) return 'all';
  const assigned = await rows(
    trx,
    sql<{ classId: string }>`
      select distinct ta.class_id as "classId"
      from app.teaching_assignment ta
      join app.academic_session s on s.tenant_id = ta.tenant_id and s.id = ta.session_id
      where ta.teacher_id = ${user.id} and s.school_id = ${schoolId} and s.is_current`,
  );
  return assigned.map((r) => r.classId);
}

/** A class outside the caller's reach answers "not found", the same as a class that does not exist. */
export function assertClassInScope(scope: 'all' | string[], classId: string | null): void {
  if (scope === 'all') return;
  if (!classId || !scope.includes(classId)) throw new NotFoundException('Not found');
}

export function isDuplicate(err: unknown): boolean {
  return (err as { code?: string }).code === '23505';
}
