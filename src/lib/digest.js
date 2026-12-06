'use strict';
// The daily report: one email a day to each team manager (and to the league's admins, when the
// league wants) with what happened since the last one: trades the league approved, players put on
// waivers and what became of them, the players on waivers now and when their claims close, and
// suspensions. A day with nothing to report sends nothing. notify.js sends it at the league's hour;
// each person can turn it off from their account or from the email itself.

const { all } = require('../db');
const fmt = require('./format');
const { getSettings } = require('./settings');

const hourOf = s => { const h = Number.parseInt(s.digest_hour, 10); return Number.isInteger(h) && h >= 0 && h <= 20 ? h : 7; };
const utcText = ms => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
// stored as SQLite's CURRENT_TIMESTAMP (UTC) → ms
const fromUtcText = t => Date.parse(String(t).replace(' ', 'T') + 'Z');

// The report sent on `date` (league time) covers the 24 hours up to that day's hour: from the hour
// the day before to the hour that day
function period(date, s = getSettings()) {
  const h = `${String(hourOf(s)).padStart(2, '0')}:00`;
  return { date, from: fmt.zonedEpoch(fmt.addDays(date, -1), h, s.timezone), to: fmt.zonedEpoch(date, h, s.timezone) };
}

const teamLabel = t => (t ? `${t.city ? t.city + ' ' : ''}${t.name}` : 'Unknown team');
const born = w => [w.position, w.birthdate ? `born ${w.birthdate.slice(0, 4)}` : '', w.hometown].filter(Boolean).join(', ');

// Everything in the report for one person (role 'team' with a team, or 'admin'), on `date`:
// { empty, subject, heading, sections: [{ title, items }], counts }
function build(user, date, { now = Date.now(), s = getSettings() } = {}) {
  const p = period(date, s);
  const W = require('./waivers'), T = require('./trades'), S = require('./suspensions');
  const isAdmin = user && user.role === 'admin', myTeam = user && user.role === 'team' ? user.team_id : null;
  const sections = [];

  // trades the league approved
  const trades = all("SELECT id FROM trades WHERE status = 'approved' AND decided_at >= ? AND decided_at < ? ORDER BY decided_at, id", utcText(p.from), utcText(p.to))
    .map(r => T.getTrade(r.id));
  if (trades.length) {
    sections.push({
      title: trades.length === 1 ? 'Trade' : 'Trades',
      items: trades.map(t => `${t.teams.map(x => x.team.name).join(' and ')}: ${t.sides.map(x => `${x.team.name} get ${x.gets.map(i => i.description).join(', ') || 'nothing'}`).join('. ')}.`),
    });
  }

  // waivers: put on in the period, on now, waiting for the league, and how the others ended
  W.process(now);
  const waivers = W.list({ since: p.from, limit: 200 });
  const open = W.list({ statuses: ['on', 'decide'], limit: 200 });
  const items = [];
  for (const w of open.filter(x => x.status === 'on').sort((a, b) => a.clears_at - b.clears_at)) {
    const isNew = w.placed_at >= p.from && w.placed_at < p.to;
    const mine = myTeam && w.claims.find(c => c.team_id === myTeam && c.status === 'pending');
    items.push(`${isNew ? 'New: ' : ''}${w.name}${born(w) ? ` (${born(w)})` : ''}, released by the ${teamLabel(w.team)}. Claims close ${w.closes}.${mine ? ' Your team has claimed this player.' : ''}`);
  }
  for (const w of open.filter(x => x.status === 'decide')) {
    items.push(`${w.name}: claims closed ${w.closes}, and the league is deciding them.`);
  }
  for (const w of waivers.filter(x => x.ended_at && x.ended_at >= p.from && x.ended_at < p.to)) {
    if (w.status === 'claimed' && w.wonTeam) items.push(`Claimed: ${w.name}, by the ${teamLabel(w.wonTeam)} from the ${teamLabel(w.team)}.`);
    else if (w.status === 'cleared') items.push(`Released: ${w.name} cleared waivers (${teamLabel(w.team)}).`);
    else if (w.status === 'cancelled') items.push(`Off waivers: ${w.name} is back on the ${teamLabel(w.team)} ${w.list_name || 'list'}.`);
  }
  if (items.length) sections.push({ title: 'Waivers', items });

  // suspensions: new ones, and ones the league lifted or rescinded. Teams see the league's public
  // ones and their own; the league sees all.
  const seen = x => isAdmin || x.public || (myTeam && (x.team_id === myTeam || (x.currentTeam && x.currentTeam.id === myTeam)));
  const susp = S.list({});
  const fresh = susp.filter(x => seen(x) && x.status !== 'rescinded' && fromUtcText(x.created_at) >= p.from && fromUtcText(x.created_at) < p.to);
  const ended = susp.filter(x => seen(x) && ['lifted', 'rescinded'].includes(x.status) && x.ended_at >= p.from && x.ended_at < p.to);
  const suspItems = [
    ...fresh.map(x => `${x.who}${x.team ? ` (${x.team.name})` : ''} is suspended ${x.kind === 'games' ? `for ${x.lengthText}` : x.kind === 'date' ? x.lengthText.replace(/^Through/, 'through') : 'until reinstated'}: ${x.infraction}.${x.public ? '' : ' Not shown on the website.'}`),
    ...ended.map(x => `${x.status === 'lifted' ? 'Lifted' : 'Rescinded'}: ${x.who}${x.team ? ` (${x.team.name})` : ''}.`),
  ];
  if (suspItems.length) sections.push({ title: suspItems.length === 1 ? 'Suspension' : 'Suspensions', items: suspItems });

  const news = sections.length > 0;
  // what's waiting for this person (it doesn't send the report on its own)
  const waiting = [];
  if (user) {
    const tr = T.needsAction(user).length;
    if (tr) waiting.push(isAdmin ? `${tr} trade${tr === 1 ? '' : 's'} to approve.` : `${tr} trade proposal${tr === 1 ? '' : 's'} to answer.`);
    if (isAdmin) {
      const d = W.badge(user, now);
      if (d) waiting.push(`Waiver claims to decide for ${d} player${d === 1 ? '' : 's'}.`);
    }
  }
  if (news && waiting.length) sections.push({ title: 'Waiting for you', items: waiting });

  const counts = { trades: trades.length, waivers: open.filter(x => x.status === 'on').length, suspensions: fresh.length };
  const bits = [counts.trades ? `${counts.trades} trade${counts.trades === 1 ? '' : 's'}` : '', counts.waivers ? `${counts.waivers} on waivers` : '',
    counts.suspensions ? `${counts.suspensions} suspension${counts.suspensions === 1 ? '' : 's'}` : ''].filter(Boolean);
  const league = s.league_short || s.league_name;
  return {
    empty: !news, date, period: p, sections, counts,
    subject: `${league} daily report${bits.length ? `: ${bits.join(', ')}` : ''}`,
    heading: `Daily report · ${fmt.fmtDate(date, 'long')}`,
    lines: [`What happened in the ${s.league_name} since ${fmt.fmtTime(`${String(hourOf(s)).padStart(2, '0')}:00`)} yesterday.`],
  };
}

module.exports = { hourOf, period, build };
