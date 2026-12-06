'use strict';
// Waivers: a player released from a protected list who fits the league's rule (where they're from,
// how old they are) waits a few business days for other teams' claims; the league approves one, or
// the player is released. And the daily report to team managers: the day's trades, waivers and
// suspensions, in one email each morning.
process.env.MAIL_GAP_MS = '0';
for (const k of ['RESEND_API_KEY', 'MAIL_FROM', 'RAILWAY_PUBLIC_DOMAIN']) delete process.env[k];
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const app = require('../server');
const db = require('../src/db');
const fmt = require('../src/lib/format');
const W = require('../src/lib/waivers');
const lists = require('../src/lib/lists');
const trades = require('../src/lib/trades');
const susp = require('../src/lib/suspensions');
const notify = require('../src/lib/notify');
const digest = require('../src/lib/digest');
const { hashPassword } = require('../src/lib/auth');
const { getSettings, setSettings, currentSeason } = require('../src/lib/settings');

const TZ = getSettings().timezone;
const at = (date, time) => fmt.zonedEpoch(date, time, TZ);
const DAY = 86400000, HOUR = 3600000;
// the league's settings with the waiver rule given (for the pure checks)
const S = o => ({ ...getSettings(), waivers_on: '1', waiver_places: '', waiver_age_min: '', waiver_age_max: '', waiver_age_on: 'season', waiver_days: '2', waiver_hour: '17', waiver_holidays: '', ...o });

let base, server;
test.before(async () => {
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.closeAllConnections(); server.close(); });

