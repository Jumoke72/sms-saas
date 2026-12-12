import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import jwt from 'jsonwebtoken';
import type { Role } from '@sms/shared';
import { config } from '../config.js';
import { Db } from '../db/database.js';
import { ctx } from './context.js';
import { ACCESS_KEY, type Access } from './http.js';

export interface AccessClaims {
  sub: string;
  tid: string;
  sid: string;
}

/** The school's slug: an explicit header (API clients, local development) or the first label of the host. */
export function resolveSlug(req: Request): string | null {
  const header = req.headers['x-tenant-slug'];
  if (typeof header === 'string' && header.trim()) return header.trim().toLowerCase();
  const host = (req.headers.host ?? '').split(':')[0]!.toLowerCase();
  const suffix = `.${config.baseDomain}`;
  if (host.endsWith(suffix)) {
    const label = host.slice(0, -suffix.length);
    if (label && !label.includes('.')) return label;
  }
  return null;
}

/**
 * Runs before every route. In order: resolve the tenant from the host, check that the access token was
 * issued for that same tenant, then load the user's live session and roles inside the tenant's transaction.
 * A token for school A presented on school B's host is rejected here, before any handler runs.
 */
@Injectable()
export class RequestGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(Db) private readonly db: Db,
  ) {}

  async canActivate(ec: ExecutionContext): Promise<boolean> {
    const access = this.reflector.getAllAndOverride<Access | undefined>(ACCESS_KEY, [ec.getHandler(), ec.getClass()]) ?? 'user';
    if (access === 'open') return true;

    const req = ec.switchToHttp().getRequest<Request>();
    const slug = resolveSlug(req);
    const tenant = slug
      ? await this.db.control.selectFrom('cp.tenant').select(['id', 'slug', 'name', 'kind', 'status']).where('slug', '=', slug).executeTakeFirst()
      : undefined;
    if (!tenant || tenant.status === 'retired') throw new NotFoundException('School not found');
    if (tenant.status === 'suspended') throw new ForbiddenException('This school is suspended');

    const store = ctx();
    store.tenant = { id: tenant.id, slug: tenant.slug, name: tenant.name, kind: tenant.kind };
    if (access === 'tenant') return true;

    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    let claims: AccessClaims;
    try {
      claims = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] }) as AccessClaims;
    } catch {
      throw new UnauthorizedException('Sign in to continue');
    }
    if (claims.tid !== tenant.id) throw new UnauthorizedException('Sign in to continue');

    const user = await this.db.txFor(tenant.id, async (trx) => {
      const row = await trx
        .selectFrom('app.session as s')
        .innerJoin('app.user_account as u', (j) => j.onRef('u.tenant_id', '=', 's.tenant_id').onRef('u.id', '=', 's.user_id'))
        .select(['u.id', 'u.full_name'])
        .where('s.id', '=', claims.sid)
        .where('s.user_id', '=', claims.sub)
        .where('s.revoked_at', 'is', null)
        .where('s.expires_at', '>', new Date())
        .where('u.status', '=', 'active')
        .executeTakeFirst();
      if (!row) return null;
      const roles = await trx.selectFrom('app.role_assignment').select(['role', 'school_id']).where('user_id', '=', row.id).execute();
      return {
        id: row.id,
        fullName: row.full_name,
        sessionId: claims.sid,
        roles: roles.map((r) => ({ role: r.role as Role, schoolId: r.school_id })),
      };
    });
    if (!user) throw new UnauthorizedException('Sign in to continue');
    store.user = user;
    return true;
  }
}
