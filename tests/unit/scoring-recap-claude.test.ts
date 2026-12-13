// The Claude recap writer against a stand-in for the Messages API: what it sends, what it keeps.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClaudeError, claudeRecap } from '@/lib/scoring/recap/claude';
import type { RecapFacts, RecapText } from '@/lib/scoring/recap/write';

const facts = { id: 1, home: { id: 1, city: 'Hometown', name: 'Hawks', abbr: 'HOM' } } as unknown as RecapFacts;
const site: RecapText = { title: 'Hawks beat Owls 3-1', summary: 'Final: Awayville 1, Hometown 3.', story: 'The site story.', tail: '**Three stars**\n\n1. A', body: '' };
const story = 'Alex Smith scored twice as the Hometown Hawks beat the Awayville Owls 3-1 on Saturday night.\n\n## Not a heading\n\n- a list item with a [link](https://example.com)';

function answer(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
const message = (text: string, stop = 'end_turn') => ({ type: 'message', stop_reason: stop, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }] });

describe('claude recap writer', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('asks for structured output with fallbacks, and keeps the site tail', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-key');
    vi.stubEnv('RECAP_MODEL', '');
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return answer(200, message(JSON.stringify({ title: 'Smith leads Hawks past Owls.', summary: 'Smith scores twice.', story })));
    }));
    const out = await claudeRecap(facts, site);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.anthropic.com/v1/messages');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers).toMatchObject({ 'x-api-key': 'test-key', 'anthropic-version': '2026-10-21', 'anthropic-beta': 'server-side-fallback-2026-07-01' });
    const body = JSON.parse(String(calls[0].init.body));
    expect(body).toMatchObject({ model: 'claude-opus-5-5', fallbacks: 'default', output_config: { effort: 'medium', format: { type: 'json_schema' } } });
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('thinking');
    expect(out.title).toBe('Smith leads Hawks past Owls');
    expect(out.summary).toBe('Smith scores twice.');
    expect(out.body).toBe('Alex Smith scored twice as the Hometown Hawks beat the Awayville Owls 3-1 on Saturday night.\n\nNot a heading\n\na list item with a link\n\n**Three stars**\n\n1. A');
  });

  it('tries once more without fallbacks when they are refused, and reports a decline', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-key');
    vi.stubEnv('RECAP_MODEL', 'claude-sonnet-5-5');
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      bodies.push(body);
      if (body.fallbacks) return answer(400, { type: 'error', error: { type: 'invalid_request_error', message: 'fallbacks' } });
      return answer(200, message('', 'refusal'));
    }));
    const err = await claudeRecap(facts, site).catch(e => e);
    expect(err).toBeInstanceOf(ClaudeError);
    expect(err.message).toBe('Claude declined to write it');
    expect(bodies.map(b => [b.model, 'fallbacks' in b])).toEqual([['claude-sonnet-5-5', true], ['claude-sonnet-5-5', false]]);
  });

  it('needs a key, and explains a refused one', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    await expect(claudeRecap(facts, site)).rejects.toThrow(/no Anthropic API key/);
    vi.stubEnv('ANTHROPIC_API_KEY', 'bad-key');
    vi.stubGlobal('fetch', vi.fn(async () => answer(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } })));
    await expect(claudeRecap(facts, site)).rejects.toThrow('the Anthropic API key was refused');
  });
});
