import type { TokenResponse } from '@sms/shared';

const API_URL: string = import.meta.env.VITE_API_URL ?? 'http://localhost:3000';
const SLUG_KEY = 'sms.slug';
const REFRESH_KEY = 'sms.refresh';

/**
 * Which school this browser is talking to. In production it is the first label of the host
 * (greenfield.example.com). On a bare host, as in local development, it is remembered from sign-in.
 */
export function tenantSlug(): string | null {
  const parts = location.hostname.split('.');
  const isSub = (parts.length >= 3 && parts[0] !== 'www') || (parts.length === 2 && parts[1] === 'localhost');
  if (isSub && !/^\d+$/.test(parts[0]!)) return parts[0]!;
  return localStorage.getItem(SLUG_KEY);
}

export function rememberSlug(slug: string): void {
  localStorage.setItem(SLUG_KEY, slug.trim().toLowerCase());
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    readonly fields: { field: string; message: string }[] = [],
  ) {
    super(message);
  }

  fieldError(name: string): string | undefined {
    return this.fields.find((f) => f.field === name)?.message;
  }
}

/* The access token lives in memory only. The refresh token is kept so an installed app stays signed in. */
let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;

export function storeTokens(tokens: TokenResponse): void {
  accessToken = tokens.accessToken;
  localStorage.setItem(REFRESH_KEY, tokens.refreshToken);
}

export function clearTokens(): void {
  accessToken = null;
  localStorage.removeItem(REFRESH_KEY);
}

export const hasSession = (): boolean => accessToken !== null || localStorage.getItem(REFRESH_KEY) !== null;

interface Options {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  /** Set false for sign-in and sign-up calls, which carry no token. */
  auth?: boolean;
  /** Return the body as a Blob (file downloads) instead of parsing JSON. */
  raw?: boolean;
}

async function send(path: string, opts: Options): Promise<Response> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const slug = tenantSlug();
  if (slug) headers['x-tenant-slug'] = slug;
  if (opts.auth !== false && accessToken) headers.authorization = `Bearer ${accessToken}`;
  try {
    return await fetch(API_URL + path, { method: opts.method ?? 'GET', headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  } catch {
    throw new ApiError(0, 'You appear to be offline. Check your connection and try again.');
  }
}

async function refresh(): Promise<boolean> {
  const token = localStorage.getItem(REFRESH_KEY);
  if (!token) return false;
  const res = await send('/auth/refresh', { method: 'POST', body: { refreshToken: token }, auth: false });
  if (!res.ok) {
    clearTokens();
    return false;
  }
  storeTokens((await res.json()) as TokenResponse);
  return true;
}

export async function api<T>(path: string, opts: Options = {}): Promise<T> {
  const needsAuth = opts.auth !== false;
  if (needsAuth && !accessToken) {
    refreshing ??= refresh().finally(() => (refreshing = null));
    await refreshing;
  }
  let res = await send(path, opts);
  if (res.status === 401 && needsAuth) {
    refreshing ??= refresh().finally(() => (refreshing = null));
    if (await refreshing) res = await send(path, opts);
  }
  if (res.status === 204) return undefined as T;
  if (opts.raw && res.ok) return (await res.blob()) as T;
  const data: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const d = data as { message?: string | string[]; code?: string; fields?: { field: string; message: string }[] };
    const message = Array.isArray(d.message) ? d.message.join(', ') : (d.message ?? 'Something went wrong. Try again.');
    throw new ApiError(res.status, message, d.code, d.fields);
  }
  return data as T;
}
