// Background work on PostgreSQL (pg-boss): emails, alerts, recaps, video checks, daily reports and
// housekeeping. Jobs are rows in the database, so nothing is lost when an instance restarts, and
// with several instances each job runs once. Every instance can queue jobs; the ones started with
// RUN_WORKER (the default) also run them and send the scheduled ones.
import { PgBoss } from 'pg-boss';
import { connectionConfig } from '@/db';

export interface JobDef<T = unknown> {
  name: string;
  run: (data: T) => Promise<unknown>;
  /** jobs of this kind run at once, per instance */
  concurrency?: number;
  retryLimit?: number;
  retryDelaySec?: number;
  expireInSec?: number;
  /** cron schedule ("*\/5 * * * *"), in UTC unless tz is given */
  cron?: string;
  tz?: string;
}

interface State {
  boss: PgBoss | null;
  starting: Promise<PgBoss | null> | null;
  defs: Map<string, JobDef<any>>;
  working: boolean;
}
const g = globalThis as unknown as { __hwJobs?: State };
const state: State = g.__hwJobs ?? (g.__hwJobs = { boss: null, starting: null, defs: new Map(), working: false });

/** Register a kind of job. Modules call this at load; src/server/jobs.ts imports them all. */
export function defineJob<T>(def: JobDef<T>): JobDef<T> {
  state.defs.set(def.name, def as JobDef<any>);
  return def;
}

export function jobDefs(): JobDef<any>[] {
  return [...state.defs.values()];
}

/**
 * Connect to the job tables (creating them on first use). worker: also run jobs and send the
 * scheduled ones.
 */
export async function startJobs({ worker }: { worker: boolean }): Promise<PgBoss | null> {
  if (state.starting) return state.starting;
  state.starting = (async () => {
    const boss = new PgBoss({
      ...connectionConfig(),
      application_name: 'hockeyweb-jobs',
      schema: 'pgboss',
      max: 4,
      supervise: worker,
      schedule: worker,
    } as ConstructorParameters<typeof PgBoss>[0]);
    boss.on('error', err => console.error('[jobs]', (err as Error).message));
    await boss.start();
    for (const def of state.defs.values()) {
      await boss.createQueue(def.name, {
        retryLimit: def.retryLimit ?? 3,
        retryDelay: def.retryDelaySec ?? 30,
        expireInSeconds: def.expireInSec ?? 15 * 60,
      } as Parameters<PgBoss['createQueue']>[1]).catch(() => {});
    }
    if (worker) {
      for (const def of state.defs.values()) {
        await boss.work<unknown>(def.name, { localConcurrency: def.concurrency ?? 2 }, async jobs => {
          for (const job of jobs) await def.run(job.data);
        });
        if (def.cron) await boss.schedule(def.name, def.cron, {}, def.tz ? { tz: def.tz } : undefined);
        else await boss.unschedule(def.name).catch(() => {});
      }
      state.working = true;
    }
    state.boss = boss;
    return boss;
  })().catch(err => {
    console.error('[jobs] could not start:', (err as Error).message);
    state.starting = null;
    return null;
  });
  return state.starting;
}

export async function stopJobs(): Promise<void> {
  const boss = state.boss;
  state.boss = null;
  state.starting = null;
  state.working = false;
  if (boss) await boss.stop({ graceful: true, timeout: 10_000 } as never).catch(() => {});
}

export interface EnqueueOptions {
  /** run no sooner than this many seconds from now */
  delaySec?: number;
  /** at most one queued job with this key */
  singletonKey?: string;
  priority?: number;
}

/**
 * Queue a job. Where the job runner isn't running (scripts, tests), the job runs right here in
 * the background instead, so nothing waits on a worker that isn't there.
 */
export async function enqueue<T extends object>(name: string, data: T, opts: EnqueueOptions = {}): Promise<void> {
  const boss = state.boss ?? (state.starting ? await state.starting : null);
  if (boss) {
    await boss.send(name, data, {
      ...(opts.delaySec ? { startAfter: opts.delaySec } : {}),
      ...(opts.singletonKey ? { singletonKey: opts.singletonKey } : {}),
      ...(opts.priority ? { priority: opts.priority } : {}),
    });
    return;
  }
  const def = state.defs.get(name);
  if (!def) throw new Error(`Unknown job: ${name}`);
  const run = () => def.run(data).catch(err => console.error(`[jobs] ${name} failed:`, (err as Error).message));
  if (opts.delaySec) setTimeout(run, opts.delaySec * 1000).unref?.();
  else {
    const p: Promise<unknown> = run();
    inline.add(p);
    void p.finally(() => inline.delete(p));
  }
}

// jobs run in place, so tests can wait for them
const inline = new Set<Promise<unknown>>();
export async function settleInlineJobs(): Promise<void> {
  while (inline.size) await Promise.allSettled([...inline]);
}

export function jobsRunning(): { connected: boolean; working: boolean; kinds: string[] } {
  return { connected: !!state.boss, working: state.working, kinds: [...state.defs.keys()] };
}
