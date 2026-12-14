// One request to a social network, with a time limit, answered as status and parsed body. A request
// that never got an answer (no connection, too slow) is worth another try later.
import 'server-only';
import { SocialError } from './rules';

export interface Answer {
  status: number;
  ok: boolean;
  body: unknown;
  headers: Headers;
}

export async function call(network: string, url: string, init: RequestInit = {}, timeoutMs = 25_000): Promise<Answer> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const slow = (err as Error)?.name === 'TimeoutError' || (err as Error)?.name === 'AbortError';
    throw new SocialError(`${network} didn’t answer${slow ? ' in time' : ''}. It tries again in a few minutes.`, { retry: true });
  }
  const text = await res.text().catch(() => '');
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = { text: text.slice(0, 500) };
    }
  }
  return { status: res.status, ok: res.ok, body, headers: res.headers };
}

/** A form body (application/x-www-form-urlencoded), leaving out empty values. */
export function form(fields: Record<string, string | number | null | undefined>): URLSearchParams {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) if (v != null && v !== '') p.set(k, String(v));
  return p;
}