let addr = 10;
function request(path, { cookie, headers, ...opt } = {}) {
  return fetch(base + path, { redirect: 'manual', ...opt, headers: { Origin: base, 'X-Forwarded-For': `198.51.100.${addr++ % 250}`, ...(cookie ? { Cookie: cookie } : {}), ...(headers || {}) } });
}
const form = (path, body, cookie) => request(path, { method: 'POST', cookie, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
const cookieOf = (r, name) => (r.headers.getSetCookie().find(c => c.startsWith(`${name}=`)) || '').split(';')[0];
const flashOf = r => decodeURIComponent(cookieOf(r, 'hw_flash').split('=')[1] || '');
const ok = r => { const f = flashOf(r); assert.equal(f[0], 'o', `a message, not an error: ${f}`); return f.slice(1); };
const bad = r => { const f = flashOf(r); assert.equal(f[0], 'e', `an error: ${f}`); return f.slice(1); };
const page = async (path, cookie) => { const r = await request(path, { cookie }); assert.equal(r.status, 200, path); return unesc(await r.text()); };
const unesc = html => html.replace(/&#39;/g, "'").replace(/&#34;|&quot;/g, '"').replace(/&amp;/g, '&');
async function login(email, password) {
  const r = await form('/login', { email, password });
  assert.equal(r.status, 302, `sign in as ${email}`);
  return cookieOf(r, 'hw_sid');
}

const userBy = email => db.get('SELECT * FROM users WHERE lower(email) = lower(?)', email);
const teamName = id => { const t = db.get('SELECT * FROM teams WHERE id = ?', id); return `${t.city} ${t.name}`; };
const protectedList = () => lists.allLists().find(l => l.kind === 'protected');
// a team manager of another team, who can sign in
function manager(teamId, email) {
  const id = db.insert('users', { email, name: `Manager ${teamId}`, password_hash: hashPassword('manager-password-1'), role: 'team', team_id: teamId, email_verified: 1 });
  return { id, role: 'team', team_id: teamId, email };
}
// a player on a team's protected list, as the league typed them in
let made = 0;
function onList(teamId, { hometown = 'Kemptville, ON', born = null, ...o } = {}) {
  const y = W.seasonYear();
  made++;
  return lists.addEntry(protectedList().id, teamId, { first_name: `Test${made}`, last_name: `Player${String.fromCharCode(65 + (made % 26))}`, position: 'D', hometown,
    birthdate: born || `${y - 16}-03-${String(1 + (made % 27)).padStart(2, '0')}`, ...o }, { id: userBy('admin@example.com').id, role: 'admin' });
}
const waiverOf = entryId => db.get('SELECT * FROM waivers WHERE entry_id = ? ORDER BY id DESC LIMIT 1', entryId);

// ---------------------------------------------------------------------------
test('where a player is from: a province, state or country, typed many ways', () => {
  const w = h => { const x = W.whereFrom(h); return x && [x.town, x.region && x.region.code, x.country]; };
  assert.deepEqual(w('Kemptville ON'), ['kemptville', 'ON', 'Canada']);
  assert.deepEqual(w('Peterborough, Ontario'), ['peterborough', 'ON', 'Canada']);
  assert.deepEqual(w('Kingston Ontario'), ['kingston', 'ON', 'Canada']);
  assert.deepEqual(w('Lévis, Qué.'), ['levis', 'QC', 'Canada']);
  assert.deepEqual(w('St. Albert, Alta.'), ['st albert', 'AB', 'Canada']);
  assert.deepEqual(w('Rochester, NY'), ['rochester', 'NY', 'United States']);
  assert.deepEqual(w('Stockholm, Sweden'), ['stockholm', null, 'Sweden']);
  assert.deepEqual(w('Prague, Czech Republic'), ['prague', null, 'Czechia']);
  assert.deepEqual(w('Sweden'), ['sweden', null, 'Sweden']);
  assert.deepEqual(w('Ottawa'), ['ottawa', null, null]);
  for (const blank of ['', '   ', ' , ', null]) assert.equal(W.whereFrom(blank), null);
  // the league's places: provinces can share a line; a town and its province are one place
  assert.deepEqual(W.parsePlaces('ON, QC\nSmiths Falls, ON\n\nCanada; Michigan').map(p => [p.kind, p.label]),
    [['region', 'Ontario'], ['region', 'Quebec'], ['town', 'Smiths Falls, ON'], ['country', 'Canada'], ['region', 'Michigan']]);

  const check = (h, o) => W.check({ hometown: h }, S(o));
  const on = { waiver_places: 'ON' };
  assert.deepEqual(check('Ottawa, ON', on), { applies: true, why: ['from Ontario'], unknown: [], text: 'From Ontario' });
  assert.equal(check('Gatineau, QC', on).applies, false);
  assert.equal(check('Gatineau, QC', on).text, 'From Gatineau, QC: not one of the places the waiver rule covers');
  assert.equal(check('Stockholm, Sweden', on).applies, false);
  assert.equal(check('Rochester, NY', on).applies, false);
  // what the league doesn't know counts against letting the player go
  assert.deepEqual(check('', on), { applies: true, why: [], unknown: ['hometown'], text: 'Hometown not on file' });
  assert.equal(check('Ottawa', on).text, "Hometown's province or state not on file");
  assert.equal(check('Ottawa, Canada', on).applies, true, 'Canada, but which province?');
  assert.equal(check('Ottawa, Canada', { waiver_places: 'Canada' }).text, 'From Canada');
  assert.equal(check('Ottawa', { waiver_places: 'Canada' }).applies, true);
  assert.equal(check('Sweden', { waiver_places: 'Canada' }).applies, false);
  // towns: a town alone, or a town with its province (the province has to agree when given)
  const towns = { waiver_places: 'Smiths Falls, ON\nKemptville' };
  assert.equal(check('Smiths Falls', towns).text, 'From Smiths Falls, ON');
  assert.equal(check('Kemptville, ON', towns).text, 'From Kemptville');
  assert.equal(check('Smiths Falls, QC', towns).applies, false);
  assert.equal(check('Ottawa', towns).applies, false, 'a rule of towns only: Ottawa is not one');
  // no places: players from anywhere
  assert.equal(check('Stockholm, Sweden', {}).applies, true);
  assert.equal(check('Stockholm, Sweden', {}).text, 'Every release from a protected list');
  // off: nobody
  assert.deepEqual(W.check({ hometown: 'Ottawa, ON' }, S({ waivers_on: '0', waiver_places: 'ON' })), { applies: false, off: true, text: 'Waivers are off' });
});

test('how old a player counts as: the age they turn in the year the season starts, or their age today', () => {
  const y = W.seasonYear();
  assert.equal(y, Number(currentSeason().start_date.slice(0, 4)));
  const ages = { waiver_age_min: '16', waiver_age_max: '17' };
  const check = (born, o = {}) => W.check({ birthdate: born }, S({ ...ages, ...o }));
  assert.deepEqual(check(`${y - 16}-12-31`), { applies: true, why: ['age 16'], unknown: [], text: 'Age 16' });
  assert.equal(check(`${y - 17}-01-01`).text, 'Age 17');
  assert.equal(check(`${y - 18}-06-01`).text, 'Age 18: the waiver rule covers ages 16 to 17');
  assert.equal(check(`${y - 15}-06-01`).applies, false);
  assert.equal(check('').text, 'Birth date not on file');
  assert.equal(check('2010-02-30').text, 'Birth date not on file', 'not a real date');
  // their age on the day
  const today = fmt.todayISO(TZ);
  const turned16 = `${Number(today.slice(0, 4)) - 16}${today.slice(4)}`;
  assert.equal(check(turned16, { waiver_age_on: 'today' }).text, 'Age 16');
  assert.equal(check(fmt.addDays(turned16, 1), { waiver_age_on: 'today' }).text, 'Age 15: the waiver rule covers ages 16 to 17');
  // one end only
  assert.equal(W.check({ birthdate: `${y - 25}-01-01` }, S({ waiver_age_min: '16' })).applies, true);
  assert.equal(W.check({ birthdate: `${y - 15}-01-01` }, S({ waiver_age_max: '16' })).applies, true);
  // the place and the age together
  const both = S({ waiver_places: 'ON', ...ages });
  assert.equal(W.check({ hometown: 'Barrie, ON', birthdate: `${y - 17}-05-05` }, both).text, 'From Ontario, age 17');
  assert.equal(W.check({ hometown: 'Barrie', birthdate: '' }, both).text, "Hometown's province or state and birth date not on file");
  assert.equal(W.check({ hometown: 'Barrie, ON', birthdate: '' }, both).text, 'From Ontario; birth date not on file');
  // the rule in a sentence
  assert.equal(W.describe(W.rule(S({ waiver_places: 'ON, QC', ...ages, waiver_days: '3', waiver_hour: '12' }))),
    `A player released from a protected list who is from Ontario or Quebec and aged 16 to 17 (the age they turn in ${y}) goes on waivers for 3 business days. Claims close at 12:00 PM on the last one.`);
  assert.equal(W.describe(W.rule(S({ waiver_days: '1', waiver_age_on: 'today', waiver_age_max: '17' }))),
    'A player released from a protected list who is aged 17 or younger goes on waivers for 1 business day. Claims close at 5:00 PM on the last one.');
  assert.equal(W.describe(W.rule(S({ waivers_on: '0' }))), 'Waivers are off: a player released from a protected list is released at once.');
});

test('business days: weekends and the league\'s holidays don\'t count, and claims close at the league\'s hour', () => {
  const close = (date, time, o) => { const c = W.closesAt(at(date, time), S(o)); assert.equal(c.ms, at(c.date, `${String(S(o).waiver_hour).padStart(2, '0')}:00`)); return c.date; };
  assert.equal(close('2026-12-04', '15:00'), '2026-12-08', 'from a Friday: Monday and Tuesday');
  assert.equal(close('2026-12-05', '10:00'), '2026-12-08', 'from a Saturday: the same');
  assert.equal(close('2026-12-07', '23:30'), '2026-12-09', 'late on a Monday still counts from Monday');
  assert.equal(close('2026-12-07', '09:00', { waiver_days: '1', waiver_hour: '9' }), '2026-12-08');
  assert.equal(close('2026-12-07', '09:00', { waiver_days: '5' }), '2026-12-14');
  // Christmas on a Friday: Boxing Day is taken on the Monday
  const hol = W.addHolidays('', 2026);
  assert.equal(close('2026-12-23', '10:00', { waiver_holidays: hol }), '2026-12-29');
  assert.equal(close('2026-12-23', '10:00'), '2026-12-25', 'without the holidays');
  assert.equal(W.when(at('2026-12-08', '17:00')), 'Tue, Dec 8 at 5:00 PM');

  // Canada's holidays (a fixed one on a weekend is taken on the Monday)
  assert.deepEqual(['2024', '2026', '2027'].map(y => W.easter(Number(y))), ['2024-03-31', '2026-04-05', '2027-03-28']);
  assert.deepEqual(W.canadianHolidays(2027), [['2027-01-01', "New Year's Day"], ['2027-02-15', 'Family Day'], ['2027-03-26', 'Good Friday'],
    ['2027-05-24', 'Victoria Day'], ['2027-07-01', 'Canada Day'], ['2027-08-02', 'Civic Holiday'], ['2027-09-06', 'Labour Day'],
    ['2027-10-11', 'Thanksgiving'], ['2027-12-27', 'Christmas Day'], ['2027-12-28', 'Boxing Day']]);
  assert.deepEqual(W.canadianHolidays(2022).slice(-2), [['2022-12-26', 'Christmas Day'], ['2022-12-27', 'Boxing Day']], 'Christmas on a Sunday');
  assert.deepEqual(W.canadianHolidays(2022)[0], ['2022-01-03', "New Year's Day"], 'New Year\'s Day on a Saturday');
  // adding a year keeps the league's own lines, and adds nothing twice
  const text = W.addHolidays('2027-12-27 Office closed\n2027-08-02 Staff day', 2027);
  assert.equal(text.split('\n').length, 10);
  assert.ok(text.includes('2027-12-27 Office closed') && !text.includes('2027-12-27 Christmas Day'));
  assert.equal(W.addHolidays(text, 2027), text);
  // the list as the league typed it: a date, then its name; anything else is ignored
  assert.deepEqual([...W.holidays(S({ waiver_holidays: '2026-12-25 Christmas\nnot a date\n2026-02-30 No such day\n2026-12-28\n 2027-01-01: New Year ' }))],
    [['2026-12-25', 'Christmas'], ['2026-12-28', 'Holiday'], ['2027-01-01', 'New Year']]);
});

test('the demo league: players on waivers, claims to decide, a claim approved, a player released', () => {
  const all = W.list({});
  assert.deepEqual(all.map(w => w.status).sort(), ['claimed', 'cleared', 'decide', 'on', 'on']);
  const l = protectedList();
  for (const w of all) {
    assert.equal(w.list_id, l.id);
    assert.ok(W.check({ hometown: w.hometown, birthdate: w.birthdate }).applies, `${w.name} fits the rule`);
  }
  const claimed = all.find(w => w.status === 'claimed');
  const e = lists.getEntry(claimed.entry_id);
  assert.equal(e.team_id, claimed.wonTeam.id, 'the rights moved to the team that claimed the player');
  assert.equal(e.notes, `Claimed off waivers from the ${teamName(claimed.team_id)}`);
  assert.equal(claimed.won.status, 'approved');
  assert.ok(claimed.claims.some(c => c.status === 'closed'), 'the other claim closed');
  const cleared = all.find(w => w.status === 'cleared');
  assert.equal(db.get('SELECT id FROM list_entries WHERE id = ?', cleared.entry_id), undefined, 'released: off the list');
  assert.equal(cleared.claims.length, 0);
  // players on waivers don't count against a team's list
  for (const w of all.filter(x => x.open)) {
    const entries = lists.entries(l.id, w.team_id);
    assert.ok(entries.find(x => x.id === w.entry_id).waiver);
    assert.equal(lists.counts(l.id).get(w.team_id), entries.length - entries.filter(x => x.waiver).length);
    assert.equal(lists.size(l.id, w.team_id), lists.counts(l.id).get(w.team_id));
  }
  // the menu's numbers: claims to decide for the league; players to claim for a team
  const admin = userBy('admin@example.com'), mgr = userBy('manager@example.com');
  assert.equal(W.badge(admin), 1);
  assert.equal(W.badge(mgr), all.filter(w => w.status === 'on' && w.team_id !== mgr.team_id && !w.claims.some(c => c.team_id === mgr.team_id)).length);
  assert.equal(W.badge(userBy('scorekeeper@example.com')), 0);
});

test('a team releases a player: waivers when the rule fits, released at once when it doesn\'t', async () => {
  const mgr = userBy('manager@example.com'), stb = mgr.team_id;
  const cookie = await login('manager@example.com', 'team123');
  const adminCookie = await login('admin@example.com', 'admin123');
  const l = protectedList();

  // where a player is from and when they were born decide waivers: on a protected list, only the league changes them
  const fixed = onList(stb);
  const dob = lists.getEntry(fixed).dob;
  assert.equal(ok(await form(`/admin/list-entries/${fixed}`, { notes: 'Fast', hometown: 'Gatineau, QC', birthdate: '2001-01-01' }, cookie)), 'Saved');
  assert.deepEqual([lists.getEntry(fixed).home, lists.getEntry(fixed).dob, lists.getEntry(fixed).notes], ['Kemptville, ON', dob, 'Fast']);
  ok(await form(`/admin/list-entries/${fixed}`, { notes: 'Fast', hometown: 'Gatineau, QC' }, adminCookie));
  assert.equal(lists.getEntry(fixed).home, 'Gatineau, QC');

  // from Ontario, 16: on waivers until the second business day
  const before = lists.size(l.id, stb);
  const fits = onList(stb);
  const out = W.closesAt();
  let r = await form(`/admin/list-entries/${fits}`, { action: 'delete' }, cookie);
  const e = lists.getEntry(fits);
  assert.equal(ok(r), `${e.name} is on waivers. Other teams can claim the player until ${W.when(out.ms)}; with no claim approved, ${e.name} is released then.`);
  const w = W.getWaiver(waiverOf(fits).id);
  assert.deepEqual([w.status, w.team_id, w.reason, w.placed_by, w.clears_at], ['on', stb, 'From Ontario, age 16', mgr.id, out.ms]);
  assert.deepEqual([w.first_name, w.hometown, w.position], [e.first, 'Kemptville, ON', 'D']);
  assert.equal(lists.size(l.id, stb), before, 'still on the list, but not counted');
  // the list page shows it, and it can't be released, changed or moved while on waivers
  let html = await page(`/admin/lists/${l.id}`, cookie);
  assert.ok(html.includes(`href="/admin/waivers/${w.id}"`) && html.includes(`Claims close ${w.closes}`));
  assert.match(bad(await form(`/admin/list-entries/${fits}`, { action: 'delete' }, cookie)), /is on waivers: claims close/);
  assert.match(bad(await form(`/admin/list-entries/${fits}`, { notes: 'changed', current_team: 'x' }, cookie)), /is on waivers: the entry can't change/);
  assert.match(bad(await form(`/admin/list-entries/${fits}`, { action: 'move', to_team: String(stb + 1) }, adminCookie)), /is on waivers: decide the claims/);
  assert.throws(() => lists.removeEntry(fits, { id: 1, role: 'admin' }), /is on waivers/);
  // ... nor traded, nor put on another team's list (a claim instead)
  const other = db.get('SELECT id FROM teams WHERE active = 1 AND id != ? ORDER BY id LIMIT 1', stb).id;
  assert.throws(() => trades.propose({ team_ids: [stb, other], items: [{ kind: 'list', from_team_id: stb, to_team_id: other, entry_id: fits }] }, { id: 1, role: 'admin' }),
    /is on waivers, so those rights can't be traded/);
  assert.throws(() => lists.addEntry(l.id, other, { first_name: e.first, last_name: e.last, birthdate: e.dob }, { id: 1, role: 'admin' }, { force: true }),
    /That player is on waivers: make a claim on the Waivers page instead/);

  // from Quebec: released at once
  const away = onList(stb, { hometown: 'Gatineau, QC' });
  r = await form(`/admin/list-entries/${away}`, { action: 'delete' }, cookie);
  assert.match(ok(r), /is released from the list$/);
  assert.equal(db.get('SELECT id FROM list_entries WHERE id = ?', away), undefined);
  assert.equal(waiverOf(away), undefined);
  // too young: the same
  const young = onList(stb, { born: `${W.seasonYear() - 14}-02-02` });
  assert.match(ok(await form(`/admin/list-entries/${young}`, { action: 'delete' }, cookie)), /is released from the list$/);
  // a team can't skip waivers; the league can
  const skip = onList(stb);
  await form(`/admin/list-entries/${skip}`, { action: 'delete', skip: '1' }, cookie);
  assert.ok(waiverOf(skip), 'a team asking to skip waivers still puts the player on waivers');
  const skip2 = onList(stb);
  assert.match(ok(await form(`/admin/list-entries/${skip2}`, { action: 'delete', skip: '1' }, adminCookie)), /is released from the list$/);
  assert.equal(waiverOf(skip2), undefined);
  // another team can't release this team's player
  const mgr2 = manager(other, 'gm-other@team.league-tests.net');
  const c2 = await login(mgr2.email, 'manager-password-1');
  const mine = onList(stb);
  assert.match(bad(await form(`/admin/list-entries/${mine}`, { action: 'delete' }, c2)), /cannot change this list/);
  assert.equal(waiverOf(mine), undefined);
  // the affiliate list has no waivers: a player there is just removed
  const aff = lists.allLists().find(x => x.kind === 'affiliate');
  const ae = lists.addEntry(aff.id, stb, { first_name: 'Affiliate', last_name: 'Kid', hometown: 'Ottawa, ON', birthdate: `${W.seasonYear() - 16}-01-01` }, mgr);
  assert.match(ok(await form(`/admin/list-entries/${ae}`, { action: 'delete' }, cookie)), /removed from the list$/);
  // waivers off: released at once
  setSettings({ waivers_on: '0' });
  try {
    const off = onList(stb);
    assert.match(ok(await form(`/admin/list-entries/${off}`, { action: 'delete' }, cookie)), /is released from the list$/);
    html = await page(`/admin/lists/${l.id}`, cookie);
    assert.ok(!html.includes('<b>Waivers:</b>'));
  } finally {
    setSettings({ waivers_on: '1' });
  }
});

test('claims: teams claim until claims close, then the league approves one in waiver order', async () => {
  const admin = userBy('admin@example.com'), mgr = userBy('manager@example.com'), stb = mgr.team_id;
  const adminCookie = await login('admin@example.com', 'admin123');
  const stbCookie = await login('manager@example.com', 'team123');
  const teams = db.all('SELECT id FROM teams WHERE active = 1 AND id != ? ORDER BY id', stb).map(t => t.id);
  const [rel, t2, t3] = teams;
  const m2 = manager(t2, 'gm2@team.league-tests.net'), m3 = manager(t3, 'gm3@team.league-tests.net'), mRel = manager(rel, 'gm-rel@team.league-tests.net');
  const c2 = await login(m2.email, 'manager-password-1'), c3 = await login(m3.email, 'manager-password-1'), cRel = await login(mRel.email, 'manager-password-1');
  const l = protectedList();

  const entry = onList(rel);
  const { waiverId: id } = W.release(entry, mRel);
  assert.ok(id);
  const url = `/admin/waivers/${id}`;
  // every other team's managers can claim; the page says until when
  let html = await page(url, stbCookie);
  assert.ok(html.includes('Your claim') && html.includes(`Claim ${W.getWaiver(id).name}`));
  html = await page(url, cRel);
  assert.ok(html.includes('Your team released') && !html.includes('Claim Test'));
  assert.match(bad(await form(`${url}/claim`, {}, cRel)), /released .*, so they can't claim the player/);
  assert.equal(ok(await form(`${url}/claim`, { note: 'Lives near our rink' }, stbCookie)), "Your claim is in. The league decides the claims when they close, in waiver order, and you'll be told how it ends.");
  assert.match(bad(await form(`${url}/claim`, {}, stbCookie)), /have already claimed/);
  ok(await form(`${url}/claim`, {}, c2));
  // the league enters a claim for a team
  assert.equal(ok(await form(`${url}/claim`, { team_id: String(t3), note: 'By phone' }, adminCookie)), 'Claim added.');
  let w = W.getWaiver(id);
  assert.deepEqual(w.claims.map(c => [c.team_id, c.status, c.created_by]), [[stb, 'pending', mgr.id], [t2, 'pending', m2.id], [t3, 'pending', admin.id]]);
  // teams see their own claim only; the league sees them all, in waiver order
  html = await page(url, c2);
  assert.ok(html.includes('Your claim is in.') && !html.includes('Lives near our rink'));
  html = await page(url, adminCookie);
  assert.ok(html.includes('Claims, in waiver order') && html.includes('Lives near our rink') && html.includes('By phone'));
  assert.ok(!html.includes('Approve claim'), 'not before claims close');

  // withdrawn, a team may claim again; a team can't withdraw another's claim
  const c2claim = w.claims.find(c => c.team_id === t2);
  assert.match(bad(await form(`/admin/waiver-claims/${c2claim.id}/withdraw`, {}, c3)), /cannot withdraw that claim/);
  assert.equal(ok(await form(`/admin/waiver-claims/${c2claim.id}/withdraw`, {}, c2)), 'The claim is withdrawn.');
  assert.equal(W.getClaim(c2claim.id).status, 'withdrawn');
  ok(await form(`${url}/claim`, { note: 'Again' }, c2));
  assert.deepEqual([W.getClaim(c2claim.id).status, W.getClaim(c2claim.id).note], ['pending', 'Again'], 'the same claim, made again');
  // the league can't approve before claims close, and a team can't decide at all
  const stbClaim = w.claims.find(c => c.team_id === stb);
  assert.match(bad(await form(`/admin/waiver-claims/${stbClaim.id}/decide`, { decision: 'approve' }, adminCookie)), /close .* The league decides them then/);
  assert.equal((await form(`/admin/waiver-claims/${stbClaim.id}/decide`, { decision: 'approve' }, stbCookie)).status, 403);
  assert.equal((await form(`${url}/cancel`, {}, stbCookie)).status, 403);
  assert.equal((await form(`${url}/end`, {}, stbCookie)).status, 403);
  assert.match(bad(await form(`/admin/waiver-claims/${stbClaim.id}/decide`, { decision: 'maybe' }, adminCookie)), /Approve the claim or turn it down/);
  // turning one down can happen any time
  const t3claim = w.claims.find(c => c.team_id === t3);
  assert.equal(ok(await form(`/admin/waiver-claims/${t3claim.id}/decide`, { decision: 'reject', note: 'Their list is under review' }, adminCookie)), `The claim of the ${teamName(t3)} is turned down.`);
  assert.match(bad(await form(`${url}/claim`, { team_id: String(t3) }, adminCookie)), /turned down/);

  // claims close: the league decides (the menu says so)
  db.run('UPDATE waivers SET clears_at = ? WHERE id = ?', Date.now() - 60000, id);
  assert.match(bad(await form(`${url}/claim`, {}, c3)), /are closed/);
  W.process();
  w = W.getWaiver(id);
  assert.equal(w.status, 'decide');
  assert.ok(W.badge(admin) >= 1);
  html = await page(url, adminCookie);
  assert.ok(html.includes('Claims are closed: approve one, or turn them down') && html.includes('Approve claim'));
  // the waiver order: the team lowest in the standings first
  const ranks = new Map(require('../src/lib/stats').standings(currentSeason().id).rows.map(x => [x.team.id, x.rank]));
  const order = W.ordered(w.claims);
  assert.deepEqual(order.map(c => c.team_id), [stb, t2].sort((a, b) => ranks.get(b) - ranks.get(a)));
  assert.deepEqual(order.map(c => c.place), [1, 2]);
  // the first claim made first, when the league wants it that way
  setSettings({ waiver_order: 'first' });
  assert.deepEqual(W.ordered(W.getWaiver(id).claims).map(c => c.team_id), [stb, t2]);
  setSettings({ waiver_order: 'standings' });

  // the list is full: the claim can't be approved
  const win = order[0];
  db.run('UPDATE player_lists SET max_size = ? WHERE id = ?', lists.size(l.id, win.team_id), l.id);
  try {
    assert.match(bad(await form(`/admin/waiver-claims/${win.id}/decide`, { decision: 'approve' }, adminCookie)), /is full .* need to release a player first/);
  } finally {
    db.run('UPDATE player_lists SET max_size = 40 WHERE id = ?', l.id);
  }
  // approved: the rights move to the team's list, the other claims close
  const sizeBefore = lists.size(l.id, win.team_id);
  assert.equal(ok(await form(`/admin/waiver-claims/${win.id}/decide`, { decision: 'approve', note: 'First in waiver order' }, adminCookie)),
    `Claim approved: ${w.name}'s rights are on the Protected List of the ${teamName(win.team_id)}.`);
  w = W.getWaiver(id);
  assert.deepEqual([w.status, w.claim_id, w.ended_by, w.wonTeam.id], ['claimed', win.id, admin.id, win.team_id]);
  assert.deepEqual(w.claims.map(c => c.status).sort(), ['approved', 'closed', 'rejected']);
  assert.equal(w.won.league_note, 'First in waiver order');
  const moved = lists.getEntry(entry);
  assert.deepEqual([moved.team_id, moved.waiver, moved.notes], [win.team_id, null, `Claimed off waivers from the ${teamName(rel)}`]);
  assert.equal(lists.size(l.id, win.team_id), sizeBefore + 1);
  // done: nothing more to decide
  assert.match(bad(await form(`/admin/waiver-claims/${order[1].id}/decide`, { decision: 'approve' }, adminCookie)), /already been decided/);
  assert.match(bad(await form(`${url}/cancel`, {}, adminCookie)), /no longer on waivers/);
  html = await page(url, win.team_id === stb ? stbCookie : c2);
  assert.ok(html.includes('Approved: the player is on your list.') && html.includes('First in waiver order'));
  // the public transactions page
  html = await page('/transactions');
  assert.ok(html.includes(`Claimed off waivers from the ${teamName(rel)}`));
});

test('the league closes claims early, turns the last claim down, or cancels a release made by mistake', async () => {
  const admin = { ...userBy('admin@example.com'), role: 'admin' };
  const adminCookie = await login('admin@example.com', 'admin123');
  const [a, b] = db.all('SELECT id FROM teams WHERE active = 1 ORDER BY id DESC LIMIT 2').map(t => t.id);
  const mA = manager(a, 'gm-a@team.league-tests.net');
  const l = protectedList();

  // no claims: closing early releases the player at once
  const e1 = onList(a);
  const w1 = W.release(e1, mA).waiverId;
  assert.match(ok(await form(`/admin/waivers/${w1}/end`, {}, adminCookie)), /There were none, so .* is released\.$/);
  assert.deepEqual([W.getWaiver(w1).status, W.getWaiver(w1).note], ['cleared', 'Claims closed early by the league']);
  assert.equal(db.get('SELECT id FROM list_entries WHERE id = ?', e1), undefined);
  // with a claim: closed, for the league to decide; turning down the only claim releases the player
  const e2 = onList(a);
  const w2 = W.release(e2, mA).waiverId;
  const c = W.claim(w2, b, admin);
  assert.match(ok(await form(`/admin/waivers/${w2}/end`, {}, adminCookie)), /Decide them below/);
  assert.equal(W.getWaiver(w2).status, 'decide');
  assert.match(bad(await form(`/admin/waivers/${w2}/end`, {}, adminCookie)), /already closed/);
  assert.match(ok(await form(`/admin/waiver-claims/${c}/decide`, { decision: 'reject' }, adminCookie)), /No claims were left, so .* is released\./);
  assert.equal(W.getWaiver(w2).status, 'cleared');
  assert.equal(db.get('SELECT id FROM list_entries WHERE id = ?', e2), undefined);
  // a claim withdrawn after claims close, with none left: released
  const e3 = onList(a);
  const w3 = W.release(e3, mA).waiverId;
  const c3 = W.claim(w3, b, admin);
  db.run('UPDATE waivers SET clears_at = ? WHERE id = ?', Date.now() - 1000, w3);
  W.process();
  W.withdraw(c3, admin);
  assert.equal(W.getWaiver(w3).status, 'cleared');
  // cancelled: back on the team's list as before, claims closed
  const e4 = onList(a);
  const w4 = W.release(e4, mA).waiverId;
  const c4 = W.claim(w4, b, admin);
  assert.match(ok(await form(`/admin/waivers/${w4}/cancel`, { note: 'Released by mistake' }, adminCookie)), new RegExp(`is off waivers, back on the ${teamName(a)} Protected List\\.$`));
  const x = W.getWaiver(w4);
  assert.deepEqual([x.status, x.note, W.getClaim(c4).status], ['cancelled', 'Released by mistake', 'closed']);
  assert.deepEqual([lists.getEntry(e4).team_id, lists.getEntry(e4).waiver], [a, null]);
  assert.ok(lists.size(l.id, a) >= 1);
  // a player who left the list some other way (the league deleted the entry): the waivers end
  const e5 = onList(a);
  const w5 = W.release(e5, mA).waiverId;
  db.run('DELETE FROM list_entries WHERE id = ?', e5);
  W.process();
  assert.deepEqual([W.getWaiver(w5).status, W.getWaiver(w5).note], ['cancelled', 'The player was no longer on the list']);
  // two claims at once from one team: one is kept
  const e6 = onList(a);
  const w6 = W.release(e6, mA).waiverId;
  const results = await Promise.allSettled([form(`/admin/waivers/${w6}/claim`, { team_id: String(b) }, adminCookie), form(`/admin/waivers/${w6}/claim`, { team_id: String(b) }, adminCookie)]);
  assert.deepEqual(results.map(r => r.status), ['fulfilled', 'fulfilled']);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM waiver_claims WHERE waiver_id = ?', w6).n, 1);
  assert.throws(() => W.place(e6, mA), /is already on waivers/);
  W.cancel(w6, admin);
  // back on the list, the team can release the player again: new waivers, new claims
  const again = W.release(e6, mA).waiverId;
  assert.ok(again > w6);
  assert.deepEqual([W.getWaiver(again).status, W.getWaiver(again).claims.length], ['on', 0]);
  W.cancel(again, admin);
  // numbers that aren't waivers
  assert.equal((await request('/admin/waivers/999999', { cookie: adminCookie })).status, 404);
  assert.equal((await request('/admin/waivers/rule', { cookie: adminCookie })).status, 404);
  assert.equal((await form('/admin/waiver-claims/999999/withdraw', {}, adminCookie)).status, 404);
});

test('who sees what: the menu, the pages, and the website', async () => {
  const adminCookie = await login('admin@example.com', 'admin123');
  const stbCookie = await login('manager@example.com', 'team123');
  const sk = await login('scorekeeper@example.com', 'score123');
  for (const p of ['/admin/waivers', `/admin/waivers/${W.list({})[0].id}`]) assert.equal((await request(p, { cookie: sk })).status, 403, p);
  assert.equal((await request('/admin/waivers')).status, 302, 'sign in first');
  let html = await page('/admin/waivers', adminCookie);
  assert.ok(html.includes('href="/admin/waivers"') && html.includes('Change the waiver rule') && html.includes(W.describe()));
  assert.ok(/Covers \d+ of the \d+ players on protected lists now/.test(html));
  html = await page('/admin', adminCookie);
  assert.ok(html.includes('Waiver claims to decide'));
  html = await page('/admin/waivers', stbCookie);
  assert.ok(html.includes('On waivers') && !html.includes('Change the waiver rule'));
  html = await page('/admin', stbCookie);
  assert.ok(/players? (is|are) on waivers: your team can put in a claim/.test(html));
  // the website: waivers from a public list, with the list's badge
  const l = protectedList();
  html = await page('/transactions');
  assert.ok(html.includes('id="waivers"') && html.includes('On waivers') && html.includes('Cleared waivers: released by the'));
  html = await page(`/lists/${l.slug}`);
  assert.ok(html.includes('href="/transactions#waivers"'));
  // a private list's waivers stay private
  lists.updateList(l.id, { ...l, public: 0 });
  try {
    html = await page('/transactions');
    assert.ok(!html.includes('id="waivers"'));
  } finally {
    lists.updateList(l.id, { ...l, public: 1 });
  }
  const t = db.get('SELECT * FROM teams WHERE id = ?', W.list({ statuses: ['on'] })[0].team_id);
  html = await page(`/transactions?team=${t.slug}`);
  assert.ok(html.includes('id="waivers"'));
});

test('the rule: the league sets it, and gets the holidays it needs', async () => {
  const adminCookie = await login('admin@example.com', 'admin123');
  const stbCookie = await login('manager@example.com', 'team123');
  const was = getSettings();
  const rule = { waivers_on: '1', waiver_places: 'ON\r\nSmiths Falls, ON', waiver_age_min: '16', waiver_age_max: '17', waiver_age_on: 'today', waiver_days: '3', waiver_hour: '12', waiver_order: 'first', waiver_holidays: '2027-01-01 New Year\nnope\n2026-12-25 Christmas' };
  assert.equal((await form('/admin/waivers/rule', rule, stbCookie)).status, 403);
  let r = await form('/admin/waivers/rule', rule, adminCookie);
  assert.match(ok(r), /^Saved\. The rule covers \d+ of the \d+ players on protected lists now\. .* 1 holiday line wasn't a date \(YYYY-MM-DD\) and was left out\.$/);
  const s = getSettings();
  assert.deepEqual([s.waiver_places, s.waiver_age_min, s.waiver_age_max, s.waiver_age_on, s.waiver_days, s.waiver_hour, s.waiver_order, s.waiver_holidays],
    ['ON\nSmiths Falls, ON', '16', '17', 'today', '3', '12', 'first', '2026-12-25 Christmas\n2027-01-01 New Year']);
  for (const [b, re] of [[{ waiver_age_min: '9' }, /Ages go from 10 to 30/], [{ waiver_age_min: '18', waiver_age_max: '16' }, /youngest age is above the oldest/],
    [{ waiver_days: '0' }, /1 to 15 business days/], [{ waiver_days: '2.5' }, /1 to 15 business days/], [{ waiver_age_max: 'old' }, /Ages go from 10 to 30/]]) {
    assert.match(bad(await form('/admin/waivers/rule', { ...rule, ...b }, adminCookie)), re);
  }
  assert.equal(getSettings().waiver_days, '3', 'nothing saved');
  // an hour outside the office's: 5 PM
  await form('/admin/waivers/rule', { ...rule, waiver_hour: '3' }, adminCookie);
  assert.equal(getSettings().waiver_hour, '17');
  // turned off
  assert.match(ok(await form('/admin/waivers/rule', { ...rule, waivers_on: '' }, adminCookie)), /^Saved\. Waivers are off/);
  assert.equal(getSettings().waivers_on, '0');
  // Canada's holidays for a year
  assert.equal(ok(await form('/admin/waivers/holidays', { year: '2027' }, adminCookie)), '9 holidays for 2027 added. Remove any day your office is open.');
  assert.equal(ok(await form('/admin/waivers/holidays', { year: '2027' }, adminCookie)), 'The 2027 holidays were already on the list.');
  assert.equal(bad(await form('/admin/waivers/holidays', { year: '1999' }, adminCookie)), 'Choose a year');
  // the change history names each setting
  const history = require('../src/lib/history');
  const told = history.list({ area: 'settings' }, 100).saves.flatMap(x => x.lines.flatMap(l => l.details.map(d => d.label)));
  for (const label of ['Waivers', 'Waivers: where players are from', 'Waivers: youngest age', 'Business days on waivers', 'Waiver claims close at (hour)', 'Waiver order', 'Holidays (not business days)']) {
    assert.ok(told.includes(label), label);
  }
  assert.ok(!told.some(l => /^waiver_/.test(l)));
  setSettings(Object.fromEntries(Object.keys(rule).map(k => [k, was[k]])));
});

// ---------------------------------------------------------------------------
// The daily report
// ---------------------------------------------------------------------------
test('the daily report: what happened since the hour yesterday, as the league and as each team see it', () => {
  const s = getSettings();
  const admin = { ...userBy('admin@example.com'), role: 'admin' };
  const today = fmt.todayISO(TZ);
  const p = digest.period(today);
  assert.deepEqual(p, { date: today, from: at(fmt.addDays(today, -1), '07:00'), to: at(today, '07:00') });
  assert.equal(digest.period(today, { ...s, digest_hour: '9' }).to, at(today, '09:00'));
  const inPeriod = p.from + 3 * HOUR;
  const utc = ms => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

  // a day with nothing (and nobody on waivers): no report
  db.run("UPDATE waivers SET status = 'x' || status WHERE status IN ('on', 'decide')");
  try {
    const quiet = digest.build({ role: 'team', team_id: 1 }, '2001-01-10');
    assert.deepEqual([quiet.empty, quiet.sections, quiet.subject], [true, [], `${s.league_short} daily report`]);
    assert.equal(digest.build(admin, '2001-01-10').empty, true, 'what\'s waiting for the league doesn\'t send a report on its own');
  } finally {
    db.run("UPDATE waivers SET status = substr(status, 2) WHERE status IN ('xon', 'xdecide')");
  }
  // anyone on waivers is in every day's report, until claims close and the league decides
  assert.ok(digest.build({ role: 'team', team_id: 1 }, '2001-01-10').sections.some(x => x.title === 'Waivers'));
  // a trade the league approved in the period
  const [a, b, c] = db.all('SELECT id FROM teams WHERE active = 1 ORDER BY id LIMIT 3').map(t => t.id);
  const season = currentSeason();
  const pl = tid => db.get("SELECT player_id AS id FROM roster WHERE season_id = ? AND team_id = ? AND status = 'active' ORDER BY player_id DESC LIMIT 1", season.id, tid).id;
  const tr = trades.propose({ team_ids: [a, b], items: [{ kind: 'player', from_team_id: a, to_team_id: b, player_id: pl(a) }, { kind: 'player', from_team_id: b, to_team_id: a, player_id: pl(b) }] }, admin);
  for (const t of [a, b]) trades.respond(tr, t, true, admin);
  trades.decide(tr, true, '', admin);
  db.run('UPDATE trades SET decided_at = ? WHERE id = ?', utc(inPeriod), tr);
  // a player put on waivers in the period, and a private suspension of team c's
  const e = onList(c);
  const wid = W.place(e, admin, { now: inPeriod });
  const pid = db.get("SELECT player_id FROM roster WHERE season_id = ? AND team_id = ? AND status = 'active' ORDER BY player_id LIMIT 1", season.id, c).player_id;
  const sid = susp.create({ team_id: c, person: `player:${pid}`, infraction: 'Conduct unbecoming', kind: 'games', games: 2, public: 0 }, admin);
  db.run('UPDATE suspensions SET created_at = ? WHERE id = ?', utc(inPeriod + HOUR), sid);

  const asLeague = digest.build(admin, today);
  const asC = digest.build({ role: 'team', team_id: c }, today);
  const asA = digest.build({ role: 'team', team_id: a }, today);
  const sec = (r, title) => (r.sections.find(x => x.title === title) || { items: [] }).items;
  const t = trades.getTrade(tr);
  const tradeLine = sec(asLeague, 'Trade').concat(sec(asLeague, 'Trades')).find(x => x.startsWith(`${t.teams.map(x2 => x2.team.name).join(' and ')}:`));
  assert.ok(tradeLine, 'the trade');
  const w = W.getWaiver(wid);
  const newLine = `New: ${w.name} (D, born ${w.birthdate.slice(0, 4)}, Kemptville, ON), released by the ${teamName(c)}. Claims close ${w.closes}.`;
  assert.ok(sec(asLeague, 'Waivers').includes(newLine), 'the new waiver');
  const sp = susp.getSuspension(sid);
  const spLine = `${sp.who} (${sp.team.name}) is suspended for 2 games: Conduct unbecoming. Not shown on the website.`;
  assert.ok(sec(asLeague, 'Suspensions').concat(sec(asLeague, 'Suspension')).includes(spLine), 'the league sees the private suspension');
  assert.ok(sec(asC, 'Suspensions').concat(sec(asC, 'Suspension')).includes(spLine), 'so does the team');
  assert.ok(!sec(asA, 'Suspensions').concat(sec(asA, 'Suspension')).includes(spLine), 'other teams don\'t');
  assert.match(asLeague.subject, new RegExp(`^${s.league_short} daily report: \\d+ trades?, \\d+ on waivers, \\d+ suspensions?$`));
  assert.equal(asLeague.heading, `Daily report · ${fmt.fmtDate(today, 'long')}`);
  assert.equal(asLeague.lines[0], `What happened in the ${s.league_name} since 7:00 AM yesterday.`);
  // waiting for you: the league's claims to decide and trades to approve; a team's trades to answer
  assert.ok(sec(asLeague, 'Waiting for you').some(x => /^Waiver claims to decide for \d+ players?\.$/.test(x)));
  // a team's own claim is marked
  W.claim(wid, a, admin, { now: inPeriod + 2 * HOUR });
  assert.ok(sec(digest.build({ role: 'team', team_id: a }, today), 'Waivers').some(x => x.startsWith(`New: ${w.name}`) && x.endsWith('Your team has claimed this player.')));
  // the next day: the claimed player shows as a result
  const tomorrow = fmt.addDays(today, 1), p2 = digest.period(tomorrow);
  db.run('UPDATE waivers SET clears_at = ? WHERE id = ?', p2.from + HOUR, wid);
  const claimId = W.getWaiver(wid).claims[0].id;
  W.decide(claimId, true, admin, { now: p2.from + 2 * HOUR });
  const next = digest.build(admin, tomorrow, { now: p2.from + 3 * HOUR });
  assert.ok(sec(next, 'Waivers').includes(`Claimed: ${w.name}, by the ${teamName(a)} from the ${teamName(c)}.`));
  assert.ok(!sec(next, 'Waivers').some(x => x.startsWith('New: ' + w.name)));
  // lifted the next day
  susp.lift(sid, 'Appeal granted', admin);
  db.run('UPDATE suspensions SET ended_at = ? WHERE id = ?', p2.from + 4 * HOUR, sid);
  assert.ok(sec(digest.build(admin, tomorrow), 'Suspensions').concat(sec(digest.build(admin, tomorrow), 'Suspension')).includes(`Lifted: ${sp.who} (${sp.team.name}).`));
});

test('the daily report goes out once a day from the league\'s hour, to the managers who want it', async () => {
  const s = getSettings();
  const today = fmt.todayISO(TZ);
  const [a, b] = db.all('SELECT id FROM teams WHERE active = 1 ORDER BY id DESC LIMIT 2').map(t => t.id);
  const gmA = manager(a, 'daily-a@team.league-tests.net'), gmB = manager(b, 'daily-b@team.league-tests.net');
  const off = manager(a, 'daily-off@team.league-tests.net');
  db.run('UPDATE users SET alerts = ? WHERE id = ?', JSON.stringify({ email: { digest: false } }), off.id);
  const boss = db.insert('users', { email: 'boss@office.league-tests.net', name: 'Boss', password_hash: 'x', role: 'admin' });
  // something in today's report for everyone: a player on waivers since yesterday
  const p = digest.period(today);
  W.place(onList(b), { id: boss, role: 'admin' }, { now: p.from + HOUR });
  const sent = () => db.all("SELECT to_addr, subject, body_text FROM email_log WHERE kind = 'alert-digest' ORDER BY id");
  db.run("DELETE FROM alerts_sent WHERE kind = 'digest'");
  db.run("DELETE FROM email_log WHERE kind = 'alert-digest'");

  assert.equal(await notify.daily(at(today, '06:59')), null, 'not before the hour');
  assert.equal(await notify.daily(at(today, '22:00')), null, 'not at night');
  setSettings({ digest_on: '0' });
  assert.equal(await notify.daily(at(today, '07:30')), null, 'not while it\'s off');
  setSettings({ digest_on: '1' });
  const r = await notify.daily(at(today, '07:01'));
  await notify.settled();
  assert.ok(r && r.emails >= 2);
  const got = sent();
  const to = got.map(m => m.to_addr);
  assert.ok(to.includes(gmA.email) && to.includes(gmB.email));
  assert.ok(!to.includes(off.email), 'turned off');
  assert.ok(!to.includes('boss@office.league-tests.net'), 'the league\'s admins only when the league wants');
  assert.ok(!to.some(x => x.endsWith('@example.com')), 'nobody reads the demo addresses');
  const m = got.find(x => x.to_addr === gmA.email);
  assert.match(m.subject, new RegExp(`^${s.league_short} daily report: `));
  assert.ok(m.body_text.includes('WAIVERS') && m.body_text.includes('k=digest'), 'with a link that stops these emails');
  assert.equal(db.get("SELECT COUNT(*) AS n FROM alerts_sent WHERE key = ?", `digest:${today}`).n, 1);
  // once a day
  assert.equal(await notify.daily(at(today, '09:00')), null);
  await notify.settled();
  assert.equal(sent().length, got.length);
  // admins too, when the league wants
  setSettings({ digest_admins: '1' });
  db.run("DELETE FROM alerts_sent WHERE kind = 'digest'");
  await notify.daily(at(today, '07:05'));
  await notify.settled();
  assert.ok(sent().some(x => x.to_addr === 'boss@office.league-tests.net'));
  setSettings({ digest_admins: '0' });
  // the stop link turns this one email off, and nothing else
  const u = new URL(notify.unsubUrl(gmA.id, 'digest'));
  const res = await form('/alerts/off', Object.fromEntries(u.searchParams));
  assert.ok(unesc(await res.text()).includes("You won't get any more daily report emails."));
  const pr = notify.prefs(db.get('SELECT alerts FROM users WHERE id = ?', gmA.id).alerts);
  assert.deepEqual([pr.email.digest, pr.email.office, pr.push.office], [false, false, true]);
  // a manager chooses it on My Account; fans don't see it
  const cookie = await login(gmB.email, 'manager-password-1');
  const html = await page('/admin/account', cookie);
  assert.ok(html.includes('name="email_digest"') && html.includes("Each morning: the league's trades, waivers and suspensions"));
  const fan = await page('/account', cookieOf(await form('/signup', { email: 'digest-fan@fans.league-tests.net', password: 'fan-password-1' }), 'hw_sid'));
  assert.ok(!fan.includes('name="email_digest"'));
});

test('the daily report in the office: its settings, a preview, and a copy by email', async () => {
  const adminCookie = await login('admin@example.com', 'admin123');
  const stbCookie = await login('manager@example.com', 'team123');
  let html = await page('/admin/alerts', adminCookie);
  assert.ok(html.includes('id="daily-report"') && html.includes('Daily report to team managers'));
  let r = await form('/admin/alerts/daily-report', { digest_on: '1', digest_hour: '8', digest_admins: '1' }, adminCookie);
  assert.equal(ok(r), 'Saved. Team managers get the daily report on days with something in it.');
  assert.deepEqual([getSettings().digest_on, getSettings().digest_hour, getSettings().digest_admins], ['1', '8', '1']);
  r = await form('/admin/alerts/daily-report', { digest_hour: '3' }, adminCookie);
  assert.equal(ok(r), 'Saved. The daily report is off.');
  assert.deepEqual([getSettings().digest_on, getSettings().digest_hour, getSettings().digest_admins], ['0', '7', '0']);
  setSettings({ digest_on: '1' });
  // the preview: as the league gets it, or as a team does
  html = await page('/admin/alerts/daily-report', adminCookie);
  assert.ok(html.includes('daily report') && html.includes('src="/admin/alerts/daily-report/email"'));
  const team = db.get('SELECT * FROM teams WHERE active = 1 ORDER BY id LIMIT 1');
  html = await page(`/admin/alerts/daily-report?team=${team.id}`, adminCookie);
  assert.ok(html.includes(`src="/admin/alerts/daily-report/email?team=${team.id}"`));
  r = await request('/admin/alerts/daily-report/email', { cookie: adminCookie });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /default-src 'none'.*sandbox/);
  assert.ok((await r.text()).includes('Daily report'));
  for (const p of ['/admin/alerts/daily-report', '/admin/alerts/daily-report/email']) assert.equal((await request(p, { cookie: stbCookie })).status, 403);
  // a copy to whoever asked (in the outbox, with no mail service)
  r = await form('/admin/alerts/daily-report/copy', { team: String(team.id) }, adminCookie);
  assert.equal(ok(r), 'No mail service is set up, so the copy is in the outbox (Email).');
  const copy = db.get("SELECT * FROM email_log WHERE kind = 'alert-digest' AND to_addr = 'admin@example.com' ORDER BY id DESC LIMIT 1");
  assert.ok(copy && copy.subject.endsWith(`(as the ${team.name} get it)`));
  assert.equal((await form('/admin/alerts/daily-report/copy', {}, stbCookie)).status, 403);
});
