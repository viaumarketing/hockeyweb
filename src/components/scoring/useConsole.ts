'use client';
// The console's state on the device: the game sheet as the server last sent it, plus every
// command made since, applied at once with the same reducer the server runs. Commands wait in an
// offline queue (localStorage) and are sent one at a time, in order, each with its request id, so
// flaky rink Wi-Fi loses nothing and nothing is saved twice. Other consoles' changes arrive over
// the live bus.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useLive } from '@/components/live/useLive';
import { type Command, referencedIds, withIds } from '@/lib/scoring/commands';
import { applyCommand, CommandError } from '@/lib/scoring/reducer';
import type { ConsoleReport, ConsoleState, ConsoleSubmission, ReduceContext, RosterPlayer, Sheet } from '@/lib/scoring/types';

export interface QueueItem {
  requestId: string;
  command: Command;
  /** what the scorekeeper did, for messages: "Goal #12 Gagné" */
  label: string;
  /** when it was made (server-aligned ms) */
  at: number;
  /** temporary ids the reducer gave the rows it makes, in order (replays give the same ones) */
  temps: number[];
  /** the row it made (a temporary id), mapped to the saved id when the server answers */
  created: number | null;
  /** what undoes it once it is saved */
  inverse: Command[];
  tries: number;
}

export type SyncState = 'synced' | 'saving' | 'offline' | 'signed-out';

export interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'success' | 'error';
  /** the request id this toast can undo */
  undo?: string;
}

export interface Snapshot {
  base: ConsoleState;
  /** the sheet with the queue applied: what the console shows */
  sheet: Sheet;
  queue: QueueItem[];
  sync: SyncState;
  toasts: Toast[];
  inFlight: string | null;
  /** server clock minus this device's clock (ms) */
  offset: number;
  /** when the server last answered (device ms) */
  lastSync: number | null;
}

export interface SendResult {
  ok: boolean;
  error?: string;
  requestId?: string;
  /** the temporary id of the row the command made */
  created?: number | null;
}

const RETRY_MS = [1000, 2000, 4000, 8000, 15000];
/** the games whose last game sheet this device keeps (to open offline) */
const KEPT = 'hw-score-bases';
const KEEP_GAMES = 5;

function requestId(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return `c${Date.now().toString(36)}${Array.from(bytes, b => b.toString(36).padStart(2, '0')).join('')}`.slice(0, 40);
}

function inverseOf(c: Command, created: number | null): Command[] {
  switch (c.type) {
    case 'goal.add': {
      if (!created) return [];
      const out: Command[] = [{ type: 'event.delete', eventId: created }];
      if (c.addShot !== false) out.push({ type: 'shots.adjust', teamId: c.teamId, period: c.period, delta: -1, playerId: c.shooterShot ? c.playerId ?? null : null });
      return out;
    }
    case 'penalty.add':
    case 'goalie.set':
    case 'timeout':
      return created ? [{ type: 'event.delete', eventId: created }] : [];
    case 'shootout.add':
      return created ? [{ type: 'shootout.delete', attemptId: created }] : [];
    case 'spot.add':
      return created ? [{ type: 'spot.delete', spotId: created }] : [];
    case 'shots.adjust':
      return [{ ...c, delta: -c.delta }];
    default:
      return [];
  }
}

export class ConsoleStore {
  private snap: Snapshot;
  private listeners = new Set<() => void>();
  private idMap = new Map<number, number>();
  private nextTemp = -1;
  private flushing = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private toastSeq = 0;
  private recent = new Map<string, QueueItem>();
  private started = false;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** the latest version another console announced (another device scoring the same game) */
  private seenVersion = 0;
  private readonly key: string;
  private readonly baseKey: string;
  private readonly url: string;

  constructor(initial: ConsoleState) {
    this.key = `hw-score-q-${initial.sheet.game.id}`;
    this.baseKey = `hw-score-base-${initial.sheet.game.id}`;
    this.url = `/api/score/${initial.sheet.game.id}`;
    this.snap = {
      base: initial, sheet: initial.sheet, queue: [], sync: 'synced', toasts: [], inFlight: null,
      offset: initial.serverNow - Date.now(), lastSync: Date.now(),
    };
  }

  // ---- for React ----
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  get = () => this.snap;

  private set(patch: Partial<Snapshot>) {
    const baseChanged = patch.base && patch.base !== this.snap.base;
    this.snap = { ...this.snap, ...patch };
    for (const fn of this.listeners) fn();
    if (baseChanged) this.keepBase();
  }

