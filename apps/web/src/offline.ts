import { useSyncExternalStore } from 'react';
import type { RegisterInput } from '@sms/shared';
import { ApiError, api } from './api';

/**
 * Offline attendance. A register saved without a connection is kept on the device and sent when the connection
 * returns. The server recognises a repeated save by its clientId and ignores a copy older than the one it holds,
 * so sending twice or late is harmless.
 */

const QUEUE_KEY = 'sms.pending.registers';
const CACHE_PREFIX = 'sms.cache.';

export interface PendingRegister {
  classId: string;
  className: string;
  body: RegisterInput;
}

const listeners = new Set<() => void>();
let snapshot: PendingRegister[] = read();

function read(): PendingRegister[] {
  try {
    return JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]') as PendingRegister[];
  } catch {
    return [];
  }
}

function write(next: PendingRegister[]): void {
  snapshot = next;
  localStorage.setItem(QUEUE_KEY, JSON.stringify(next));
  listeners.forEach((l) => l());
}

/** Keeps one pending save per class and day: the latest replaces an earlier one. */
export function enqueue(item: PendingRegister): void {
  write([...snapshot.filter((p) => !(p.classId === item.classId && p.body.date === item.body.date)), item]);
}

let flushing: Promise<void> | null = null;

/** Sends pending registers in order. Stops at the first network failure; drops a save the server refuses outright. */
export function flush(): Promise<void> {
  flushing ??= (async () => {
    for (const item of [...snapshot]) {
      try {
        await api(`/classes/${item.classId}/register`, { method: 'PUT', body: item.body });
      } catch (err) {
        if (err instanceof ApiError && (err.status === 0 || err.status === 401 || err.status >= 500)) break;
      }
      write(snapshot.filter((p) => p !== item && !(p.classId === item.classId && p.body.clientId === item.body.clientId)));
    }
  })().finally(() => (flushing = null));
  return flushing;
}

export function usePending(): PendingRegister[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snapshot,
  );
}

export function useOnline(): boolean {
  return useSyncExternalStore(
    (l) => {
      window.addEventListener('online', l);
      window.addEventListener('offline', l);
      return () => {
        window.removeEventListener('online', l);
        window.removeEventListener('offline', l);
      };
    },
    () => navigator.onLine,
  );
}

/* Last-seen copies of class lists, so a register opens offline. */
export function cacheSet(key: string, value: unknown): void {
  try {
    localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(value));
  } catch {
    /* storage full: the app still works online */
  }
}

export function cacheGet<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

/** Fetches fresh data and remembers it; falls back to the remembered copy when offline. */
export async function cachedGet<T>(key: string, path: string): Promise<{ data: T; stale: boolean }> {
  try {
    const data = await api<T>(path);
    cacheSet(key, data);
    return { data, stale: false };
  } catch (err) {
    const cached = err instanceof ApiError && err.status === 0 ? cacheGet<T>(key) : null;
    if (cached) return { data: cached, stale: true };
    throw err;
  }
}

if (typeof window !== 'undefined') window.addEventListener('online', () => void flush());
