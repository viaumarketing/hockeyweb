// Live updates for open pages, as Server-Sent Events. A page asks for the topics it shows
// (?topics=league:3,game:41) and receives each change as an event. Messages arrive from any app
// instance through PostgreSQL LISTEN/NOTIFY (src/lib/live/bus.ts).
import { env } from '@/lib/env';
import { bus } from '@/lib/live/bus';
import { liveClients as clients } from '@/lib/live/clients';
import { TOPIC_RE, type LiveMessage } from '@/lib/live/publish';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const topics = new Set(
    (url.searchParams.get('topics') || '').split(',').map(t => t.trim()).filter(t => TOPIC_RE.test(t)).slice(0, 24),
  );
  if (!topics.size) return Response.json({ error: 'Ask for at least one topic, e.g. ?topics=league:1' }, { status: 400 });
  if (clients.n >= env.liveMaxClients) {
    // the page falls back to refreshing on a timer
    return new Response('Too many live connections', { status: 503, headers: { 'Retry-After': '30' } });
  }
  void bus.start().catch(() => {});

  const enc = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      clients.n++;
      let closed = false;
      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(enc.encode(chunk));
        } catch {
          cleanup();
        }
      };
      const onMessage = (msg: LiveMessage) => {
        if (!msg?.topics?.some(t => topics.has(t))) return;
        send(`event: ${msg.event}\ndata: ${JSON.stringify(msg.data)}\n\n`);
      };
      // after a lost database connection, pages reload what they show
      const onReconnect = () => send('event: resync\ndata: {}\n\n');
      bus.on('hw_live', onMessage);
      bus.on('reconnect', onReconnect);
      const heartbeat = setInterval(() => send(': ping\n\n'), 25_000);
      cleanup = () => {
        if (closed) return;
        closed = true;
        clients.n--;
        clearInterval(heartbeat);
        bus.off('hw_live', onMessage);
        bus.off('reconnect', onReconnect);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      req.signal.addEventListener('abort', cleanup);
      send(`retry: 3000\nevent: hello\ndata: ${JSON.stringify({ topics: [...topics], at: Date.now() })}\n\n`);
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      // no-transform keeps compression from buffering the stream
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
