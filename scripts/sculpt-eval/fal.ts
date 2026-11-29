// Minimal client for fal.ai's queue API (https://fal.ai/docs/model-apis/model-endpoints/queue), using fetch only.
// Submit returns status / result links; those links are used as given (they drop the endpoint's sub-path).

export class FalError extends Error {}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function falRun(endpoint: string, input: Record<string, unknown>, opts: { key: string; timeoutMs?: number; pollMs?: number }): Promise<{ result: Record<string, unknown>; seconds: number; inferenceSeconds?: number }> {
  const headers = { Authorization: `Key ${opts.key}`, 'Content-Type': 'application/json' };
  const started = Date.now();
  const submit = await fetch(`https://queue.fal.run/${endpoint}`, { method: 'POST', headers, body: JSON.stringify(input) });
  const queued = await submit.json().catch(() => null) as { request_id?: string; status_url?: string; response_url?: string; cancel_url?: string; detail?: unknown } | null;
  if (!submit.ok || !queued?.status_url || !queued.response_url) throw new FalError(`submit failed (HTTP ${submit.status}): ${JSON.stringify(queued?.detail ?? queued).slice(0, 300)}`);
  const deadline = started + (opts.timeoutMs ?? 15 * 60_000);
  for (;;) {
    await wait(opts.pollMs ?? 3000);
    const res = await fetch(queued.status_url, { headers });
    const status = await res.json().catch(() => null) as { status?: string; error?: unknown; metrics?: { inference_time?: number } } | null;
    if (status?.status === 'COMPLETED') {
      if (status.error) throw new FalError(`provider error: ${JSON.stringify(status.error).slice(0, 300)}`);
      const out = await fetch(queued.response_url, { headers });
      const result = await out.json().catch(() => null) as Record<string, unknown> | null;
      if (!out.ok || !result) throw new FalError(`result fetch failed (HTTP ${out.status}): ${JSON.stringify(result).slice(0, 300)}`);
      return { result, seconds: (Date.now() - started) / 1000, inferenceSeconds: status.metrics?.inference_time };
    }
    if (!res.ok && res.status !== 202) throw new FalError(`status check failed (HTTP ${res.status})`);
    if (Date.now() > deadline) {
      if (queued.cancel_url) await fetch(queued.cancel_url, { method: 'PUT', headers }).catch(() => null);
      throw new FalError('timed out waiting for the provider');
    }
  }
}
