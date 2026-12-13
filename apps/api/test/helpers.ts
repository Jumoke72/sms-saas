import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule, configureApp } from '../src/app.module.js';

export async function createApp(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  configureApp(app);
  await app.init();
  return app;
}

let counter = 0;
export const unique = (prefix: string): string => `${prefix}-${Date.now().toString(36)}-${(counter++).toString(36)}`;

export const PASSWORD = 'correct-horse-battery';

export interface TestTenant {
  slug: string;
  tenantId: string;
  schoolId: string;
  adminEmail: string;
  token: string;
  refreshToken: string;
}

export async function signup(app: INestApplication, kind: 'school' | 'group' = 'school'): Promise<TestTenant> {
  const slug = unique(kind === 'group' ? 'grp' : 'sch');
  const adminEmail = `admin@${slug}.example`;
  const res = await request(app.getHttpServer())
    .post('/signup')
    .send({ schoolName: `School ${slug}`, slug, kind, adminName: 'Ada Admin', adminEmail, password: PASSWORD });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  return {
    slug,
    tenantId: res.body.tenant.id,
    schoolId: res.body.schoolId,
    adminEmail,
    token: res.body.tokens.accessToken,
    refreshToken: res.body.tokens.refreshToken,
  };
}

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

/** A request addressed to one school, optionally signed in. */
export function call(app: INestApplication, method: Method, path: string, slug: string, token?: string) {
  const req = request(app.getHttpServer())[method](path).set('x-tenant-slug', slug);
  return token ? req.set('authorization', `Bearer ${token}`) : req;
}

export async function login(app: INestApplication, slug: string, identifier: string, password = PASSWORD, totp?: string) {
  return call(app, 'post', '/auth/login', slug).send({ identifier, password, totp });
}
