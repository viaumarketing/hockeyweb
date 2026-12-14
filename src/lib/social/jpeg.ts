// Pictures drawn with next/og come out as PNG; Instagram takes only JPEG. sharp (Next's own image
// library) turns them into JPEGs, and draws uploaded photos and logos small enough to embed.
import 'server-only';

type Sharp = typeof import('sharp');
let lib: Promise<Sharp> | null = null;
const sharp = () => (lib ??= import('sharp').then(m => ((m as { default?: Sharp }).default ?? (m as unknown as Sharp))));

/** The same picture as a JPEG (transparent parts filled with `background`). */
export async function asJpeg(res: Response, background = '#0b1220'): Promise<Response> {
  if (!res.ok) return res;
  const png = Buffer.from(await res.arrayBuffer());
  const jpg = await (await sharp())(png).flatten({ background }).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
  const headers = new Headers(res.headers);
  headers.set('content-type', 'image/jpeg');
  headers.delete('content-length');
  return new Response(new Uint8Array(jpg), { status: res.status, headers });
}

/** The picture as a download, under this file name. */
export function asDownload(res: Response, filename: string): Response {
  const headers = new Headers(res.headers);
  headers.set('content-disposition', `attachment; filename="${filename.replace(/[^\w.-]+/g, '-')}"`);
  return new Response(res.body, { status: res.status, headers });
}

/** An uploaded image as a small PNG data URL (any kind sharp reads: JPEG, PNG, WebP, AVIF, GIF, SVG), or null. */
export async function imageData(buf: Buffer | null, size: number, fit: 'cover' | 'contain' = 'cover'): Promise<string | null> {
  if (!buf || buf.length > 12_000_000) return null;
  try {
    const out = await (await sharp())(buf, { animated: false, limitInputPixels: 50_000_000 })
      .rotate()
      .resize(size, size, { fit, background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png()
      .toBuffer();
    return `data:image/png;base64,${out.toString('base64')}`;
  } catch {
    return null;
  }
}
