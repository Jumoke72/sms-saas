import { AsyncLocalStorage } from 'node:async_hooks';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ROLE_PERMISSIONS, type Permission, type RoleAssignment, type TenantInfo } from '@sms/shared';

export interface CurrentUser {
  id: string;
  fullName: string;
  sessionId: string;
  roles: RoleAssignment[];
}

export interface RequestContext {
  tenant?: TenantInfo;
  user?: CurrentUser;
}

/** One store per HTTP request, created by the middleware in `configureApp` and filled in by RequestGuard. */
export const requestContext = new AsyncLocalStorage<RequestContext>();

export function ctx(): RequestContext {
  const store = requestContext.getStore();
  if (!store) throw new Error('No request context: call inside a request or requestContext.run');
  return store;
}

export function currentTenant(): TenantInfo {
  const t = ctx().tenant;
  if (!t) throw new Error('Tenant has not been resolved for this request');
  return t;
}

export function currentUser(): CurrentUser {
  const u = ctx().user;
  if (!u) throw new Error('User has not been authenticated for this request');
  return u;
}

/* ---------- Authorisation: role permits it AND the assignment covers the school ---------- */

/** School ids the user may use `permission` on, or 'all' when an assignment covers every school. */
export function schoolScope(permission: Permission): 'all' | string[] {
  const ids: string[] = [];
  for (const a of currentUser().roles) {
    if (!ROLE_PERMISSIONS[a.role].includes(permission)) continue;
    if (a.schoolId === null) return 'all';
    ids.push(a.schoolId);
  }
  return ids;
}

/** For actions on one school. Answers "not found" for a school outside the user's reach, so ids cannot be probed. */
export function assertCanInSchool(permission: Permission, schoolId: string): void {
  const scope = schoolScope(permission);
  if (scope === 'all' || scope.includes(schoolId)) return;
  const seesSchool = currentUser().roles.some((a) => a.schoolId === null || a.schoolId === schoolId);
  if (!seesSchool) throw new NotFoundException('Not found');
  throw new ForbiddenException('Your role does not allow this');
}

/** For actions that affect the whole tenant, such as adding a school to a group. */
export function assertCanTenantWide(permission: Permission): void {
  if (schoolScope(permission) !== 'all') throw new ForbiddenException('Your role does not allow this');
}

/** For list endpoints: the user needs the permission somewhere. */
export function assertCanSomewhere(permission: Permission): 'all' | string[] {
  const scope = schoolScope(permission);
  if (scope !== 'all' && scope.length === 0) throw new ForbiddenException('Your role does not allow this');
  return scope;
}
