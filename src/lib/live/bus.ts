// The message bus between app instances: PostgreSQL LISTEN/NOTIFY. Each process keeps one
// listening connection and re-emits what arrives on a local EventEmitter. A score saved on one
// instance reaches the fans connected to every other instance within milliseconds, with no Redis.
//
// Channels:
//   hw_live  — game and draft updates for open pages (Server-Sent Events, /api/live)
//   hw_cache — "this league's data changed": instances drop their cached standings and stats
import { EventEmitter } from 'node:events';
import pg from 'pg';
import { connectionConfig, pool } from '@/db';

export type BusChannel = 'hw_live' | 'hw_cache';
const CHANNELS: BusChannel[] = ['hw_live', 'hw_cache'];

class Bus extends EventEmitter {
  private client: pg.Client | null = null;
  private starting: Promise<void> | null = null;
  private retry = 0;
  connected = false;

  constructor() {
    super();
    this.setMaxListeners(0);
  }

  start(): Promise<void> {
    if (this.starting) return this.starting;
    this.starting = this.connect();
    return this.starting;
  }

  private async connect(): Promise<void> {
    const client = new pg.Client({
      ...connectionConfig(),
      application_name: 'hockeyweb-listen',
      keepAlive: true,
    });
    const reconnect = () => {
      if (this.client !== client) return;
      this.client = null;
      this.connected = false;
      this.starting = null;
      // anything cached may have missed a change while we were away
      this.emit('reconnect');
      const delay = Math.min(30_000, 500 * 2 ** this.retry++);
      setTimeout(() => this.start().catch(() => {}), delay).unref?.();
    };
    client.on('error', err => {
      console.error('[bus] listener error:', err.message);
      reconnect();
    });
    client.on('end', reconnect);
    client.on('notification', msg => {
      if (!msg.payload) return;
      try {
        this.emit(msg.channel, JSON.parse(msg.payload));
      } catch {
        /* not ours */
      }
    });
    try {
      await client.connect();
      for (const ch of CHANNELS) await client.query(`LISTEN ${ch}`);
      this.client = client;
      this.connected = true;
      this.retry = 0;
    } catch (err) {
      console.error('[bus] could not listen:', (err as Error).message);
      this.client = client;
      reconnect();
    }
  }

  /** Send to every instance (this one included). Payloads must stay under 8 KB. */
  async publish(channel: BusChannel, payload: unknown): Promise<void> {
    const text = JSON.stringify(payload);
    if (text.length > 7900) throw new Error(`bus payload too large (${text.length} bytes)`);
    try {
      await pool.query('select pg_notify($1, $2)', [channel, text]);
    } catch (err) {
      // the database is the source of truth: a lost notice only delays a page update
      console.error('[bus] publish failed:', (err as Error).message);
      this.emit(channel, payload);
    }
  }
}

const g = globalThis as unknown as { __hwBus?: Bus };
export const bus: Bus = g.__hwBus ?? (g.__hwBus = new Bus());
