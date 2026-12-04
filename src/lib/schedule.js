'use strict';
// Round-robin schedule generator (circle method) with balanced home/away and
// even spreading across the available game days.
const { addDays, dayOfWeek } = require('./format');

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function roundRobin(teamIds) {
  const t = [...teamIds];
  if (t.length % 2) t.push(null);
  const n = t.length;
  const rounds = [];
  for (let r = 0; r < n - 1; r++) {
    const pairs = [];
    for (let i = 0; i < n / 2; i++) {
      const a = t[i], b = t[n - 1 - i];
      if (a == null || b == null) continue;
      // alternate home/away so every team gets a balanced split
      const flip = i === 0 ? r % 2 === 1 : i % 2 === 1;
      pairs.push(flip ? { home: b, away: a } : { home: a, away: b });
    }
    rounds.push(pairs);
    t.splice(1, 0, t.pop());
  }
  return rounds;
}

/**
 * @param {object} o
 * @param {number[]} o.teamIds
 * @param {string} o.startDate  YYYY-MM-DD
 * @param {string} [o.endDate]  YYYY-MM-DD (games are spread evenly up to this date)
 * @param {number[]} o.days     weekdays (0=Sun..6=Sat)
 * @param {object} o.times      { weekday: 'HH:MM' }
 * @param {number} o.meetings   times each pair meets
 * @param {string[]} [o.skip]   dates to skip (holidays)
 * @param {number} [o.seed]
 */
function generate(o) {
  const teamIds = [...new Set(o.teamIds.map(Number))];
  if (teamIds.length < 2) return { games: [], unscheduled: 0, error: 'Select at least two teams.' };
  const meetings = Math.max(1, Math.min(12, Number(o.meetings) || 1));
  const rand = rng(o.seed || 7);
  const base = roundRobin(teamIds);
  const rounds = [];
  for (let m = 0; m < meetings; m++) {
    const order = base.map((r, i) => i);
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    for (const idx of order) rounds.push(base[idx].map(p => (m % 2 ? { home: p.away, away: p.home } : p)));
  }
  const skip = new Set((o.skip || []).map(s => s.trim()).filter(Boolean));
  const days = new Set((o.days || []).map(Number));
  if (!days.size) return { games: [], unscheduled: rounds.length, error: 'Pick at least one game day.' };
  const dates = [];
  const limit = o.endDate || addDays(o.startDate, 366);
  for (let d = o.startDate; d <= limit && dates.length < 2000; d = addDays(d, 1)) {
    if (days.has(dayOfWeek(d)) && !skip.has(d)) dates.push(d);
  }
  let chosen;
  if (o.endDate && dates.length > rounds.length) {
    chosen = rounds.map((_, i) => dates[Math.floor(i * dates.length / rounds.length)]);
  } else {
    chosen = dates.slice(0, rounds.length);
  }
  const games = [];
  rounds.forEach((pairs, i) => {
    const date = chosen[i];
    if (!date) return;
    const time = (o.times && o.times[dayOfWeek(date)]) || '19:30';
    for (const p of pairs) games.push({ date, time, home_team_id: p.home, away_team_id: p.away });
  });
  const unscheduled = rounds.slice(chosen.filter(Boolean).length).reduce((n, r) => n + r.length, 0);
  return { games, unscheduled, rounds: rounds.length, datesAvailable: dates.length };
}

module.exports = { generate, roundRobin };