  /**
   * Keep the latest game sheet from the server on the device: a console page opened offline (an
   * older copy kept by the service worker) starts from it instead.
   */
  private keepBase() {
    if (this.saveTimer || typeof window === 'undefined') return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        localStorage.setItem(this.baseKey, JSON.stringify({ v: 1, base: this.snap.base, offset: this.snap.offset }));
        const id = this.snap.base.sheet.game.id;
        const kept = (JSON.parse(localStorage.getItem(KEPT) || '[]') as number[]).filter(x => x !== id);
        kept.push(id);
        for (const old of kept.splice(0, Math.max(0, kept.length - KEEP_GAMES))) localStorage.removeItem(`hw-score-base-${old}`);
        localStorage.setItem(KEPT, JSON.stringify(kept));
      } catch {
        /* storage full or blocked: the page itself still has the sheet */
      }
    }, 1500);
  }

  /** The kept game sheet, when it is newer than the one this page came with (an offline copy of the page). */
  private restoreBase() {
    try {
      const saved = JSON.parse(localStorage.getItem(this.baseKey) || 'null') as { v: number; base: ConsoleState; offset: number } | null;
      const initial = this.snap.base;
      // a page more than two minutes old came from the device's copy: its server time is stale
      const stale = Math.abs(initial.serverNow - Date.now()) > 120_000;
      if (saved?.v === 1 && saved.base?.sheet?.game?.id === initial.sheet.game.id && saved.base.sheet.game.version > initial.sheet.game.version) {
        // a copy kept before the league's player stats (roster limits, shot locations) reached the
        // console keeps this page's rules
        const kept = saved.base.rules;
        const rules = kept?.stats ? { ...kept, lineup: kept.lineup ?? initial.rules.lineup, shotMap: kept.shotMap ?? initial.rules.shotMap } : initial.rules;
        this.set({ base: { ...initial, ...saved.base, rules }, sheet: saved.base.sheet, offset: stale ? Number(saved.offset) || 0 : this.snap.offset });
        return true;
      }
      if (stale) this.set({ offset: saved?.v === 1 ? Number(saved.offset) || 0 : 0 });
      return stale;
    } catch {
      return false;
    }
  }

  /** Now, on the server's clock. */
  now = () => Date.now() + this.snap.offset;

  // ---- lifecycle ----
  start() {
    if (this.started) return;
    this.started = true;
    const old = this.restoreBase();
    try {
      const saved = JSON.parse(localStorage.getItem(this.key) || 'null');
      if (saved?.v === 1 && Array.isArray(saved.queue)) {
        this.idMap = new Map(saved.idMap || []);
        this.nextTemp = Math.min(-1, Number(saved.nextTemp) || -1);
        if (saved.queue.length) {
          this.set({ queue: saved.queue });
          this.rebuild();
        }
      }
    } catch {
      /* a damaged queue is ignored */
    }
    window.addEventListener('online', this.onOnline);
    window.addEventListener('offline', this.onOffline);
    document.addEventListener('visibilitychange', this.onVisible);
    if (this.snap.queue.length) this.kick();
    // opened from the device's copy: catch up with the server as soon as it answers
    if (old) void this.refresh();
  }

  stop() {
    this.started = false;
    window.removeEventListener('online', this.onOnline);
    window.removeEventListener('offline', this.onOffline);
    document.removeEventListener('visibilitychange', this.onVisible);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
  }

  private onOnline = () => {
    this.kick(true);
    void this.refresh();
  };

  private onOffline = () => {
    if (this.snap.queue.length) this.set({ sync: 'offline' });
  };

  private onVisible = () => {
    if (document.visibilityState === 'visible') {
      void this.refresh();
      this.kick(true);
    }
  };

  /** A live message about this game. */
  onLive = (event: string, data: Record<string, unknown>) => {
    if (event === 'game') this.seenVersion = Math.max(this.seenVersion, Number(data.version) || 0);
    if (this.snap.inFlight) return; // its answer carries the latest sheet (or a newer one is loaded then)
    // the stream came back (it may have missed changes), or a team sent its lineup from the office
    if (event === 'resync' || (event === 'game' && data.change === 'lineup')) return this.refreshSoon();
    if (event === 'game' && Number(data.version) > this.snap.base.sheet.game.version) this.refreshSoon();
  };

  // ---- the view ----
  private ctx(now: number, temps: number[], replay: boolean): ReduceContext {
    const b = this.snap.base;
    let i = 0;
    return {
      rules: b.rules, roster: b.roster, defaultStarters: b.defaultStarters, now,
      newId: () => {
        if (replay && i < temps.length) return temps[i++];
        const id = this.nextTemp--;
        temps.push(id);
        i++;
        return id;
      },
    };
  }

  /** The base sheet with the queue applied (a command that no longer applies is left out of the view). */
  private rebuild() {
    let sheet = this.snap.base.sheet;
    for (const item of this.snap.queue) {
      try {
        sheet = applyCommand(sheet, item.command, this.ctx(item.at, item.temps, true)).sheet;
      } catch {
        /* the server will refuse it too, and say why */
      }
    }
    this.set({ sheet });
  }

  private persist() {
    try {
      if (!this.snap.queue.length && this.idMap.size === 0) localStorage.removeItem(this.key);
      else localStorage.setItem(this.key, JSON.stringify({ v: 1, queue: this.snap.queue, idMap: [...this.idMap].slice(-300), nextTemp: this.nextTemp }));
    } catch {
      /* storage full or blocked: the queue still lives in memory */
    }
  }

  // ---- commands ----
  /** Apply a command at once and queue it for the server. Refused here: nothing is queued. */
  send = (command: Command, label: string): SendResult => {
    // removing something that never reached the server: take it out of the queue instead
    const tempId = command.type === 'event.delete' ? command.eventId
      : command.type === 'shootout.delete' ? command.attemptId
        : command.type === 'spot.delete' ? command.spotId : 0;
    if (tempId < 0) {
      const id = tempId;
      const maker = this.snap.queue.find(q => q.temps.includes(id));
      if (maker && maker.created === id && this.snap.inFlight !== maker.requestId) {
        this.removeItem(maker.requestId);
        return { ok: true };
      }
    }
    const temps: number[] = [];
    const now = this.now();
    let created: number | null;
    let sheet: Sheet;
    try {
      const res = applyCommand(this.snap.sheet, command, this.ctx(now, temps, false));
      sheet = res.sheet;
      created = res.createdId;
    } catch (err) {
      if (err instanceof CommandError) return { ok: false, error: err.message };
      throw err;
    }
    const item: QueueItem = { requestId: requestId(), command, label, at: now, temps, created, inverse: inverseOf(command, created), tries: 0 };
    this.set({ queue: [...this.snap.queue, item], sheet });
    this.persist();
    // a new command is worth a try right away, even while waiting to retry
    this.kick(true);
    return { ok: true, requestId: item.requestId, created };
  };

  /** Take a queued command out, with the ones made on what it created. */
  private removeItem(rid: string) {
    const item = this.snap.queue.find(q => q.requestId === rid);
    if (!item) return;
    const madeIds = new Set(item.temps);
    const queue = this.snap.queue.filter(q => q.requestId !== rid && !referencedIds(q.command).some(id => madeIds.has(id)));
    this.set({ queue });
    this.rebuild();
    this.persist();
  }

  /** Undo a command: still waiting, it is dropped; already saved, its opposite is sent. */
  undo = (rid: string): SendResult => {
    const queued = this.snap.queue.find(q => q.requestId === rid);
    if (queued && this.snap.inFlight !== rid) {
      this.removeItem(rid);
      return { ok: true };
    }
    const item = queued ?? this.recent.get(rid);
    if (!item || !item.inverse.length) return { ok: false, error: 'That can no longer be undone here: change it in the event list.' };
    for (const c of item.inverse) {
      const r = this.send(c, `Undo ${item.label}`);
      if (!r.ok) return r;
    }
    return { ok: true };
  };

  // ---- messages ----
  toast = (text: string, tone: Toast['tone'] = 'info', undo?: string) => {
    const t: Toast = { id: ++this.toastSeq, text, tone, undo };
    this.set({ toasts: [...this.snap.toasts.slice(-3), t] });
    setTimeout(() => this.dismiss(t.id), tone === 'error' ? 9000 : undo ? 7000 : 4000);
  };

  dismiss = (id: number) => {
    if (this.snap.toasts.some(t => t.id === id)) this.set({ toasts: this.snap.toasts.filter(t => t.id !== id) });
  };

  // ---- talking to the server ----
  /** Send the queue now (soon, after a failure, unless now is true). */
  kick(now = false) {
    if (now && this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.retryTimer) return;
    void this.flush();
  }

  /** The command as the server gets it: saved ids, and a running clock's time as of now. */
  private prepare(item: QueueItem): Command | null {
    const c = withIds(item.command, id => this.idMap.get(id));
    if (!c) return null;
    if (c.type === 'clock' && c.action === 'start' && c.remainingMs != null) {
      return { ...c, remainingMs: Math.max(0, c.remainingMs - Math.max(0, this.now() - item.at)) };
    }
    return c;
  }

  private drop(item: QueueItem, message: string) {
    this.set({ queue: this.snap.queue.filter(q => q.requestId !== item.requestId) });
    this.rebuild();
    this.persist();
    this.toast(message, 'error');
  }

  private async flush() {
    if (this.flushing || !this.started) return;
    this.flushing = true;
    let trouble = false;
    try {
      while (this.snap.queue.length && this.snap.sync !== 'signed-out') {
        const item = this.snap.queue[0];
        const command = this.prepare(item);
        if (!command) {
          this.drop(item, `${item.label}: it was made on something that never reached the server, so it was skipped.`);
          continue;
        }
        this.set({ inFlight: item.requestId, sync: 'saving' });
        let res: Response | null = null;
        try {
          res = await fetch(this.url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ requestId: item.requestId, command }),
            cache: 'no-store',
            credentials: 'same-origin',
            signal: AbortSignal.timeout(15_000),
          });
        } catch {
          res = null;
        }
        if (res?.ok) {
          const data = (await res.json()) as {
            createdId: number | null; sheet: Sheet; roster: RosterPlayer[] | null; reports?: ConsoleReport[] | null;
            submissions?: ConsoleSubmission[] | null; serverNow: number;
          };
          if (item.created != null && data.createdId) this.idMap.set(item.created, data.createdId);
          this.recent.set(item.requestId, item);
          if (this.recent.size > 30) this.recent.delete(this.recent.keys().next().value!);
          const base = {
            ...this.snap.base, sheet: data.sheet, roster: data.roster ?? this.snap.base.roster, reports: data.reports ?? this.snap.base.reports,
            submissions: data.submissions ?? this.snap.base.submissions,
          };
          this.set({ base, queue: this.snap.queue.filter(q => q.requestId !== item.requestId), offset: data.serverNow - Date.now(), lastSync: Date.now() });
          this.rebuild();
          this.persist();
          // another device saved a change while this one was on its way
          if (this.seenVersion > data.sheet.game.version) this.refreshSoon();
          continue;
        }
        if (res?.status === 401) {
          this.set({ sync: 'signed-out' });
          break;
        }
        if (res && res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          this.drop(item, `${item.label} was not saved: ${data.error || `the server refused it (${res.status})`}`);
          this.refreshSoon();
          continue;
        }
        item.tries++;
        trouble = true;
        break;
      }
    } finally {
      this.flushing = false;
      const left = this.snap.queue.length;
      const sync: SyncState = this.snap.sync === 'signed-out' ? 'signed-out' : trouble ? 'offline' : left ? 'saving' : 'synced';
      this.set({ inFlight: null, sync });
      if (trouble && this.started) {
        const tries = this.snap.queue[0]?.tries ?? 1;
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          void this.flush();
        }, RETRY_MS[Math.min(tries - 1, RETRY_MS.length - 1)]);
      }
    }
  }

  private refreshSoon() {
    if (this.refreshTimer) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.refresh();
    }, 250);
  }

  /** Load the game sheet again (another console changed it, or this one came back online). */
  refresh = async () => {
    try {
      const res = await fetch(this.url, { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(15_000) });
      if (res.status === 401) return this.set({ sync: 'signed-out' });
      if (!res.ok) return;
      const { state } = (await res.json()) as { state: ConsoleState };
      // a command on its way brings a newer sheet with its answer
      if (this.snap.inFlight || state.sheet.game.version < this.snap.base.sheet.game.version) return;
      this.set({ base: state, offset: state.serverNow - Date.now(), lastSync: Date.now(), sync: this.snap.sync === 'signed-out' ? (this.snap.queue.length ? 'saving' : 'synced') : this.snap.sync });
      this.rebuild();
      if (this.snap.queue.length) this.kick();
    } catch {
      /* offline: the queue keeps everything */
    }
  };

  /**
   * A command only the server can carry out (adding a player to a roster): sent at once, not
   * queued, so it needs a connection.
   */
  direct = async (command: Command): Promise<SendResult & { createdId?: number | null }> => {
    let res: Response;
    try {
      res = await fetch(this.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: requestId(), command }),
        cache: 'no-store',
        credentials: 'same-origin',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      return { ok: false, error: 'This needs a connection to the server. Try again when the console is back online.' };
    }
    const data = (await res.json().catch(() => ({}))) as { error?: string; createdId?: number | null; sheet?: Sheet; roster?: RosterPlayer[] | null; serverNow?: number };
    if (res.status === 401) this.set({ sync: 'signed-out' });
    if (!res.ok || !data.sheet) return { ok: false, error: data.error || `The server refused it (${res.status}).` };
    if (data.sheet.game.version >= this.snap.base.sheet.game.version) {
      this.set({ base: { ...this.snap.base, sheet: data.sheet, roster: data.roster ?? this.snap.base.roster }, lastSync: Date.now() });
      this.rebuild();
    }
    return { ok: true, createdId: data.createdId ?? null };
  };

  /** After signing in again in another tab. */
  resume = () => {
    this.set({ sync: this.snap.queue.length ? 'saving' : 'synced' });
    this.kick(true);
    void this.refresh();
  };
}

export function useConsole(initial: ConsoleState) {
  const [store] = useState(() => new ConsoleStore(initial));
  const snap = useSyncExternalStore(store.subscribe, store.get, store.get);
  useEffect(() => {
    store.start();
    return () => store.stop();
  }, [store]);
  useLive([`game:${initial.sheet.game.id}`], store.onLive);
  return { snap, store };
}
