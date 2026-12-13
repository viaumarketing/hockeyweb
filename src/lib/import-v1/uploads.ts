// V1's images (team and league logos, player photos, news images, sponsor logos) into V2's file
// store. V1 kept uploads as files in DATA_DIR/uploads, served at /uploads/<name>; V2 keeps images
// in the storage bucket under content-hashed keys (leagues/<id>/<folder>/<hash>.<ext>) served at
// /media/<key>.
//
// A V1 image address is one of:
//   /uploads/<name>                a file in V1's uploads folder (--uploads), or on the live V1 site (--v1-url)
//   /games/<id>/share.png?v=…      a game graphic V1 drew; copied from the live V1 site (--v1-url)
//   https://…                      an image on another website; copied with --fetch-remote
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { IMAGE_TYPES, putObject, sniffImage } from '@/lib/storage';
import { mediaUrl } from '@/lib/storage-url';
import type { ImportReport } from './report';

export type ImageFolder = 'logos' | 'players' | 'news' | 'sponsors';

export interface UploadOptions {
  /** V1's uploads folder (DATA_DIR/uploads), copied from the V1 server */
  dir?: string | null;
  /** the live V1 site (https://tjhl.ca), to copy files the folder doesn't have and V1's game graphics */
  v1Url?: string | null;
  /** copy images that V1 linked from other websites */
  fetchRemote?: boolean;
  /** read and check every file, store nothing */
  dryRun: boolean;
  leagueId: number;
  report: ImportReport;
}

const MAX_BYTES = 10 * 1024 * 1024;

export class Uploads {
  private opts: UploadOptions;
  private cache = new Map<string, Promise<string | null>>();
  private stored = new Set<string>();
  readonly stats = { files: 0, bytes: 0 };

  constructor(opts: UploadOptions) {
    this.opts = { ...opts, v1Url: opts.v1Url ? opts.v1Url.replace(/\/+$/, '') : null };
  }

  /** The storage key for a V1 image address, after copying the image; null when it can't be had. */
  image(url: string | null | undefined, folder: ImageFolder, what: string): Promise<string | null> {
    const u = String(url ?? '').trim();
    if (!u) return Promise.resolve(null);
    const k = `${folder}|${u}`;
    let p = this.cache.get(k);
    if (!p) {
      p = this.load(u, folder, what);
      this.cache.set(k, p);
    }
    return p;
  }

  /**
   * A story's text with V1 image addresses (/uploads/…, in Markdown or HTML) pointing at the
   * copied images. Images that can't be had keep their old address (and are reported).
   */
  async rewriteBody(body: string | null | undefined, what: string): Promise<string | null> {
    if (body == null) return null;
    const re = /(?:https?:\/\/[^\s"'()<>]+)?\/uploads\/[^\s"'()<>?#]+(?:\?[^\s"'()<>]*)?/g;
    const found = [...new Set(body.match(re) || [])];
    if (!found.length) return body;
    let out = body;
    for (const u of found) {
      const key = await this.image(u, 'news', what);
      if (key) out = out.split(u).join(mediaUrl(key)!);
    }
    return out;
  }

  private async load(u: string, folder: ImageFolder, what: string): Promise<string | null> {
    const { report } = this.opts;
    let buf: Buffer | null = null;
    try {
      buf = await this.read(u, what);
    } catch (err) {
      report.warn('image-error', 'Images that could not be read were left out', `${what}: ${u} (${(err as Error).message})`);
      return null;
    }
    if (!buf) return null;
    if (buf.length > MAX_BYTES) {
      report.warn('image-too-big', 'Images over 10 MB were left out', `${what}: ${u}`);
      return null;
    }
    const type = sniffImage(buf);
    if (!type) {
      report.warn('image-not-image', 'Files that are not images V2 accepts (PNG, JPEG, GIF, WebP, SVG, AVIF) were left out', `${what}: ${u}`);
      return null;
    }
    const hash = createHash('sha256').update(buf).digest('hex').slice(0, 20);
    const key = `leagues/${this.opts.leagueId}/${folder}/${hash}.${IMAGE_TYPES[type]}`;
    if (!this.stored.has(key)) {
      this.stored.add(key);
      this.stats.files++;
      this.stats.bytes += buf.length;
      if (!this.opts.dryRun) await putObject(key, buf, type);
    }
    return key;
  }

  /** The bytes behind a V1 image address, or null (reported) when they can't be had. */
  private async read(u: string, what: string): Promise<Buffer | null> {
    const { report, dir, v1Url, fetchRemote } = this.opts;
    if (u.startsWith('data:')) {
      const m = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(u);
      if (!m) {
        report.warn('image-data', 'Inline (data:) images that are not base64 images were left out', what);
        return null;
      }
      return Buffer.from(m[1], 'base64');
    }
    let pathname: string;
    let absolute: URL | null = null;
    if (/^https?:\/\//i.test(u)) {
      try {
        absolute = new URL(u);
      } catch {
        report.warn('image-bad-url', 'Image addresses that are not valid were left out', `${what}: ${u}`);
        return null;
      }
      pathname = absolute.pathname;
    } else {
      pathname = (u.startsWith('/') ? u : `/${u}`).split(/[?#]/)[0];
    }

    // a V1 upload: the uploads folder first
    const up = /^\/uploads\/(.+)$/.exec(pathname);
    if (up && dir) {
      let name: string;
      try {
        name = decodeURIComponent(up[1]);
      } catch {
        name = up[1];
      }
      const file = path.resolve(dir, name);
      if (file.startsWith(path.resolve(dir) + path.sep)) {
        const buf = await fs.readFile(file).catch(() => null);
        if (buf) return buf;
      }
    }

    const sameSite = !absolute || (v1Url != null && absolute.host === new URL(v1Url).host);
    if (sameSite) {
      if (v1Url) return this.fetch(new URL(`${pathname}${absolute ? absolute.search : (u.includes('?') ? u.slice(u.indexOf('?')) : '')}`, v1Url).toString());
      if (up) {
        report.warn('image-missing', dir
          ? 'Uploaded images missing from the uploads folder were left out'
          : 'Uploaded images were left out: no uploads folder was given (--uploads, or --v1-url to copy them from the live V1 site)', `${what}: ${u}`);
      } else {
        report.warn('image-v1-page', 'Images V1 drew itself (game graphics) were left out: pass --v1-url to copy them from the live V1 site', `${what}: ${u}`);
      }
      return null;
    }
    if (up && v1Url) return this.fetch(new URL(pathname, v1Url).toString());
    if (fetchRemote) return this.fetch(absolute!.toString());
    report.warn('image-remote', 'Images linked from other websites were left out (pass --fetch-remote to copy them)', `${what}: ${u}`);
    return null;
  }

  private async fetch(url: string): Promise<Buffer | null> {
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20_000), headers: { 'user-agent': 'HockeyWeb-V1-import' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_BYTES) throw new Error('over 10 MB');
    return Buffer.from(await res.arrayBuffer());
  }
}
