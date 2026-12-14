// The public website of a demo league: three pages in its menu (tickets, contact, code of conduct),
// two menu links, short bios for team staff, and a published photo album for a recent game with six
// simple pictures drawn in the two teams' colours (no real photos, nothing about real people). Runs
// after the league's teams and games are in, outside the seed's transaction, and again at any time:
// each part is added only while the league has none of it, so a second run changes nothing.
import { and, asc, desc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import sharp from 'sharp';
import { db } from '@/db';
import { gameEvents, games, photoAlbums, photos, photoTags, rosterEntries, siteLinks, sitePages, staff, teams } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { todayIn } from '@/lib/dates';
import { getCurrentSeason, getLeagueById } from '@/lib/leagues';
import { albumSlug, albumTitleFor } from '@/lib/site/photo-rules';
import { freeAlbumSlug, storePhoto } from '@/lib/site/photos';
import { contrastText, safeColor, shade, teamName } from '@/lib/text';

/** pg advisory lock (two-key form): one league's site written once, whoever runs it */
const SITE_LOCK = 730_194_731;

const PAGES = [
  {
    slug: 'tickets', title: 'Tickets', titleFr: 'Billets',
    body: `## Game-day tickets

Tickets are sold at each team’s rink on game day. The box office opens one hour before the puck drops.

- **Adults:** $12
- **Students and seniors:** $8
- **Children under 12:** free

## Season passes

A season pass gets you into every home game of one team. Ask at the box office, or email tickets@example.com.

*This is a demo league: no tickets are for sale.*`,
    bodyFr: `## Billets les jours de match

Les billets sont en vente à l’aréna de chaque équipe le jour du match. La billetterie ouvre une heure avant la mise au jeu.

- **Adultes :** 12 $
- **Étudiants et aînés :** 8 $
- **Enfants de moins de 12 ans :** gratuit

## Abonnements de saison

Un abonnement donne accès à tous les matchs locaux d’une équipe. Informez-vous à la billetterie ou écrivez à tickets@example.com.

*Ceci est une ligue de démonstration : aucun billet n’est en vente.*`,
  },
  {
    slug: 'contact-us', title: 'Contact us', titleFr: 'Nous joindre',
    body: `## The league office

Email office@example.com and we answer within two working days.

- **Schedules and results:** scores@example.com
- **Officials:** officials@example.com
- **Media:** media@example.com

## Teams

Each team’s page lists its staff and its rink. Questions about a team’s tickets or tryouts go to the team.`,
    bodyFr: `## Le bureau de la ligue

Écrivez à office@example.com : nous répondons en deux jours ouvrables.

- **Calendrier et résultats :** scores@example.com
- **Officiels :** officials@example.com
- **Médias :** media@example.com

## Les équipes

La page de chaque équipe présente son personnel et son aréna. Pour les billets ou les camps d’une équipe, adressez-vous à l’équipe.`,
  },
  {
    slug: 'code-of-conduct', title: 'Code of conduct', titleFr: 'Code de conduite',
    body: `Everyone at our games (players, coaches, officials, parents and fans) agrees to:

1. Respect the officials and their calls.
2. Cheer for your team, never against a player.
3. Keep words and signs free of insults, slurs and threats.
4. Leave the rink as clean as you found it.

Anyone who breaks the code can be asked to leave the rink. Serious or repeated incidents go to the league’s discipline committee.

To report a problem, talk to a team’s staff or email conduct@example.com.`,
    bodyFr: `Toutes les personnes présentes à nos matchs (joueurs, entraîneurs, officiels, parents et partisans) s’engagent à :

1. Respecter les officiels et leurs décisions.
2. Encourager leur équipe, jamais contre un joueur.
3. Garder leurs paroles et leurs affiches exemptes d’insultes et de menaces.
4. Laisser l’aréna aussi propre qu’à leur arrivée.

Quiconque enfreint le code peut être prié de quitter l’aréna. Les incidents graves ou répétés sont confiés au comité de discipline de la ligue.

Pour signaler un problème, parlez au personnel d’une équipe ou écrivez à conduct@example.com.`,
  },
];

const LINKS = [
  { label: 'Gear shop', labelFr: 'Boutique', url: 'https://shop.example.com/' },
  { label: 'Volunteer', labelFr: 'Bénévolat', url: 'https://volunteer.example.com/' },
];

// made-up names: the demo's staff are nobody real
const HEADS = ['Pat Gauthier', 'Casey Moreau', 'Jordan Reyes', 'Taylor Brandt'];
const ASSISTANTS = ['Drew Halvorsen', 'Robin Ouellet', 'Jesse Novak', 'Quinn Delaney'];
const BIOS = [
  'Has coached in the league for six seasons, after playing junior hockey nearby. Practices focus on skating and quick passes.',
  'Joined the team three seasons ago from the regional development program, and runs the summer skills camp.',
  'Played four seasons of university hockey and now coaches the defence and the penalty kill.',
  'Took over behind the bench last season and gives every player regular ice time.',
];

export interface DemoSiteResult { pages: number; links: number; bios: number; photos: number }

/** Returns what was added (all zeros on a second run). */
export async function seedDemoSite(leagueId: number, now: Date | number = Date.now()): Promise<DemoSiteResult> {
  const league = await getLeagueById(leagueId);
  const done: DemoSiteResult = { pages: 0, links: 0, bios: 0, photos: 0 };
  if (!league) return done;
  const season = await getCurrentSeason(leagueId);
  const today = todayIn(league.timezone, now);
  await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(${SITE_LOCK}, ${leagueId})`);

    // ---- pages and menu links, on the league's own site ----
    const [anyPage] = await tx.select({ id: sitePages.id }).from(sitePages).where(and(eq(sitePages.leagueId, leagueId), isNull(sitePages.teamId))).limit(1);
    if (!anyPage) {
      const rows = await tx.insert(sitePages).values(PAGES.map((p, i) => ({
        leagueId, slug: p.slug, title: p.title, body: p.body, titleFr: p.titleFr, bodyFr: p.bodyFr, menu: true, sortOrder: i, status: 'published',
      }))).onConflictDoNothing().returning({ id: sitePages.id });
      done.pages = rows.length;
    }
    const [anyLink] = await tx.select({ id: siteLinks.id }).from(siteLinks).where(and(eq(siteLinks.leagueId, leagueId), isNull(siteLinks.teamId))).limit(1);
    if (!anyLink) {
      await tx.insert(siteLinks).values(LINKS.map((l, i) => ({ leagueId, ...l, sortOrder: PAGES.length + i })));
      done.links = LINKS.length;
    }

    // ---- team staff with short bios: a head coach and an assistant for the first teams ----
    const teamList = await tx.select({ id: teams.id }).from(teams).where(and(eq(teams.leagueId, leagueId), eq(teams.active, true))).orderBy(asc(teams.sortOrder), asc(teams.name));
    const staffRows = await tx.select({ id: staff.id, teamId: staff.teamId, bio: staff.bio }).from(staff).where(eq(staff.leagueId, leagueId)).orderBy(asc(staff.sortOrder), asc(staff.id));
    if (!staffRows.length) {
      const picked = teamList.slice(0, HEADS.length);
      if (picked.length) {
        await tx.insert(staff).values(picked.flatMap((t, i) => [
          { leagueId, teamId: t.id, name: HEADS[i], role: 'Head coach', bio: BIOS[i], sortOrder: 0 },
          { leagueId, teamId: t.id, name: ASSISTANTS[i], role: 'Assistant coach', sortOrder: 1 },
        ]));
        done.bios = picked.length;
      }
    } else if (!staffRows.some(s => s.bio)) {
      // staff someone else added: the first person on a few teams gets a bio
      const firsts = teamList.map(t => staffRows.find(s => s.teamId === t.id)).filter((s): s is (typeof staffRows)[number] => !!s).slice(0, BIOS.length);
      for (const [i, s] of firsts.entries()) await tx.update(staff).set({ bio: BIOS[i] }).where(eq(staff.id, s.id));
      done.bios = firsts.length;
    }

    // ---- a published album for the latest final game ----
    const [anyAlbum] = await tx.select({ id: photoAlbums.id }).from(photoAlbums).where(eq(photoAlbums.leagueId, leagueId)).limit(1);
    if (anyAlbum || !season) return;
    const [g] = await tx.select().from(games)
      .where(and(eq(games.leagueId, leagueId), eq(games.seasonId, season.id), eq(games.status, 'final'), lte(games.date, today)))
      .orderBy(desc(games.date), desc(games.id)).limit(1);
    if (!g) return;
    const both = await tx.select().from(teams).where(inArray(teams.id, [g.homeTeamId, g.awayTeamId]));
    const home = both.find(t => t.id === g.homeTeamId);
    const away = both.find(t => t.id === g.awayTeamId);
    if (!home || !away) return;

    // who to tag: the goals' scorers and helpers, in order; else a player from each team's roster
    const goals = await tx.select({ teamId: gameEvents.teamId, playerId: gameEvents.playerId, assist1Id: gameEvents.assist1Id }).from(gameEvents)
      .where(and(eq(gameEvents.gameId, g.id), eq(gameEvents.type, 'goal'))).orderBy(asc(gameEvents.period), asc(gameEvents.elapsed), asc(gameEvents.id));
    let tagged = [...new Set(goals.flatMap(e => [e.playerId, e.assist1Id]).filter((x): x is number => !!x))];
    if (!tagged.length) {
      const roster = await tx.select({ playerId: rosterEntries.playerId, teamId: rosterEntries.teamId }).from(rosterEntries)
        .where(and(eq(rosterEntries.seasonId, season.id), inArray(rosterEntries.teamId, [home.id, away.id]))).orderBy(asc(rosterEntries.id));
      tagged = [roster.find(r => r.teamId === away.id)?.playerId, roster.find(r => r.teamId === home.id)?.playerId].filter((x): x is number => !!x);
    }
    const firstGoal = goals[0];
    const scorers = firstGoal ? teamName(firstGoal.teamId === home.id ? home : away) : null;
    const captions = [
      `${teamName(away)} and ${teamName(home)} before the opening faceoff.`,
      'The opening faceoff at centre ice.',
      scorers ? `The first goal of the game, for the ${scorers}.` : 'A shot on goal.',
      'A save in the crease.',
      `Final score: ${teamName(away)} ${g.awayScore}, ${teamName(home)} ${g.homeScore}.`,
      'Sticks up after the game.',
    ];
    const tags: number[][] = [[], [], tagged.slice(0, 2), [], [], tagged.slice(2, 4)];
    if (!goals.length) tags[1] = tagged.slice(0, 2);

    const title = albumTitleFor(away, home);
    const slug = await freeAlbumSlug(tx, leagueId, albumSlug(title, g.date));
    const [album] = await tx.insert(photoAlbums).values({
      leagueId, gameId: g.id, slug, title, takenOn: g.date, photographer: 'League media team', status: 'published', publishedAt: new Date(now),
      description: 'Pictures drawn for the demo in the two teams’ colours. A league’s photographers upload their own in the office.',
    }).returning({ id: photoAlbums.id });
    const ids: number[] = [];
    for (const [i, caption] of captions.entries()) {
      const jpeg = await sharp(Buffer.from(scene(i, { home, away, homeScore: g.homeScore, awayScore: g.awayScore }))).jpeg({ quality: 88 }).toBuffer();
      const file = await storePhoto(leagueId, jpeg);
      const [p] = await tx.insert(photos).values({ leagueId, albumId: album.id, ...file, caption, sortOrder: i }).returning({ id: photos.id });
      ids.push(p.id);
      if (tags[i].length) await tx.insert(photoTags).values(tags[i].map(playerId => ({ photoId: p.id, playerId }))).onConflictDoNothing();
    }
    await tx.update(photoAlbums).set({ coverPhotoId: ids[0] }).where(eq(photoAlbums.id, album.id));
    done.photos = ids.length;
  });
  invalidateLeague(leagueId);
  return done;
}

// ---------------------------------------------------------------------------------------------
// The pictures: drawn as SVG and turned into JPEG by sharp. Letters are drawn as blocks (a 5 × 7
// font) so they show on a server without fonts installed.
// ---------------------------------------------------------------------------------------------

const FONT: Record<string, string> = {
  A: '.###.|#...#|#...#|#####|#...#|#...#|#...#', B: '####.|#...#|#...#|####.|#...#|#...#|####.',
  C: '.###.|#...#|#....|#....|#....|#...#|.###.', D: '####.|#...#|#...#|#...#|#...#|#...#|####.',
  E: '#####|#....|#....|####.|#....|#....|#####', F: '#####|#....|#....|####.|#....|#....|#....',
  G: '.###.|#...#|#....|#.###|#...#|#...#|.####', H: '#...#|#...#|#...#|#####|#...#|#...#|#...#',
  I: '.###.|..#..|..#..|..#..|..#..|..#..|.###.', J: '..###|...#.|...#.|...#.|...#.|#..#.|.##..',
  K: '#...#|#..#.|#.#..|##...|#.#..|#..#.|#...#', L: '#....|#....|#....|#....|#....|#....|#####',
  M: '#...#|##.##|#.#.#|#.#.#|#...#|#...#|#...#', N: '#...#|#...#|##..#|#.#.#|#..##|#...#|#...#',
  O: '.###.|#...#|#...#|#...#|#...#|#...#|.###.', P: '####.|#...#|#...#|####.|#....|#....|#....',
  Q: '.###.|#...#|#...#|#...#|#.#.#|#..#.|.##.#', R: '####.|#...#|#...#|####.|#.#..|#..#.|#...#',
  S: '.####|#....|#....|.###.|....#|....#|####.', T: '#####|..#..|..#..|..#..|..#..|..#..|..#..',
  U: '#...#|#...#|#...#|#...#|#...#|#...#|.###.', V: '#...#|#...#|#...#|#...#|#...#|.#.#.|..#..',
  W: '#...#|#...#|#...#|#.#.#|#.#.#|#.#.#|.#.#.', X: '#...#|#...#|.#.#.|..#..|.#.#.|#...#|#...#',
  Y: '#...#|#...#|.#.#.|..#..|..#..|..#..|..#..', Z: '#####|....#|...#.|..#..|.#...|#....|#####',
  0: '.###.|#...#|#..##|#.#.#|##..#|#...#|.###.', 1: '..#..|.##..|..#..|..#..|..#..|..#..|.###.',
  2: '.###.|#...#|....#|...#.|..#..|.#...|#####', 3: '#####|...#.|..#..|...#.|....#|#...#|.###.',
  4: '...#.|..##.|.#.#.|#..#.|#####|...#.|...#.', 5: '#####|#....|####.|....#|....#|#...#|.###.',
  6: '..##.|.#...|#....|####.|#...#|#...#|.###.', 7: '#####|....#|...#.|..#..|.#...|.#...|.#...',
  8: '.###.|#...#|#...#|.###.|#...#|#...#|.###.', 9: '.###.|#...#|#...#|.####|....#|...#.|.##..',
  '-': '.....|.....|.....|#####|.....|.....|.....',
};

/** Block letters, `s` pixels a block, starting at (x, y); characters the font lacks leave a gap. */
function blocks(text: string, x: number, y: number, s: number, fill: string): string {
  let out = '';
  [...text.toUpperCase()].forEach((ch, n) => {
    FONT[ch]?.split('|').forEach((row, r) => {
      for (let c = 0; c < 5; c++) if (row[c] === '#') out += `<rect x="${x + (n * 6 + c) * s}" y="${y + r * s}" width="${s}" height="${s}"/>`;
    });
  });
  return `<g fill="${fill}">${out}</g>`;
}
const blocksWidth = (text: string, s: number) => Math.max(0, [...text].length * 6 - 1) * s;
const centred = (text: string, cx: number, y: number, s: number, fill: string) => blocks(text, cx - blocksWidth(text, s) / 2, y, s, fill);

type Side = { abbr: string; primaryColor: string; secondaryColor: string };
const W = 1800;
const H = 1200;
const RED = '#c8102e';
const BLUE = '#1d4ed8';
const ICE = '#eef6fb';

/** One of the six pictures: the matchup, a faceoff, a goal, a save, the scoreboard, sticks up. */
export function scene(i: number, m: { home: Side; away: Side; homeScore: number; awayScore: number }): string {
  const hp = safeColor(m.home.primaryColor), hs = safeColor(m.home.secondaryColor, '#f2c14e');
  const ap = safeColor(m.away.primaryColor), as = safeColor(m.away.secondaryColor, '#f2c14e');
  const ha = m.home.abbr.slice(0, 4), aa = m.away.abbr.slice(0, 4);
  const score = `${m.awayScore}-${m.homeScore}`;
  const ice = `<rect x="150" y="110" width="1500" height="740" rx="70" fill="${ICE}" stroke="#ffffff" stroke-width="12"/>`;
  const puck = (x: number, y: number) => `<ellipse cx="${x}" cy="${y}" rx="44" ry="16" fill="#111827"/>`;
  let art = '';
  if (i === 0) {
    // as big as fits in the circle
    const big = Math.min(24, Math.floor(380 / Math.max(blocksWidth(aa, 1), blocksWidth(ha, 1), 1)));
    art = `<circle cx="560" cy="470" r="230" fill="${ap}" stroke="#ffffff" stroke-width="16"/>
      <circle cx="1240" cy="470" r="230" fill="${hp}" stroke="#ffffff" stroke-width="16"/>
      ${centred(aa, 560, 470 - 3.5 * big, big, contrastText(ap))}${centred(ha, 1240, 470 - 3.5 * big, big, contrastText(hp))}
      ${centred('AT', 900, 428, 12, '#ffffff')}`;
  } else if (i === 1) {
    art = `${ice}<rect x="438" y="110" width="24" height="740" fill="${BLUE}"/><rect x="1338" y="110" width="24" height="740" fill="${BLUE}"/>
      <rect x="888" y="110" width="24" height="740" fill="${RED}"/>
      <circle cx="900" cy="480" r="240" fill="none" stroke="${BLUE}" stroke-width="12"/><circle cx="900" cy="480" r="18" fill="${BLUE}"/>
      ${puck(900, 520)}`;
  } else if (i === 2) {
    let mesh = '';
    for (let x = 640; x < 1200; x += 40) mesh += `<line x1="${x}" y1="300" x2="${x}" y2="700" stroke="#cbd5e1" stroke-width="4"/>`;
    for (let y = 330; y < 700; y += 40) mesh += `<line x1="600" y1="${y}" x2="1200" y2="${y}" stroke="#cbd5e1" stroke-width="4"/>`;
    art = `${ice}<rect x="150" y="694" width="1500" height="12" fill="${RED}"/>${mesh}
      <path d="M 600 700 L 600 300 L 1200 300 L 1200 700" fill="none" stroke="${RED}" stroke-width="24" stroke-linejoin="round"/>
      ${puck(980, 640)}`;
  } else if (i === 3) {
    art = `${ice}<rect x="150" y="324" width="1500" height="12" fill="${RED}"/>
      <rect x="760" y="190" width="280" height="140" fill="none" stroke="${RED}" stroke-width="18"/>
      <path d="M 640 330 A 260 260 0 0 0 1160 330 Z" fill="#7cc4f2" fill-opacity="0.85" stroke="${RED}" stroke-width="10"/>
      ${puck(1240, 560)}<rect x="1180" y="430" width="200" height="34" rx="10" fill="${hs}" transform="rotate(-24 1280 447)"/>`;
  } else if (i === 4) {
    art = `<rect x="330" y="140" width="1140" height="680" rx="44" fill="#0f172a" stroke="#334155" stroke-width="12"/>
      ${centred(aa, 615, 200, 14, '#ffffff')}${centred(ha, 1185, 200, 14, '#ffffff')}
      ${centred(String(m.awayScore), 615, 330, 40, '#f2c14e')}${centred(String(m.homeScore), 1185, 330, 40, '#f2c14e')}
      <rect x="896" y="300" width="8" height="360" fill="#334155"/>${centred('FINAL', 900, 700, 12, '#94a3b8')}`;
  } else {
    let stripes = '';
    for (let n = 0; n < 12; n++) stripes += `<rect x="${n * 150}" y="0" width="150" height="940" fill="${n < 6 ? (n % 2 ? as : ap) : (n % 2 ? hs : hp)}" fill-opacity="0.55"/>`;
    const stick = (deg: number, c: string, blade: number) => `<g transform="rotate(${deg} 900 520)"><rect x="880" y="120" width="40" height="720" rx="12" fill="${c}"/><rect x="${blade}" y="780" width="170" height="60" rx="20" fill="${c}"/></g>`;
    art = `${stripes}${stick(-28, shade(ap, -0.15), 880)}${stick(28, shade(hp, -0.15), 750)}${puck(900, 870)}`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="${i % 2 ? 1 : 0}" x2="1" y2="${i % 2 ? 0 : 1}"><stop offset="0" stop-color="${ap}"/><stop offset="1" stop-color="${hp}"/></linearGradient>
    <pattern id="st" width="64" height="64" patternUnits="userSpaceOnUse" patternTransform="rotate(${30 + i * 25})"><rect width="32" height="64" fill="#ffffff" fill-opacity="0.06"/></pattern>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/><rect width="${W}" height="${H}" fill="url(#st)"/>
  ${art}
  <rect y="940" width="${W}" height="260" fill="#000000" fill-opacity="0.55"/>
  <rect y="940" width="${W / 2}" height="12" fill="${as}"/><rect x="${W / 2}" y="940" width="${W / 2}" height="12" fill="${hs}"/>
  ${blocks(`${aa} AT ${ha}`, 90, 1020, 16, '#ffffff')}
  ${blocks(score, W - 90 - blocksWidth(score, 16), 1020, 16, '#f2c14e')}
</svg>`;
}
