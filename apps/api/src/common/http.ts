import { BadRequestException, NotFoundException, SetMetadata } from '@nestjs/common';
import type { z } from 'zod';

/**
 * Who may call a route:
 * - 'open': no tenant and no sign-in (health check, school sign-up)
 * - 'tenant': the school must resolve from the host, but no sign-in (sign-in endpoints themselves)
 * - 'user' (default): a signed-in user of the resolved tenant
 */
export type Access = 'open' | 'tenant' | 'user';
export const ACCESS_KEY = 'sms:access';
export const AccessLevel = (level: Access) => SetMetadata(ACCESS_KEY, level);

/** Validates a request body against a shared schema and returns the parsed value. */
export function parseBody<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const result = schema.safeParse(body ?? {});
  if (result.success) return result.data;
  throw new BadRequestException({
    message: 'Some details need attention',
    fields: result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** A malformed id is treated the same as an unknown one. */
export function parseId(value: string): string {
  if (!UUID.test(value)) throw new NotFoundException('Not found');
  return value.toLowerCase();
}
