// Photo albums and team-site addresses, the rules: which files the office can upload, sizes, album
// titles and addresses, the order after photos are given new places, the cover, and a team site's
// canonical address (the same page on its primary address, without tracking parameters).
import { describe, expect, it } from 'vitest';
import { canonicalUrl, sitePath } from '@/lib/site/canonical';
import {
  albumSlug, albumTitleFor, coverOf, fitInside, isAlbumStatus, PHOTO_ACCEPT, PHOTO_MAX_BYTES, photoCredit, photoFileProblem, reorder,
} from '@/lib/site/photo-rules';

describe('files for an album', () => {
  it('takes JPEG, PNG and WebP photos up to 20 MB', () => {
    expect(photoFileProblem({ name: 'IMG_0001.JPG', type: 'image/jpeg', size: 4_000_000 })).toBeNull();
    expect(photoFileProblem({ name: 'team.png', type: 'image/png', size: 1 })).toBeNull();
    expect(photoFileProblem({ name: 'goal.webp', type: 'image/webp', size: PHOTO_MAX_BYTES })).toBeNull();
    // no type from the browser: the name tells
    expect(photoFileProblem({ name: 'faceoff.jpeg', type: '', size: 10 })).toBeNull();
    expect(PHOTO_ACCEPT).toBe('image/jpeg,image/png,image/webp');
  });

  it('says what is wrong with other files', () => {
    expect(photoFileProblem({ name: 'empty.jpg', type: 'image/jpeg', size: 0 })).toBe('The file is empty.');
    expect(photoFileProblem({ name: 'IMG_0002.HEIC', type: 'image/heic', size: 10 })).toBe('Upload JPEG, PNG or WebP photos.');
    expect(photoFileProblem({ name: 'clip.gif', type: '', size: 10 })).toBe('Upload JPEG, PNG or WebP photos.');
    expect(photoFileProblem({ name: 'huge.jpg', type: 'image/jpeg', size: PHOTO_MAX_BYTES + 1 })).toBe('Too big: a photo can be up to 20 MB.');
  });

  it('sizes a picture to fit, never bigger', () => {
    expect(fitInside(6000, 4000, 2400)).toEqual({ width: 2400, height: 1600 });
    expect(fitInside(3000, 4000, 2400)).toEqual({ width: 1800, height: 2400 });
    expect(fitInside(1200, 800, 2400)).toEqual({ width: 1200, height: 800 });
    expect(fitInside(0, 800, 2400)).toEqual({ width: 0, height: 0 });
  });
});

describe('albums', () => {
  it('names a game’s album after its teams, and makes its address from the title and date', () => {
    const title = albumTitleFor({ city: 'Brant', name: 'Bears' }, { city: 'Avon', name: 'Stallions' });
    expect(title).toBe('Brant Bears at Avon Stallions');
    expect(albumTitleFor({ city: '', name: 'Bears' }, { city: 'Avon', name: 'Stallions' })).toBe('Bears at Avon Stallions');
    expect(albumSlug(title, '2026-12-12')).toBe('brant-bears-at-avon-stallions-2026-12-12');
    expect(albumSlug('Awards night!', null)).toBe('awards-night');
    expect(albumSlug('x'.repeat(200), '2026-12-12').length).toBeLessThanOrEqual(90);
  });

  it('credits the photographer', () => {
    expect(photoCredit('  League media team ')).toBe('Photo: League media team');
    expect(photoCredit('')).toBeNull();
    expect(photoCredit(null)).toBeNull();
  });

  it('knows an album’s statuses', () => {
    expect(isAlbumStatus('published')).toBe(true);
    expect(isAlbumStatus('hidden')).toBe(false);
  });

  it('puts photos given a new place there, the rest keep their order', () => {
    const ids = [1, 2, 3, 4, 5];
    expect(reorder(ids, new Map([[5, 1]]))).toEqual([5, 1, 2, 3, 4]);
    expect(reorder(ids, new Map([[1, 3]]))).toEqual([2, 3, 1, 4, 5]);
    // places they already have: nothing moves
    expect(reorder(ids, new Map([[1, 1], [2, 2], [5, 5]]))).toEqual(ids);
    // too far either way: the end or the start
    expect(reorder(ids, new Map([[1, 99]]))).toEqual([2, 3, 4, 5, 1]);
    expect(reorder(ids, new Map([[3, 0]]))).toEqual([3, 1, 2, 4, 5]);
    // two moves at once, in the order of their new places
    expect(reorder(ids, new Map([[5, 1], [4, 2]]))).toEqual([5, 4, 1, 2, 3]);
    expect(reorder([], new Map([[1, 1]]))).toEqual([]);
  });

  it('uses the chosen cover, else the first photo', () => {
    const photos = [{ id: 7 }, { id: 8 }, { id: 9 }];
    expect(coverOf(photos, 9)).toEqual({ id: 9 });
    expect(coverOf(photos, null)).toEqual({ id: 7 });
    expect(coverOf(photos, 42)).toEqual({ id: 7 }); // a cover that was deleted
    expect(coverOf([], 9)).toBeNull();
  });
});

describe('a team site’s canonical address', () => {
  it('takes the page’s path on its site, without tracking and one-off parameters', () => {
    expect(sitePath('/tjhl/sites/stallions/roster?season=3&utm_source=news&fbclid=x', '/tjhl/sites/stallions')).toBe('/roster?season=3');
    expect(sitePath('/tjhl/sites/stallions', '/tjhl/sites/stallions')).toBe('/');
    expect(sitePath('/tjhl/sites/stallions/', '/tjhl/sites/stallions')).toBe('/');
    expect(sitePath('/roster/', '')).toBe('/roster');
    expect(sitePath('//news//12?_rsc=1a2b&ok=Saved&err=x', '')).toBe('/news/12');
    expect(sitePath('/schedule?team=hawks&gclid=1&lang=fr#top', '')).toBe('/schedule?team=hawks');
    expect(sitePath(null, '')).toBe('/');
    // another team whose address starts the same way is not this site
    expect(sitePath('/tjhl/sites/stallionsx/roster', '/tjhl/sites/stallions')).toBe('/tjhl/sites/stallionsx/roster');
  });

  it('puts the path on the primary address', () => {
    expect(canonicalUrl('https://stallions.example.com', '/roster')).toBe('https://stallions.example.com/roster');
    expect(canonicalUrl('https://stallions.example.com/', '/')).toBe('https://stallions.example.com/');
    expect(canonicalUrl('https://stallions.example.com', '/?page=2')).toBe('https://stallions.example.com/?page=2');
    // a site at a path of the platform
    expect(canonicalUrl('https://sportnex.example.com/tjhl/sites/stallions', '/')).toBe('https://sportnex.example.com/tjhl/sites/stallions');
    expect(canonicalUrl('https://sportnex.example.com/tjhl/sites/stallions', '/roster?season=3')).toBe('https://sportnex.example.com/tjhl/sites/stallions/roster?season=3');
    expect(canonicalUrl('https://sportnex.example.com/tjhl/sites/stallions', '/?page=2')).toBe('https://sportnex.example.com/tjhl/sites/stallions?page=2');
  });
});
