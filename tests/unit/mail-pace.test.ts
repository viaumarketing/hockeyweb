// Messages to Resend are spaced out: each waits for its turn, MAIL_GAP_MS after the one before.
import { describe, expect, it } from 'vitest';
import { mailTurn } from '@/lib/mail-pace';

describe('mail pacing', () => {
  it('spaces a burst out and lets a lone message go at once', () => {
    const t = 1_000_000;
    expect(mailTurn(t, 550)).toBe(0);
    expect(mailTurn(t, 550)).toBe(550);
    expect(mailTurn(t + 100, 550)).toBe(1000);
    // long after the burst
    expect(mailTurn(t + 10_000, 550)).toBe(0);
  });
});
