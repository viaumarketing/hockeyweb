// Demo data for the scoring module, added after the core demo (src/server/demo/seed.ts) in the
// same transaction. Keep it deterministic: use ctx.random, not Math.random.
import type { DemoContext } from '../context';

export async function seed(_ctx: DemoContext): Promise<void> {}
