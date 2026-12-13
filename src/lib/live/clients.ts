// How many live-update streams this instance has open (shown in the platform's system page).
const g = globalThis as unknown as { __hwLiveClients?: { n: number } };
export const liveClients: { n: number } = g.__hwLiveClients ?? (g.__hwLiveClients = { n: 0 });
