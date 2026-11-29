// The per-project lock used by the hosted site (server/kv.ts). Two bugs it must not have:
// a long job (the AI designer) losing its lock half-way, and a quick caller (Blender's poll) queueing behind it.
import { describe, expect, it } from 'vitest';
import { LockBusy, createLock, memoryKv } from '../server/kv';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('project lock', () => {
  it('runs one holder at a time and frees the lock afterwards', async () => {
    const lock = createLock(memoryKv(), { ttlMs: 200, refreshMs: 50, pollMs: 5 });
    const order: string[] = [];
    const first = lock('p1', async () => { order.push('a-start'); await sleep(40); order.push('a-end'); }, 500);
    await sleep(5);
    const second = lock('p1', async () => { order.push('b'); }, 500);
    await Promise.all([first, second]);
    expect(order).toEqual(['a-start', 'a-end', 'b']);
  });

  it('gives up with LockBusy when the wait runs out, without running the work', async () => {
    const lock = createLock(memoryKv(), { ttlMs: 500, refreshMs: 100, pollMs: 5 });
    let ran = false;
    const holder = lock('p1', () => sleep(120), 500);
    await sleep(5);
    await expect(lock('p1', async () => { ran = true; }, 30)).rejects.toBeInstanceOf(LockBusy);
    expect(ran).toBe(false);
    await holder;
  });

  it('keeps the lock for a job that runs longer than the lock lifetime', async () => {
    const lock = createLock(memoryKv(), { ttlMs: 60, refreshMs: 15, pollMs: 5 });
    let overlapped = false;
    let holding = false;
    const long = lock('p1', async () => { holding = true; await sleep(220); holding = false; }, 500);
    await sleep(100); // well past ttlMs: without the refresh the lock would have expired by now
    const other = lock('p1', async () => { overlapped = holding; }, 1000);
    await Promise.all([long, other]);
    expect(overlapped).toBe(false);
  });

  it('does not lock different projects against each other', async () => {
    const lock = createLock(memoryKv(), { ttlMs: 200, refreshMs: 50, pollMs: 5 });
    const holder = lock('p1', () => sleep(80), 500);
    await sleep(5);
    await expect(lock('p2', async () => 'ok', 20)).resolves.toBe('ok');
    await holder;
  });
});
