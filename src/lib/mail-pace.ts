// Messages go to Resend one at a time and at least MAIL_GAP_MS apart (550 ms: Resend takes two a
// second), so a burst of alerts doesn't run into its limit. A message that still gets "too many
// requests" (429) is tried again by its job a minute later.
import { env } from '@/lib/env';

let next = 0;

/** How long to wait before sending the next message (and books its turn). */
export function mailTurn(now = Date.now(), gap = env.mailGapMs): number {
  const at = Math.max(now, next);
  next = at + gap;
  return at - now;
}

export async function waitMailTurn(): Promise<void> {
  const ms = mailTurn();
  if (ms > 0) await new Promise(r => setTimeout(r, ms));
}
