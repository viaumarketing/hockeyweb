// A story's picture: its own photo, else for a game recap the game's score picture.
import { describe, expect, it } from 'vitest';
import { isScorePicture, scorePicture, storyImage } from '@/lib/site/story-image';

describe('story pictures', () => {
  it('draws a game’s score picture, cached by the game’s version', () => {
    expect(scorePicture(12)).toBe('/api/og/game/12');
    expect(scorePicture(12, { version: 3 })).toBe('/api/og/game/12?v=3');
    expect(scorePicture(12, { version: 3, square: true })).toBe('/api/og/game/12?format=square&v=3');
  });

  it('gives a recap without a photo the score picture, and keeps a story’s own photo', () => {
    expect(storyImage({ imageKey: null, kind: 'recap', gameId: 7, gameVersion: 4 })).toBe('/api/og/game/7?v=4');
    expect(isScorePicture({ imageKey: null, kind: 'recap', gameId: 7 })).toBe(true);
    expect(storyImage({ imageKey: 'news/abc.jpg', kind: 'recap', gameId: 7 })).toBe('/media/news/abc.jpg');
    expect(isScorePicture({ imageKey: 'news/abc.jpg', kind: 'recap', gameId: 7 })).toBe(false);
    // any other story without a photo has none
    expect(storyImage({ imageKey: null, kind: 'story', gameId: 7 })).toBeNull();
    expect(storyImage({ imageKey: null, kind: 'recap', gameId: null })).toBeNull();
  });
});
