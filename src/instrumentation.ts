// Runs once when a server process starts, before it serves requests: see src/server/boot.ts.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  if (process.env.NEXT_PHASE === 'phase-production-build') return;
  const { boot } = await import('./server/boot');
  await boot();
}
