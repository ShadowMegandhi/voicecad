// What the line above the command box says about the last thing you sent: on its way, being worked on,
// waiting for your Confirm, done, or refused. Kept free of React so it can be tested directly.

export interface SentCommand {
  text: string;
  /** When it was sent (ms). */
  at: number;
  /** Set when the server has answered. */
  done?: { ok: boolean; outcome: 'pending' | 'committed' | 'none'; message: string; at: number };
}

export interface CommandStatus {
  tone: 'busy' | 'ok' | 'error';
  text: string;
}

const QUOTE_MAX = 60;
const SENDING_MS = 2000;
/** After this long the wait is almost certainly the AI designer drafting a whole design. */
const LONG_WAIT_MS = 8000;
const OK_SHOWN_MS = 8000;
const ERROR_SHOWN_MS = 20_000;

const quote = (text: string) => `“${text.length > QUOTE_MAX ? `${text.slice(0, QUOTE_MAX)}…` : text}”`;

export function commandStatus(sent: SentCommand | null, now: number): CommandStatus | null {
  if (!sent) return null;
  const { done } = sent;
  if (!done) {
    const waited = now - sent.at;
    if (waited < SENDING_MS) return { tone: 'busy', text: `Sending ${quote(sent.text)}…` };
    const seconds = Math.floor(waited / 1000);
    const why = waited >= LONG_WAIT_MS ? ' The AI designer can take a minute or two for a whole design.' : '';
    return { tone: 'busy', text: `Sent. Working on ${quote(sent.text)}… ${seconds} s${why}` };
  }
  if (now - done.at > (done.ok ? OK_SHOWN_MS : ERROR_SHOWN_MS)) return null;
  if (!done.ok) return { tone: 'error', text: `Not done: ${done.message}` };
  if (done.outcome === 'pending') return { tone: 'ok', text: `Received ${quote(sent.text)}. Check the preview, then Confirm.` };
  return { tone: 'ok', text: done.outcome === 'committed' ? `Done: ${done.message}` : done.message };
}
