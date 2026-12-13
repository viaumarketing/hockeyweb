// Files made from league data: the schedule as CSV and the news as RSS. Pure functions.
import { csvLine } from './stat-columns';

export interface CsvGame {
  id: number;
  date: string;
  time: string | null;
  status: string;
  gameType: string;
  gameNumber: string | null;
  finalType: string | null;
  homeScore: number;
  awayScore: number;
  home: { city: string | null; name: string };
  away: { city: string | null; name: string };
  venueName: string | null;
}

const TYPE: Record<string, string> = { regular: 'Regular season', playoff: 'Playoffs', exhibition: 'Exhibition' };
const teamName = (t: { city: string | null; name: string }) => [t.city, t.name].filter(Boolean).join(' ');

/** What became of a game, in a word or two. */
export function resultText(g: Pick<CsvGame, 'status' | 'finalType'>): string {
  switch (g.status) {
    case 'final': return g.finalType === 'OT' || g.finalType === 'SO' ? `Final/${g.finalType}` : 'Final';
    case 'live': return 'In progress';
    case 'postponed': return 'Postponed';
    case 'cancelled': return 'Cancelled';
    default: return '';
  }
}

/** The schedule for a spreadsheet: one game a line, scores once played. */
export function scheduleCsv(games: CsvGame[], gameUrl: (id: number) => string): string {
  const head = ['Date', 'Time', 'Type', 'Game', 'Away', 'Away score', 'Home', 'Home score', 'Result', 'Venue', 'Link'];
  const lines = games.map(g => {
    const played = g.status === 'final' || g.status === 'live';
    return csvLine([
      g.date, g.time ? g.time.slice(0, 5) : 'TBA', TYPE[g.gameType] ?? g.gameType, g.gameNumber,
      teamName(g.away), played ? g.awayScore : null, teamName(g.home), played ? g.homeScore : null,
      resultText(g), g.venueName, gameUrl(g.id),
    ]);
  });
  return `${[csvLine(head), ...lines].join('\r\n')}\r\n`;
}

export function xmlEscape(s: unknown): string {
  return String(s ?? '')
    // control characters XML 1.0 does not allow
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]!));
}

export interface FeedItem {
  title: string;
  link: string;
  summary: string | null;
  publishedAt: Date | null;
  author: string | null;
  category: string | null;
  image: string | null;
}

/** An RSS 2.0 feed. */
export function rssFeed(o: { title: string; link: string; description: string; self: string; items: FeedItem[]; now?: Date }): string {
  const updated = o.items.find(i => i.publishedAt)?.publishedAt ?? o.now ?? new Date();
  const items = o.items.map(i => [
    '    <item>',
    `      <title>${xmlEscape(i.title)}</title>`,
    `      <link>${xmlEscape(i.link)}</link>`,
    `      <guid isPermaLink="true">${xmlEscape(i.link)}</guid>`,
    i.summary ? `      <description>${xmlEscape(i.summary)}</description>` : '',
    i.publishedAt ? `      <pubDate>${i.publishedAt.toUTCString()}</pubDate>` : '',
    i.author ? `      <dc:creator>${xmlEscape(i.author)}</dc:creator>` : '',
    i.category ? `      <category>${xmlEscape(i.category)}</category>` : '',
    i.image ? `      <enclosure url="${xmlEscape(i.image)}" type="image/jpeg" length="0" />` : '',
    '    </item>',
  ].filter(Boolean).join('\n'));
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">',
    '  <channel>',
    `    <title>${xmlEscape(o.title)}</title>`,
    `    <link>${xmlEscape(o.link)}</link>`,
    `    <description>${xmlEscape(o.description)}</description>`,
    `    <atom:link href="${xmlEscape(o.self)}" rel="self" type="application/rss+xml" />`,
    `    <lastBuildDate>${updated.toUTCString()}</lastBuildDate>`,
    ...items,
    '  </channel>',
    '</rss>',
    '',
  ].join('\n');
}
