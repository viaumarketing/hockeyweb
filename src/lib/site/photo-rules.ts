// Photo albums: the rules that need no database or image library, shared by the office's uploader
// (in the browser), the server actions and the tests. Storing and reading photos is
// src/lib/site/photos.ts.
import { slugify } from '@/lib/text';

export const ALBUM_STATUSES = ['draft', 'published'] as const;
export type AlbumStatus = (typeof ALBUM_STATUSES)[number];
export const isAlbumStatus = (v: unknown): v is AlbumStatus => v === 'draft' || v === 'published';

/** The biggest photo the office can upload. */
export const PHOTO_MAX_BYTES = 20 * 1024 * 1024;
export const PHOTO_MAX_MB = PHOTO_MAX_BYTES / 1024 / 1024;
/** The kinds of photo the office can upload (what the browser's picker offers, too). */
export const PHOTO_TYPES: Record<string, string> = { 'image/jpeg': 'JPEG', 'image/png': 'PNG', 'image/webp': 'WebP' };
export const PHOTO_ACCEPT = Object.keys(PHOTO_TYPES).join(',');
const EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp']);
/** The picture the site keeps: at most this many pixels on its long side. */
export const PHOTO_LONG_SIDE = 2400;
/** The copy grids show: this many pixels wide. */
export const PHOTO_THUMB_WIDTH = 640;
/** Photos with more pixels than this are refused (a 20 MB file can hold a picture far too big to open). */
export const PHOTO_MAX_PIXELS = 120_000_000;
/**
 * A request to the site can carry about 10 MB, so the uploader sends a photo as it is up to this
 * size; a bigger one is first made 2400 pixels on its long side in the browser (the size the site
 * keeps anyway), then the server turns, cleans and sizes it like any other.
 */
export const PHOTO_DIRECT_BYTES = 9 * 1024 * 1024;
/** Photos in one album. */
export const ALBUM_MAX_PHOTOS = 500;
/** A staff member's head shot: the biggest file, and its long side once cleaned. */
export const HEADSHOT_MAX_BYTES = 8 * 1024 * 1024;
export const HEADSHOT_LONG_SIDE = 800;

/** What's wrong with a file picked for an album, or null. */
export function photoFileProblem(f: { name?: string | null; type?: string | null; size: number }): string | null {
  if (!f.size) return 'The file is empty.';
  const type = String(f.type || '').toLowerCase();
  const ext = String(f.name || '').toLowerCase().split('.').pop() || '';
  const known = type ? type in PHOTO_TYPES : EXTENSIONS.has(ext);
  if (!known) return 'Upload JPEG, PNG or WebP photos.';
  if (f.size > PHOTO_MAX_BYTES) return `Too big: a photo can be up to ${PHOTO_MAX_MB} MB.`;
  return null;
}

/** A picture's size once it fits in a max × max square (never made bigger). */
export function fitInside(width: number, height: number, max: number): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: 0, height: 0 };
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** An album's title for a game: "Brant Bears at Avon Stallions". */
export const albumTitleFor = (away: { city: string; name: string }, home: { city: string; name: string }): string =>
  `${`${away.city} ${away.name}`.trim()} at ${`${home.city} ${home.name}`.trim()}`;

/** An album's address: its title and date ("bears-at-stallions-2026-12-12"). */
export function albumSlug(title: string, takenOn: string | null | undefined): string {
  return slugify(`${title}${takenOn ? ` ${takenOn}` : ''}`, 90);
}

/** "Photo: Jane Doe", for the viewer and the album. */
export const photoCredit = (photographer: string | null | undefined): string | null =>
  photographer && photographer.trim() ? `Photo: ${photographer.trim()}` : null;

/**
 * The album's order once some photos are given a new place (1 = first). Photos given the place they
 * already have don't move; the others are put in their places in turn, the rest keep their order.
 */
export function reorder(ids: number[], wanted: Map<number, number>): number[] {
  const at = new Map(ids.map((id, i) => [id, i]));
  const moved = ids
    .filter(id => wanted.has(id) && wanted.get(id) !== at.get(id)! + 1)
    .sort((a, b) => wanted.get(a)! - wanted.get(b)! || at.get(a)! - at.get(b)!);
  const out = ids.filter(id => !moved.includes(id));
  for (const id of moved) out.splice(Math.min(Math.max(wanted.get(id)! - 1, 0), out.length), 0, id);
  return out;
}

/** The cover: the photo chosen, else the first one. */
export function coverOf<T extends { id: number }>(photos: T[], coverPhotoId: number | null | undefined): T | null {
  return (coverPhotoId ? photos.find(p => p.id === coverPhotoId) : null) ?? photos[0] ?? null;
}
