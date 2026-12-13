// Files: logos, photos, news images, sponsor logos, exports and backups. On Railway they live in a
// Storage Bucket (S3-compatible; any S3 store works); without bucket credentials they are kept on
// local disk under DATA_DIR/media, which suits development.
//
// Buckets are private, so files reach browsers through /media/<key> (src/app/media/[...key]/route.ts),
// which streams them with long cache headers. Keys carry a hash of the content, so a key never changes
// what it points to: a new logo is a new key.
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from '@/lib/env';

let client: S3Client | null = null;
function s3(): S3Client | null {
  const cfg = env.s3;
  if (!cfg) return null;
  if (!client) {
    client = new S3Client({
      region: cfg.region,
      endpoint: cfg.endpoint,
      forcePathStyle: cfg.forcePathStyle,
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
    });
  }
  return client;
}

export const storageKind = () => (env.s3 ? 'bucket' : 'local');

const localRoot = () => path.resolve(env.dataDir, 'media');

function safeKey(key: string): string {
  const k = key.replace(/^\/+/, '');
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._\-/]{0,400}$/.test(k) || k.includes('..') || k.includes('//')) throw new Error('Bad storage key');
  return k;
}

export async function putObject(key: string, body: Buffer, contentType: string, cacheControl = 'public, max-age=31536000, immutable'): Promise<void> {
  const k = safeKey(key);
  const c = s3();
  if (c) {
    await c.send(new PutObjectCommand({ Bucket: env.s3!.bucket, Key: k, Body: body, ContentType: contentType, CacheControl: cacheControl }));
    return;
  }
  const file = path.join(localRoot(), k);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, body);
  await fs.writeFile(`${file}.type`, contentType);
}

export interface StoredObject {
  body: ReadableStream<Uint8Array>;
  contentType: string;
  contentLength?: number;
  etag?: string;
}

export async function getObject(key: string): Promise<StoredObject | null> {
  const k = safeKey(key);
  const c = s3();
  if (c) {
    try {
      const r = await c.send(new GetObjectCommand({ Bucket: env.s3!.bucket, Key: k }));
      if (!r.Body) return null;
      const body = (r.Body as { transformToWebStream?: () => ReadableStream<Uint8Array> }).transformToWebStream?.()
        ?? (Readable.toWeb(r.Body as Readable) as ReadableStream<Uint8Array>);
      return { body, contentType: r.ContentType || 'application/octet-stream', contentLength: r.ContentLength, etag: r.ETag };
    } catch (err) {
      const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (e.name === 'NoSuchKey' || e.$metadata?.httpStatusCode === 404) return null;
      throw err;
    }
  }
  const file = path.join(localRoot(), k);
  try {
    const buf = await fs.readFile(file);
    const type = await fs.readFile(`${file}.type`, 'utf8').catch(() => 'application/octet-stream');
    return { body: new Blob([buf]).stream(), contentType: type, contentLength: buf.length };
  } catch {
    return null;
  }
}

export async function getObjectBuffer(key: string): Promise<Buffer | null> {
  const o = await getObject(key);
  if (!o) return null;
  return Buffer.from(await new Response(o.body).arrayBuffer());
}

export async function deleteObject(key: string): Promise<void> {
  const k = safeKey(key);
  const c = s3();
  if (c) {
    await c.send(new DeleteObjectCommand({ Bucket: env.s3!.bucket, Key: k }));
    return;
  }
  const file = path.join(localRoot(), k);
  await fs.rm(file, { force: true });
  await fs.rm(`${file}.type`, { force: true });
}

/** A time-limited direct link to a private object (bucket only). */
export async function presignedUrl(key: string, expiresSec = 3600): Promise<string | null> {
  const c = s3();
  if (!c) return null;
  return getSignedUrl(c, new GetObjectCommand({ Bucket: env.s3!.bucket, Key: safeKey(key) }), { expiresIn: expiresSec });
}

/** Can the bucket be reached with these credentials? (Platform settings shows it.) */
export async function checkStorage(): Promise<{ ok: boolean; kind: 'bucket' | 'local'; message: string }> {
  const c = s3();
  if (!c) return { ok: true, kind: 'local', message: `No bucket set up: files are kept on this server's disk (${localRoot()}).` };
  try {
    await c.send(new HeadBucketCommand({ Bucket: env.s3!.bucket }));
    return { ok: true, kind: 'bucket', message: `Connected to bucket ${env.s3!.bucket}.` };
  } catch (err) {
    return { ok: false, kind: 'bucket', message: `The bucket can't be reached: ${(err as Error).message}` };
  }
}

/** The address a stored file is served at. */
export { mediaUrl } from '@/lib/storage-url';

// ---------------------------------------------------------------------------------------------
// Uploaded images: checked by their content (not their name), stored under a content hash.
// ---------------------------------------------------------------------------------------------

export const IMAGE_TYPES: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/avif': 'avif',
};

/** What an uploaded file really is, from its first bytes. */
export function sniffImage(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a') return 'image/gif';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.toString('ascii', 4, 12) === 'ftypavif') return 'image/avif';
  const head = buf.subarray(0, 1024).toString('utf8').trimStart().toLowerCase();
  if ((head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) && !/<script|onload=|onerror=|javascript:/i.test(buf.toString('utf8'))) return 'image/svg+xml';
  return null;
}

export class UploadError extends Error {}

export interface SavedFile {
  key: string;
  contentType: string;
  size: number;
}

/**
 * Store an uploaded image under <folder>/<hash>.<ext>, e.g. leagues/12/logos/3f9a1c2b4d5e.png.
 * Refuses anything that isn't an image, and anything over maxBytes.
 */
export async function saveImage(file: File | Blob | null | undefined, folder: string, maxBytes = 8 * 1024 * 1024): Promise<SavedFile | null> {
  if (!file || file.size === 0) return null;
  if (file.size > maxBytes) throw new UploadError(`That image is too big (the limit is ${Math.round(maxBytes / 1024 / 1024)} MB).`);
  const buf = Buffer.from(await file.arrayBuffer());
  const type = sniffImage(buf);
  if (!type) throw new UploadError('That file is not an image we can use. Upload a PNG, JPEG, GIF, WebP or SVG file.');
  const hash = createHash('sha256').update(buf).digest('hex').slice(0, 20);
  const key = `${folder.replace(/^\/+|\/+$/g, '')}/${hash}.${IMAGE_TYPES[type]}`;
  await putObject(key, buf, type);
  return { key, contentType: type, size: buf.length };
}

/** Store any file (exports, backups) at an exact key. */
export async function saveFile(key: string, body: Buffer, contentType: string): Promise<SavedFile> {
  await putObject(key, body, contentType, 'private, max-age=0');
  return { key, contentType, size: body.length };
}
