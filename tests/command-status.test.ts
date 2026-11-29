// The line above the command box that tells you whether what you typed was sent, is being worked on, or is done.
import { describe, expect, it } from 'vitest';
import { commandStatus } from '../src/commandStatus';

const T0 = 1_000_000;

describe('command status line', () => {
  it('shows nothing before anything is sent', () => {
    expect(commandStatus(null, T0)).toBeNull();
  });

  it('says "sending" straight away, quoting what was typed', () => {
    const s = commandStatus({ text: 'add a 40 mm cube', at: T0 }, T0 + 200);
    expect(s).toEqual({ tone: 'busy', text: 'Sending “add a 40 mm cube”…' });
  });

  it('counts the seconds while the server works, and explains a long wait', () => {
    expect(commandStatus({ text: 'make a chair', at: T0 }, T0 + 3000)?.text).toBe('Sent. Working on “make a chair”… 3 s');
    const long = commandStatus({ text: 'make a chair', at: T0 }, T0 + 12_000);
    expect(long?.tone).toBe('busy');
    expect(long?.text).toContain('12 s');
    expect(long?.text).toContain('AI designer');
  });

  it('tells you to confirm when the change is waiting for you', () => {
    const s = commandStatus({ text: 'add a cube', at: T0, done: { ok: true, outcome: 'pending', message: 'Create box?', at: T0 + 500 } }, T0 + 600);
    expect(s).toEqual({ tone: 'ok', text: 'Received “add a cube”. Check the preview, then Confirm.' });
  });

  it('reports a change that was applied, and a request that was refused', () => {
    const done = commandStatus({ text: 'confirm', at: T0, done: { ok: true, outcome: 'committed', message: 'Created box.', at: T0 + 500 } }, T0 + 600);
    expect(done).toEqual({ tone: 'ok', text: 'Done: Created box.' });
    const refused = commandStatus({ text: 'make it purple-ish', at: T0, done: { ok: false, outcome: 'none', message: 'No object named it.', at: T0 + 500 } }, T0 + 600);
    expect(refused).toEqual({ tone: 'error', text: 'Not done: No object named it.' });
  });

  it('clears a success after a few seconds but leaves a refusal up longer', () => {
    const ok = { text: 'x', at: T0, done: { ok: true, outcome: 'committed' as const, message: 'm', at: T0 } };
    const bad = { text: 'x', at: T0, done: { ok: false, outcome: 'none' as const, message: 'm', at: T0 } };
    expect(commandStatus(ok, T0 + 9000)).toBeNull();
    expect(commandStatus(bad, T0 + 9000)).not.toBeNull();
    expect(commandStatus(bad, T0 + 21_000)).toBeNull();
  });

  it('shortens a very long request', () => {
    const s = commandStatus({ text: 'a'.repeat(200), at: T0 }, T0);
    expect(s!.text.length).toBeLessThan(90);
    expect(s!.text).toContain('…”');
  });
});
