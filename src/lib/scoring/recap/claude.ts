// Claude writes a game recap when the league chose it (settings.recaps.writer = 'claude') and the
// server has an Anthropic API key (ANTHROPIC_API_KEY). Plain HTTPS to the Messages API, with no
// package to install. Claude writes the headline, the summary and the story from the same facts as
// the site's own writer; the stars, the next games and the scoring under it stay the site's.
// RECAP_MODEL picks another model; ANTHROPIC_BASE_URL another endpoint (a proxy or gateway).
import { env } from '@/lib/env';
import type { RecapFacts, RecapText } from './write';

const DEFAULT_MODEL = 'claude-opus-5-5';
const VERSION = '2026-10-21';
/** a request the model declines is tried again on the model Anthropic recommends */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
const RETRY = new Set([408, 429, 500, 502, 503, 504, 529]);

const base = () => String(process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/+$/, '');
export const recapModel = () => String(process.env.RECAP_MODEL || '').trim() || DEFAULT_MODEL;
export const claudeReady = () => !!env.anthropicApiKey;

export class ClaudeError extends Error {
  constructor(message: string, readonly status = 0) {
    super(message);
  }
}

type ApiError = { error?: { type?: string; message?: string; details?: { error_code?: string } } } | null;

// what went wrong, in words for the league office (never the key, never the raw answer)
function explain(status: number, body: ApiError): string {
  const code = body?.error?.details?.error_code;
  if (status === 401) return 'the Anthropic API key was refused';
  if (status === 402 || code === 'enforced_spend_limit_reached') return 'the Anthropic account is out of credit or over its spending limit';
  if (status === 403) return 'the Anthropic API key is not allowed to use Claude for this';
  if (status === 404) return 'the Claude model was not found for this key (RECAP_MODEL)';
  if (status === 413) return 'the game sheet was too long to send';
  if (status === 429) return 'the Anthropic account is over its rate limit';
  if (status >= 500) return 'the Anthropic service is busy';
  return `the Anthropic service said no (${status})`;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function post(body: object, beta: string | null, timeoutMs: number): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = {
    'x-api-key': env.anthropicApiKey ?? '',
    'anthropic-version': VERSION,
    'content-type': 'application/json',
  };
  if (beta) headers['anthropic-beta'] = beta;
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    let data: unknown = null;
    try {
      res = await fetch(`${base()}/v1/messages`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
      data = await res.json().catch(() => null);
    } catch (err) {
      if (attempt < 2) {
        await sleep(2000 * (attempt + 1));
        continue;
      }
      throw new ClaudeError((err as Error)?.name === 'TimeoutError' ? 'Claude took too long to answer' : 'the Anthropic service could not be reached');
    }
    if (res.ok && data && typeof data === 'object') return data as Record<string, unknown>;
    const err = data as ApiError;
    // busy or rate limited: wait as long as the service asks (within reason), at most twice
    if (RETRY.has(res.status) && attempt < 2 && err?.error?.details?.error_code !== 'enforced_spend_limit_reached') {
      const after = Number(res.headers.get('retry-after'));
      await sleep(Math.min(30_000, Number.isFinite(after) && after > 0 ? after * 1000 : 3000 * (attempt + 1) ** 2));
      continue;
    }
    throw new ClaudeError(res.ok ? 'Claude\'s answer could not be read' : explain(res.status, err), res.status);
  }
}

const SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'The headline, at most 80 characters' },
    summary: { type: 'string', description: 'One or two sentences for the news list and link previews, at most 250 characters' },
    story: { type: 'string', description: 'The story: 3 to 5 short paragraphs separated by blank lines' },
  },
  required: ['title', 'summary', 'story'],
  additionalProperties: false,
};

const SYSTEM = `You write game recaps for a hockey league's website, in the style of a wire-service sports story: plain, accurate, past tense, short paragraphs.

You get the facts of one game as JSON, and a recap the website wrote from them with fixed sentences. Write a better story from the same facts.

Rules:
- Use only the facts given. Never invent quotes, injuries, crowd reactions, streaks, rivalries or anything else not in the facts. If a fact is not there, leave it out.
- Refer to players by name: full name the first time, last name after. Don't use he, she, him or her for a player.
- Name teams the way the facts do: the city and the team name the first time, the team name after.
- Scores like 4-2, with the winner's score first. Times like 4:12 into the second period ("time" is the time elapsed in the period; "periodLen" is a regulation period in seconds).
- "score" is the final score; in a shootout the winner gets one goal for the shootout. "records" are each team's record after the game, as wins-losses-overtime losses (then shootout losses).
- "milestones", when there, are what players reached in the game: a career total (a first goal, a 100th point, counting the games on the website) or a big night (a hat trick). A career milestone is worth a sentence.
- The story is plain text paragraphs separated by blank lines: no headings, no lists, no links, no markdown. 120 to 220 words.
- The website adds the three stars, the next games and the scoring summary under your story, so don't list them; you may mention who stood out.
- The headline: at most 80 characters, no final period. The summary: one or two sentences, at most 250 characters.`;

/** Claude's headline, summary and story; the body ends with the site's own tail. Throws a ClaudeError. */
export async function claudeRecap(facts: RecapFacts, site: RecapText, o: { timeoutMs?: number } = {}): Promise<Pick<RecapText, 'title' | 'summary' | 'body'>> {
  if (!claudeReady()) throw new ClaudeError('there is no Anthropic API key (ANTHROPIC_API_KEY)');
  const timeoutMs = o.timeoutMs ?? 180_000;
  const body = {
    model: recapModel(),
    max_tokens: 16_000,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
    system: SYSTEM,
    messages: [{
      role: 'user',
      content: `The game, as JSON:\n${JSON.stringify(facts)}\n\nThe website's own recap:\nHeadline: ${site.title}\nSummary: ${site.summary}\n\n${site.story}`,
    }],
  };
  let msg: Record<string, unknown>;
  try {
    msg = await post({ ...body, fallbacks: 'default' }, FALLBACK_BETA, timeoutMs);
  } catch (err) {
    // a model, an account or a gateway that does not take fallbacks: once more without them
    if (!(err instanceof ClaudeError) || err.status !== 400) throw err;
    msg = await post(body, null, timeoutMs);
  }
  if (msg.stop_reason === 'refusal') throw new ClaudeError('Claude declined to write it');
  if (msg.stop_reason === 'max_tokens') throw new ClaudeError('Claude ran out of room');
  const blocks = Array.isArray(msg.content) ? (msg.content as { type?: string; text?: string }[]) : [];
  const text = blocks.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('');
  let out: { title?: unknown; summary?: unknown; story?: unknown };
  try {
    out = JSON.parse(text);
  } catch {
    throw new ClaudeError('Claude\'s answer could not be read');
  }
  const clean = (v: unknown) => String(typeof v === 'string' ? v : '').replace(/\r\n?/g, '\n').trim();
  const title = clean(out.title).replace(/\.$/, '');
  const summary = clean(out.summary);
  // paragraphs only: markdown headings, lists and links are taken out
  const story = clean(out.story).split(/\n{2,}/)
    .map(p => p.replace(/^\s*(#+|[-*]|\d+[.)])\s+/gm, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_]{2}([^*_]+)[*_]{2}/g, '$1').trim())
    .filter(Boolean).join('\n\n');
  if (title.length < 8 || story.length < 80) throw new ClaudeError('Claude\'s answer was too short');
  return { title: title.slice(0, 120), summary: summary.slice(0, 300) || site.summary, body: site.tail ? `${story}\n\n${site.tail}` : story };
}
