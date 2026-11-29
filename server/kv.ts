// Storage and locking for the hosted site (server/hosted.ts).
// Storage is Upstash Redis over REST when configured, else this instance's memory.
// The lock makes sure only one request at a time changes a project.
import { randomBytes } from 'node:crypto';

export interface Kv {
  readonly persistent: boolean;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlS: number): Promise<void>;
  setNx(key: string, value: string, ttlMs: number): Promise<boolean>;
  /** Give the key a new lifetime, only if it still holds `value` (one atomic step). True when it did. */
  expireIfEquals(key: string, value: string, ttlMs: number): Promise<boolean>;
  /** Delete the key, only if it still holds `value` (one atomic step). */
  delIfEquals(key: string, value: string): Promise<void>;
  del(key: string): Promise<void>;
}

export function redisKv(url: string, token: string): Kv {
  const call = async (...cmd: (string | number)[]) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(cmd),
    });
    const body = (await res.json()) as { result?: unknown; error?: string };
    if (!res.ok || body.error) throw new Error(`Redis ${cmd[0]} failed: ${body.error ?? res.status}`);
    return body.result;
  };
  return {
    persistent: true,
    get: async (k) => ((await call('GET', k)) as string | null) ?? null,
    set: async (k, v, ttl) => { await call('SET', k, v, 'EX', ttl); },
    setNx: async (k, v, ttl) => (await call('SET', k, v, 'NX', 'PX', ttl)) === 'OK',
    expireIfEquals: async (k, v, ttl) => (await call('EVAL', "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('pexpire',KEYS[1],ARGV[2]) end return 0", 1, k, v, ttl)) === 1,
    delIfEquals: async (k, v) => { await call('EVAL', "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) end return 0", 1, k, v); },
    del: async (k) => { await call('DEL', k); },
  };
}

export function memoryKv(): Kv {
  const m = new Map<string, { v: string; until: number }>();
  const live = (k: string) => {
    const e = m.get(k);
    if (e && e.until < Date.now()) m.delete(k);
    return m.get(k) ?? null;
  };
  return {
    persistent: false,
    get: async (k) => live(k)?.v ?? null,
    set: async (k, v, ttl) => { m.set(k, { v, until: Date.now() + ttl * 1000 }); },
    setNx: async (k, v, ttl) => {
      if (live(k)) return false;
      m.set(k, { v, until: Date.now() + ttl });
      return true;
    },
    expireIfEquals: async (k, v, ttl) => {
      if (live(k)?.v !== v) return false;
      m.set(k, { v, until: Date.now() + ttl });
      return true;
    },
    delIfEquals: async (k, v) => { if (live(k)?.v === v) m.delete(k); },
    del: async (k) => { m.delete(k); },
  };
}

/** The project stayed locked by another request for the whole wait. Nothing was run. */
export class LockBusy extends Error {
  constructor() {
    super('This project is busy with another request (the AI designer may still be working). Try again in a moment.');
    this.name = 'LockBusy';
  }
}

export interface LockOptions {
  /** How long a lock lives without being refreshed, so a crashed request cannot hold a project for ever. */
  ttlMs: number;
  /** How often the holder renews its lock while it is still working. Must be well under ttlMs. */
  refreshMs: number;
  /** How often a waiting request looks again. */
  pollMs: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const lockKey = (sid: string) => `voicecad:lock:${sid}`;

/**
 * Returns `withLock(projectId, work, waitMs)`: runs `work` while holding the project's lock.
 * The holder renews the lock for as long as it works, so a long job (an AI design can take minutes) is never
 * overtaken by another request that would then be overwritten when the job saves.
 * Throws LockBusy if the lock cannot be taken within `waitMs`.
 */
export function createLock(kv: Kv, { ttlMs, refreshMs, pollMs }: LockOptions) {
  return async function withLock<T>(sid: string, work: () => Promise<T>, waitMs: number): Promise<T> {
    const key = lockKey(sid);
    const token = randomBytes(8).toString('hex');
    const start = Date.now();
    while (!(await kv.setNx(key, token, ttlMs))) {
      if (Date.now() - start >= waitMs) throw new LockBusy();
      await sleep(pollMs);
    }
    const renew = setInterval(() => {
      void kv.expireIfEquals(key, token, ttlMs).catch(() => undefined); // a missed renewal is retried on the next tick
    }, refreshMs);
    try {
      return await work();
    } finally {
      clearInterval(renew);
      // A failed release must not replace the result of the work; the lock then simply runs out by itself.
      await kv.delIfEquals(key, token).catch((e) => console.error('[voicecad] could not release the project lock', e));
    }
  };
}
