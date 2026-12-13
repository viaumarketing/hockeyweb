// Serves stored files (logos, photos, news images) from the bucket. Keys carry a hash of their
// content, so responses can be cached for a year. Private files (backups, exports) are never
// served here.
import { env } from '@/lib/env';
import { getObject, presignedUrl } from '@/lib/storage';

const PRIVATE = /^(backups|exports|private)\//;

export async function GET(_req: Request, ctx: { params: Promise<{ key: string[] }> }) {
  const { key: parts } = await ctx.params;
  const key = parts.map(decodeURIComponent).join('/');
  if (PRIVATE.test(key) || key.includes('..')) return new Response('Not found', { status: 404 });

  if (env.mediaDelivery === 'redirect' && env.s3) {
    const url = await presignedUrl(key, 3600).catch(() => null);
    if (url) return new Response(null, { status: 302, headers: { Location: url, 'Cache-Control': 'public, max-age=3000' } });
  }

  let obj;
  try {
    obj = await getObject(key);
  } catch {
    return new Response('Storage unavailable', { status: 503, headers: { 'Retry-After': '30' } });
  }
  if (!obj) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'public, max-age=60' } });
  const headers = new Headers({
    'Content-Type': obj.contentType,
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    // an uploaded SVG can't run scripts, even when opened on its own
    'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
  });
  if (obj.contentLength != null) headers.set('Content-Length', String(obj.contentLength));
  if (obj.etag) headers.set('ETag', obj.etag);
  return new Response(obj.body, { status: 200, headers });
}
