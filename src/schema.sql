-- Hockey league platform schema (SQLite)

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS seasons (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  start_date  TEXT,
  end_date    TEXT,
  is_current  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS divisions (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  conference  TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS teams (
  id               INTEGER PRIMARY KEY,
  slug             TEXT NOT NULL UNIQUE,
  city             TEXT NOT NULL,
  name             TEXT NOT NULL,
  abbr             TEXT NOT NULL,
  division_id      INTEGER REFERENCES divisions(id) ON DELETE SET NULL,
  primary_color    TEXT NOT NULL DEFAULT '#0b2346',
  secondary_color  TEXT NOT NULL DEFAULT '#f2c14e',
  logo_url         TEXT,
  arena            TEXT,
  arena_address    TEXT,
  website          TEXT,
  custom_domain    TEXT UNIQUE,
  email            TEXT,
  phone            TEXT,
  facebook         TEXT,
  instagram        TEXT,
  twitter          TEXT,
  youtube          TEXT,
  tickets_url      TEXT,
  tickets_info     TEXT,
  about            TEXT,
  founded          TEXT,
  active           INTEGER NOT NULL DEFAULT 1,
  created_at       TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS players (
  id          INTEGER PRIMARY KEY,
  first_name  TEXT NOT NULL,
  last_name   TEXT NOT NULL,
  position    TEXT NOT NULL DEFAULT 'F',
  shoots      TEXT,
  birthdate   TEXT,
  hometown    TEXT,
  height      TEXT,
  weight      INTEGER,
  photo_url   TEXT,
  bio         TEXT,
  created_at  TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS roster (
  id         INTEGER PRIMARY KEY,
  season_id  INTEGER NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  team_id    INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  player_id  INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  number     TEXT,
  status     TEXT NOT NULL DEFAULT 'active',
  letter     TEXT,
  UNIQUE (season_id, team_id, player_id)
);
CREATE INDEX IF NOT EXISTS roster_team ON roster(season_id, team_id);
CREATE INDEX IF NOT EXISTS roster_player ON roster(player_id);

CREATE TABLE IF NOT EXISTS staff (
  id          INTEGER PRIMARY KEY,
  team_id     INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  role        TEXT NOT NULL,
  email       TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS games (
  id                 INTEGER PRIMARY KEY,
  season_id          INTEGER NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  game_type          TEXT NOT NULL DEFAULT 'regular',
  game_number        TEXT,
  series_label       TEXT,
  date               TEXT NOT NULL,
  time               TEXT,
  home_team_id       INTEGER NOT NULL REFERENCES teams(id),
  away_team_id       INTEGER NOT NULL REFERENCES teams(id),
  venue              TEXT,
  status             TEXT NOT NULL DEFAULT 'scheduled',
  period             INTEGER NOT NULL DEFAULT 0,
  intermission       INTEGER NOT NULL DEFAULT 0,
  clock_remaining    INTEGER,
  clock_running      INTEGER NOT NULL DEFAULT 0,
  clock_set_at       INTEGER,
  home_score         INTEGER NOT NULL DEFAULT 0,
  away_score         INTEGER NOT NULL DEFAULT 0,
  final_type         TEXT,
  so_winner_team_id  INTEGER REFERENCES teams(id),
  attendance         INTEGER,
  officials          TEXT,
  notes              TEXT,
  star1_id           INTEGER REFERENCES players(id) ON DELETE SET NULL,
  star2_id           INTEGER REFERENCES players(id) ON DELETE SET NULL,
  star3_id           INTEGER REFERENCES players(id) ON DELETE SET NULL,
  updated_at         TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS games_season_date ON games(season_id, date);
CREATE INDEX IF NOT EXISTS games_home ON games(home_team_id);
CREATE INDEX IF NOT EXISTS games_away ON games(away_team_id);

-- type: goal | penalty | goalie (goalie change; player_id NULL = empty net)
CREATE TABLE IF NOT EXISTS game_events (
  id          INTEGER PRIMARY KEY,
  game_id     INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,
  team_id     INTEGER NOT NULL REFERENCES teams(id),
  period      INTEGER NOT NULL,
  elapsed     INTEGER NOT NULL DEFAULT 0,
  player_id   INTEGER REFERENCES players(id) ON DELETE SET NULL,
  assist1_id  INTEGER REFERENCES players(id) ON DELETE SET NULL,
  assist2_id  INTEGER REFERENCES players(id) ON DELETE SET NULL,
  strength    TEXT,
  pim         INTEGER,
  infraction  TEXT,
  note        TEXT,
  created_at  TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS events_game ON game_events(game_id);

-- Changes the scorekeeper console already sent, by the id the device gave each one. A change
-- sent again after a lost reply (even across a restart) is answered without saving it twice.
CREATE TABLE IF NOT EXISTS console_requests (
  game_id     INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  request_id  TEXT NOT NULL,
  event_id    INTEGER,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (game_id, request_id)
);

CREATE TABLE IF NOT EXISTS game_shots (
  game_id  INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  team_id  INTEGER NOT NULL REFERENCES teams(id),
  period   INTEGER NOT NULL,
  shots    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (game_id, team_id, period)
);

CREATE TABLE IF NOT EXISTS game_lineups (
  game_id    INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  team_id    INTEGER NOT NULL REFERENCES teams(id),
  player_id  INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  PRIMARY KEY (game_id, player_id)
);

CREATE TABLE IF NOT EXISTS news (
  id            INTEGER PRIMARY KEY,
  slug          TEXT NOT NULL UNIQUE,
  title         TEXT NOT NULL,
  summary       TEXT,
  body          TEXT,
  image_url     TEXT,
  team_id       INTEGER REFERENCES teams(id) ON DELETE CASCADE,
  author        TEXT,
  featured      INTEGER NOT NULL DEFAULT 0,
  published     INTEGER NOT NULL DEFAULT 1,
  published_at  TEXT NOT NULL,
  created_at    TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS news_pub ON news(published_at);

CREATE TABLE IF NOT EXISTS sponsors (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  url         TEXT,
  logo_url    TEXT,
  team_id     INTEGER REFERENCES teams(id) ON DELETE CASCADE,
  tier        TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS users (
  id             INTEGER PRIMARY KEY,
  email          TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name           TEXT,
  password_hash  TEXT NOT NULL,
  role           TEXT NOT NULL DEFAULT 'scorekeeper',   -- admin | team | scorekeeper (league staff) | fan
  team_id        INTEGER REFERENCES teams(id) ON DELETE SET NULL,
  created_at     TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sessions (
  token       TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  INTEGER NOT NULL
);

-- Links sent by email: confirm an address (verify) or choose a new password (reset). Only a hash of
-- each is kept, a link works once, and only for the address it was sent to.
CREATE TABLE IF NOT EXISTS user_tokens (
  token_hash  TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,              -- verify | reset
  email       TEXT NOT NULL,
  expires_at  INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS user_tokens_user ON user_tokens(user_id, kind);

-- Teams a fan follows
CREATE TABLE IF NOT EXISTS user_follows (
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  team_id  INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, team_id)
);
CREATE INDEX IF NOT EXISTS user_follows_team ON user_follows(team_id);

-- Emails the site sent. With no mail service set up they wait here (outbox), text included, for
-- the league office to read; once sent, the text isn't kept.
CREATE TABLE IF NOT EXISTS email_log (
  id          INTEGER PRIMARY KEY,
  to_addr     TEXT NOT NULL,
  subject     TEXT NOT NULL,
  kind        TEXT,
  status      TEXT NOT NULL,              -- sending | sent | failed | outbox
  error       TEXT,
  body_text   TEXT,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS email_log_time ON email_log(created_at);

-- Alerts on phones and computers (web push): one row per browser that turned them on. The address
-- is at the browser's push service; the two keys encrypt each alert for that browser alone.
CREATE TABLE IF NOT EXISTS push_subs (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint    TEXT NOT NULL UNIQUE,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  device      TEXT,                       -- "Chrome on Android", to tell a fan's devices apart
  created_at  INTEGER NOT NULL,
  last_ok_at  INTEGER,                    -- last alert the push service took
  fails       INTEGER NOT NULL DEFAULT 0, -- refusals in a row; the device is dropped after several
  last_error  TEXT                        -- what the push service said the last time it refused
);
CREATE INDEX IF NOT EXISTS push_subs_user ON push_subs(user_id);

-- Alerts sent (a goal, a final score, a trade to approve...): one row each, so none goes out
-- twice, with what happened to it. Kept 90 days.
CREATE TABLE IF NOT EXISTS alerts_sent (
  key         TEXT PRIMARY KEY,           -- 'goal:123', 'final:45', 'gameday:2026-12-05', ...
  kind        TEXT NOT NULL,
  title       TEXT,
  game_id     INTEGER,
  devices     INTEGER NOT NULL DEFAULT 0,
  delivered   INTEGER NOT NULL DEFAULT 0,
  failed      INTEGER NOT NULL DEFAULT 0,
  gone        INTEGER NOT NULL DEFAULT 0, -- devices whose alerts were turned off (removed)
  emails      INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS alerts_sent_time ON alerts_sent(created_at);

-- ---------------------------------------------------------------------------
-- Video: a camera at each rink sends its games to the video service (Cloudflare Stream), which
-- plays them live on the game pages and keeps each broadcast as a replay
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cameras (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,                     -- usually the rink: "Stonebridge Memorial Arena"
  provider    TEXT NOT NULL DEFAULT 'none',      -- cloudflare | demo (plays a sample) | none (not connected yet)
  input_id    TEXT,                              -- the video service's live input
  old_inputs  TEXT,                              -- its live inputs before a new stream key (space-separated)
  ingest      TEXT,                              -- JSON: where the camera sends its video (the stream key is secret)
  state       TEXT NOT NULL DEFAULT 'off',       -- on: sending video now | off
  state_at    INTEGER,
  checked_at  INTEGER,
  error       TEXT,                              -- the video service's last complaint
  created_at  INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS cameras_input ON cameras(provider, input_id);

-- Each broadcast the video service recorded, and the game it shows
CREATE TABLE IF NOT EXISTS videos (
  id          INTEGER PRIMARY KEY,
  provider    TEXT NOT NULL,
  video_id    TEXT NOT NULL,                     -- the video service's id for the recording
  camera_id   INTEGER REFERENCES cameras(id) ON DELETE SET NULL,
  game_id     INTEGER REFERENCES games(id) ON DELETE SET NULL,
  matched     TEXT,                              -- auto (by camera and time) | office (set by hand)
  status      TEXT NOT NULL,                     -- recording | processing | ready | error
  duration    INTEGER,                           -- seconds
  started_at  INTEGER,                           -- when the broadcast began (ms)
  ready_at    INTEGER,
  hidden      INTEGER NOT NULL DEFAULT 0,
  error       TEXT,
  created_at  INTEGER NOT NULL,
  UNIQUE (provider, video_id)
);
CREATE INDEX IF NOT EXISTS videos_game ON videos(game_id);
CREATE INDEX IF NOT EXISTS videos_camera ON videos(camera_id, started_at);
CREATE INDEX IF NOT EXISTS videos_started ON videos(started_at);

-- Video passes fans buy (from the payment service, Stripe) when game video needs a pass, or the
-- office gives: one game, a month of every game (renews until cancelled), or a season.
CREATE TABLE IF NOT EXISTS passes (
  id              INTEGER PRIMARY KEY,
  user_id         INTEGER REFERENCES users(id) ON DELETE SET NULL,   -- kept for the sales records when an account is deleted
  kind            TEXT NOT NULL,                     -- game | month | season
  game_id         INTEGER REFERENCES games(id) ON DELETE SET NULL,
  season_id       INTEGER REFERENCES seasons(id) ON DELETE SET NULL,
  status          TEXT NOT NULL,                     -- active | pending (payment on its way) | past_due (a renewal failed) | ended | refunded | failed
  source          TEXT NOT NULL,                     -- stripe | demo | office
  label           TEXT,                              -- what it was sold as: "Game pass: BRK at STB, Dec 5"
  amount          INTEGER NOT NULL DEFAULT 0,        -- cents paid (a month pass: each month)
  currency        TEXT,
  starts_at       INTEGER NOT NULL,
  ends_at         INTEGER,                           -- a month pass: the end of the month paid for
  renews          INTEGER NOT NULL DEFAULT 0,        -- a month pass that renews at ends_at
  checkout_id     TEXT UNIQUE,                       -- the payment service's checkout
  payment_id      TEXT,                              -- its payment (refunds)
  subscription_id TEXT,                              -- a month pass: its subscription
  note            TEXT,
  created_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  checked_at      INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS passes_user ON passes(user_id, status);
CREATE INDEX IF NOT EXISTS passes_sub ON passes(subscription_id);
CREATE INDEX IF NOT EXISTS passes_payment ON passes(payment_id);
CREATE INDEX IF NOT EXISTS passes_created ON passes(created_at);

-- Keys the site keeps for outside services (the video signing key, webhook secrets). Never shown on a page.
CREATE TABLE IF NOT EXISTS secrets (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- ---------------------------------------------------------------------------
-- Individual stats
-- ---------------------------------------------------------------------------
-- Skaters on the ice for each goal (drives plus/minus)
CREATE TABLE IF NOT EXISTS goal_onice (
  event_id   INTEGER NOT NULL REFERENCES game_events(id) ON DELETE CASCADE,
  team_id    INTEGER NOT NULL REFERENCES teams(id),
  player_id  INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  PRIMARY KEY (event_id, player_id)
);

-- Per-game individual numbers entered by the scorekeeper: shots on goal and time on ice (seconds)
CREATE TABLE IF NOT EXISTS game_player_stats (
  game_id    INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  player_id  INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  team_id    INTEGER NOT NULL REFERENCES teams(id),
  shots      INTEGER,
  toi        INTEGER,
  PRIMARY KEY (game_id, player_id)
);

-- ---------------------------------------------------------------------------
-- Player lists (protected list, affiliate list, any custom list)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS player_lists (
  id             INTEGER PRIMARY KEY,
  name           TEXT NOT NULL,
  slug           TEXT NOT NULL UNIQUE,
  description    TEXT,
  kind           TEXT NOT NULL DEFAULT 'custom',  -- protected | affiliate | custom
  max_size       INTEGER,                         -- per team; NULL = no limit
  exclusive      INTEGER NOT NULL DEFAULT 1,      -- a player can be on only one team's list
  public         INTEGER NOT NULL DEFAULT 0,      -- shown on the league website
  team_editable  INTEGER NOT NULL DEFAULT 1,      -- team managers manage their own entries
  locked         INTEGER NOT NULL DEFAULT 0,      -- frozen: only the league can change it
  sort_order     INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT DEFAULT CURRENT_TIMESTAMP
);

-- An entry is either a player already in the system (player_id) or an external player (name fields)
CREATE TABLE IF NOT EXISTS list_entries (
  id            INTEGER PRIMARY KEY,
  list_id       INTEGER NOT NULL REFERENCES player_lists(id) ON DELETE CASCADE,
  team_id       INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  player_id     INTEGER REFERENCES players(id) ON DELETE CASCADE,
  first_name    TEXT,
  last_name     TEXT,
  position      TEXT,
  birthdate     TEXT,
  hometown      TEXT,
  current_team  TEXT,
  notes         TEXT,
  added_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  added_at      TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS list_entries_list ON list_entries(list_id, team_id);
CREATE INDEX IF NOT EXISTS list_entries_player ON list_entries(player_id);

-- ---------------------------------------------------------------------------
-- Draft
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS drafts (
  id                INTEGER PRIMARY KEY,
  name              TEXT NOT NULL,
  slug              TEXT NOT NULL UNIQUE,
  season_id         INTEGER REFERENCES seasons(id) ON DELETE SET NULL,
  draft_date        TEXT,                              -- 'YYYY-MM-DD HH:MM' (league time)
  rounds            INTEGER NOT NULL DEFAULT 5,
  order_type        TEXT NOT NULL DEFAULT 'straight',  -- straight | snake
  pick_seconds      INTEGER,                           -- time per pick; NULL = untimed
  status            TEXT NOT NULL DEFAULT 'setup',     -- setup | live | paused | complete
  list_id           INTEGER REFERENCES player_lists(id) ON DELETE SET NULL,  -- drafted players are added here
  public            INTEGER NOT NULL DEFAULT 1,
  description       TEXT,
  clock_started_at  INTEGER,                           -- ms epoch when the current pick's clock started
  paused_remaining  INTEGER,                           -- seconds left on the clock when paused
  created_at        TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS draft_order (
  draft_id  INTEGER NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  team_id   INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  position  INTEGER NOT NULL,
  PRIMARY KEY (draft_id, team_id)
);

CREATE TABLE IF NOT EXISTS draft_prospects (
  id            INTEGER PRIMARY KEY,
  draft_id      INTEGER NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  player_id     INTEGER REFERENCES players(id) ON DELETE SET NULL,
  first_name    TEXT NOT NULL,
  last_name     TEXT NOT NULL,
  position      TEXT,
  shoots        TEXT,
  birthdate     TEXT,
  hometown      TEXT,
  current_team  TEXT,
  height        TEXT,
  weight        INTEGER,
  rank          INTEGER,
  notes         TEXT
);
CREATE INDEX IF NOT EXISTS draft_prospects_draft ON draft_prospects(draft_id);

CREATE TABLE IF NOT EXISTS draft_picks (
  id                INTEGER PRIMARY KEY,
  draft_id          INTEGER NOT NULL REFERENCES drafts(id) ON DELETE CASCADE,
  round             INTEGER NOT NULL,
  pick              INTEGER NOT NULL,
  overall           INTEGER NOT NULL,
  team_id           INTEGER NOT NULL REFERENCES teams(id),
  original_team_id  INTEGER NOT NULL REFERENCES teams(id),
  prospect_id       INTEGER REFERENCES draft_prospects(id) ON DELETE SET NULL,
  player_id         INTEGER REFERENCES players(id) ON DELETE SET NULL,
  entry_id          INTEGER REFERENCES list_entries(id) ON DELETE SET NULL,
  player_name       TEXT,
  position          TEXT,
  birthdate         TEXT,
  hometown          TEXT,
  current_team      TEXT,
  skipped           INTEGER NOT NULL DEFAULT 0,
  made_by           INTEGER REFERENCES users(id) ON DELETE SET NULL,
  made_at           TEXT,
  UNIQUE (draft_id, overall)
);
CREATE INDEX IF NOT EXISTS draft_picks_team ON draft_picks(team_id);

-- ---------------------------------------------------------------------------
-- Trades: every team involved accepts, then the league approves
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS trades (
  id                   INTEGER PRIMARY KEY,
  status               TEXT NOT NULL DEFAULT 'pending',  -- pending | league | approved | rejected | cancelled
  season_id            INTEGER REFERENCES seasons(id) ON DELETE SET NULL,
  proposed_by_team_id  INTEGER REFERENCES teams(id) ON DELETE SET NULL,
  created_by           INTEGER REFERENCES users(id) ON DELETE SET NULL,
  notes                TEXT,
  league_note          TEXT,
  decided_by           INTEGER REFERENCES users(id) ON DELETE SET NULL,
  decided_at           TEXT,
  created_at           TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS trade_teams (
  trade_id    INTEGER NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
  team_id     INTEGER NOT NULL REFERENCES teams(id),
  status      TEXT NOT NULL DEFAULT 'pending',  -- pending | accepted | rejected
  decided_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  decided_at  TEXT,
  PRIMARY KEY (trade_id, team_id)
);

CREATE TABLE IF NOT EXISTS trade_items (
  id            INTEGER PRIMARY KEY,
  trade_id      INTEGER NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
  from_team_id  INTEGER NOT NULL REFERENCES teams(id),
  to_team_id    INTEGER NOT NULL REFERENCES teams(id),
  kind          TEXT NOT NULL,   -- player | pick | list | other
  player_id     INTEGER REFERENCES players(id) ON DELETE SET NULL,
  pick_id       INTEGER REFERENCES draft_picks(id) ON DELETE SET NULL,
  entry_id      INTEGER REFERENCES list_entries(id) ON DELETE SET NULL,
  description   TEXT NOT NULL    -- snapshot, so the record survives later changes
);
CREATE INDEX IF NOT EXISTS trade_items_trade ON trade_items(trade_id);

-- ---------------------------------------------------------------------------
-- Discipline: suspensions for players and team staff
-- ---------------------------------------------------------------------------
-- kind: games (the team's next N league games after the incident), date (through end_date) or indefinite.
-- Games served are counted from the schedule; status records only the league's decisions.
CREATE TABLE IF NOT EXISTS suspensions (
  id             INTEGER PRIMARY KEY,
  season_id      INTEGER REFERENCES seasons(id) ON DELETE SET NULL,
  person_type    TEXT NOT NULL DEFAULT 'player',   -- player | staff
  player_id      INTEGER REFERENCES players(id) ON DELETE CASCADE,
  staff_id       INTEGER REFERENCES staff(id) ON DELETE SET NULL,
  person_name    TEXT NOT NULL,                    -- snapshot, so the record survives staff changes
  person_role    TEXT,                             -- staff role, e.g. Head Coach
  team_id        INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,  -- team the suspension started with
  game_id        INTEGER REFERENCES games(id) ON DELETE SET NULL,          -- incident game (not counted)
  event_id       INTEGER REFERENCES game_events(id) ON DELETE SET NULL,    -- the penalty that led to it
  infraction     TEXT NOT NULL,
  kind           TEXT NOT NULL DEFAULT 'games',    -- games | date | indefinite
  games          INTEGER,
  start_date     TEXT NOT NULL,
  end_date       TEXT,
  served_adjust  INTEGER NOT NULL DEFAULT 0,       -- games already served outside the league schedule
  status         TEXT NOT NULL DEFAULT 'active',   -- active | lifted | rescinded
  ended_at       INTEGER,                          -- ms epoch when lifted or rescinded
  end_note       TEXT,
  public         INTEGER NOT NULL DEFAULT 1,
  notes          TEXT,                             -- league/team only
  created_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at     TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS suspensions_player ON suspensions(player_id);
CREATE INDEX IF NOT EXISTS suspensions_team ON suspensions(team_id);

-- A traded player's suspension follows him: from from_date it is served with the new team's games.
CREATE TABLE IF NOT EXISTS suspension_moves (
  suspension_id  INTEGER NOT NULL REFERENCES suspensions(id) ON DELETE CASCADE,
  team_id        INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  from_date      TEXT NOT NULL,
  PRIMARY KEY (suspension_id, from_date)
);

-- Penalties the league looked at and decided needed no suspension
CREATE TABLE IF NOT EXISTS penalty_reviews (
  event_id    INTEGER PRIMARY KEY REFERENCES game_events(id) ON DELETE CASCADE,
  decided_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  decided_at  TEXT DEFAULT CURRENT_TIMESTAMP,
  note        TEXT
);

-- Penalty lengths the scorekeeper picks from (minor, major, misconduct...).
-- power_play: the other team gets a power play. review: goes to the league's suspension review list.
CREATE TABLE IF NOT EXISTS penalty_classes (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  minutes     INTEGER NOT NULL,
  power_play  INTEGER NOT NULL DEFAULT 1,
  review      INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1
);

-- Infractions (tripping, hooking...) with the length they usually get
CREATE TABLE IF NOT EXISTS penalty_types (
  id        INTEGER PRIMARY KEY,
  name      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  class_id  INTEGER REFERENCES penalty_classes(id) ON DELETE SET NULL,
  review    INTEGER NOT NULL DEFAULT 0,
  active    INTEGER NOT NULL DEFAULT 1
);

-- Playoffs: one row per season once the league starts them, with the format used
CREATE TABLE IF NOT EXISTS playoffs (
  season_id   INTEGER PRIMARY KEY REFERENCES seasons(id) ON DELETE CASCADE,
  format      TEXT NOT NULL,
  created_at  TEXT DEFAULT CURRENT_TIMESTAMP
);

-- The teams that made it, with their seed inside their bracket and their overall rank
CREATE TABLE IF NOT EXISTS playoff_teams (
  season_id   INTEGER NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  team_id     INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  seed        INTEGER NOT NULL,
  group_name  TEXT,
  rank        INTEGER NOT NULL,
  how         TEXT,
  PRIMARY KEY (season_id, team_id)
);

-- One row per series. low_team_id NULL = the high seed has a bye.
CREATE TABLE IF NOT EXISTS playoff_series (
  id            INTEGER PRIMARY KEY,
  season_id     INTEGER NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  round         INTEGER NOT NULL,
  slot          INTEGER NOT NULL,
  round_name    TEXT NOT NULL,
  group_name    TEXT,
  best_of       INTEGER NOT NULL DEFAULT 7,
  high_team_id  INTEGER REFERENCES teams(id),
  low_team_id   INTEGER REFERENCES teams(id),
  created_at    TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (season_id, round, slot)
);

-- Each team's home dates for a season (the ice it has booked). The schedule generator picks an
-- opponent for each one; an opponent set here is kept.
CREATE TABLE IF NOT EXISTS home_dates (
  id           INTEGER PRIMARY KEY,
  season_id    INTEGER NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  team_id      INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  date         TEXT NOT NULL,
  time         TEXT,
  venue        TEXT,
  opponent_id  INTEGER REFERENCES teams(id) ON DELETE SET NULL,
  notes        TEXT,
  created_at   TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (season_id, team_id, date)
);
CREATE INDEX IF NOT EXISTS home_dates_season ON home_dates(season_id, date);

-- Roster moves for the Transactions page: players added, called up as affiliates, released or moved
-- between teams (trades are listed from the trades tables).
CREATE TABLE IF NOT EXISTS roster_moves (
  id            INTEGER PRIMARY KEY,
  season_id     INTEGER NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  team_id       INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  player_id     INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL,              -- added | ap | released | moved
  other_team_id INTEGER REFERENCES teams(id) ON DELETE SET NULL,   -- moved: the team they came from
  date          TEXT NOT NULL,              -- the league's date
  created_at    INTEGER NOT NULL,
  created_by    INTEGER
);
CREATE INDEX IF NOT EXISTS roster_moves_season ON roster_moves(season_id, date);
CREATE INDEX IF NOT EXISTS roster_moves_player ON roster_moves(player_id);

-- Waivers (waivers.js): a player a team releases from a protected list who fits the league's waiver
-- rule (where they're from, how old they are) stays on the list, on waivers, for a number of business
-- days. Other teams claim the player in that time; the league approves one claim (the rights go to
-- that team) or none (the player is released). Who the player is, is kept here too: the list entry is
-- gone once the player is released.
CREATE TABLE IF NOT EXISTS waivers (
  id           INTEGER PRIMARY KEY,
  entry_id     INTEGER REFERENCES list_entries(id) ON DELETE SET NULL,   -- the player's list entry, while there is one
  list_id      INTEGER REFERENCES player_lists(id) ON DELETE SET NULL,
  team_id      INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,  -- the team that released the player
  season_id    INTEGER REFERENCES seasons(id) ON DELETE SET NULL,
  player_id    INTEGER REFERENCES players(id) ON DELETE SET NULL,
  first_name   TEXT NOT NULL,
  last_name    TEXT NOT NULL,
  position     TEXT,
  birthdate    TEXT,
  hometown     TEXT,
  reason       TEXT,                          -- why the rule applies: "From Ontario, age 17"
  placed_at    INTEGER NOT NULL,              -- ms
  placed_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  clears_at    INTEGER NOT NULL,              -- ms: claims close (the end of the last business day)
  status       TEXT NOT NULL DEFAULT 'on',    -- on | decide (claims close, the league decides) | claimed | cleared (released) | cancelled
  claim_id     INTEGER,                       -- the claim the league approved
  ended_at     INTEGER,
  ended_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  note         TEXT                           -- the league's note: why the waivers were cancelled or ended early
);
CREATE INDEX IF NOT EXISTS waivers_status ON waivers(status, clears_at);
CREATE INDEX IF NOT EXISTS waivers_entry ON waivers(entry_id);
CREATE INDEX IF NOT EXISTS waivers_placed ON waivers(placed_at);

CREATE TABLE IF NOT EXISTS waiver_claims (
  id           INTEGER PRIMARY KEY,
  waiver_id    INTEGER NOT NULL REFERENCES waivers(id) ON DELETE CASCADE,
  team_id      INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  status       TEXT NOT NULL DEFAULT 'pending',   -- pending | approved | rejected | withdrawn | closed (another claim won, or the waivers ended)
  note         TEXT,                              -- the team's note to the league
  created_at   INTEGER NOT NULL,
  created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  decided_at   INTEGER,
  decided_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  league_note  TEXT,
  UNIQUE (waiver_id, team_id)
);

-- ---------------------------------------------------------------------------
-- Officials: referees and linesmen, the crew working each game, the signed game sheet,
-- and the reports officials write about incidents
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS officials (
  id          INTEGER PRIMARY KEY,
  first_name  TEXT NOT NULL,
  last_name   TEXT NOT NULL,
  role        TEXT NOT NULL DEFAULT 'referee',   -- referee | linesman: what they usually work
  number      TEXT,                              -- sweater number
  email       TEXT,
  phone       TEXT,
  level       TEXT,                              -- certification level
  notes       TEXT,                              -- league office only
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL
);

-- The crew assigned to a game
CREATE TABLE IF NOT EXISTS game_officials (
  game_id      INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  official_id  INTEGER NOT NULL REFERENCES officials(id) ON DELETE CASCADE,
  role         TEXT NOT NULL,                    -- referee | linesman, in this game
  slot         INTEGER NOT NULL DEFAULT 0,       -- order within the role
  PRIMARY KEY (game_id, official_id)
);
CREATE INDEX IF NOT EXISTS game_officials_official ON game_officials(official_id);

-- The game sheet signed at the end of a game by a coach of each team and by the referee. The
-- referee's signature makes the result official (games.official_at).
CREATE TABLE IF NOT EXISTS game_signoffs (
  game_id      INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  side         TEXT NOT NULL,                    -- away | home | referee
  name         TEXT NOT NULL,
  title        TEXT,                             -- Head Coach, Referee...
  official_id  INTEGER REFERENCES officials(id) ON DELETE SET NULL,
  staff_id     INTEGER REFERENCES staff(id) ON DELETE SET NULL,
  signature    TEXT,                             -- drawn on the screen, as SVG path data; empty: a typed name
  signed_at    INTEGER NOT NULL,
  user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,   -- the account the console was signed in with
  PRIMARY KEY (game_id, side)
);

-- What an official reports about a game (a fight, abuse of an official, an injury...). It waits in
-- the league's discipline review until the league suspends someone for it or decides not to.
CREATE TABLE IF NOT EXISTS incident_reports (
  id             INTEGER PRIMARY KEY,
  game_id        INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  event_id       INTEGER REFERENCES game_events(id) ON DELETE SET NULL,   -- the penalty it is about
  team_id        INTEGER REFERENCES teams(id) ON DELETE SET NULL,
  player_id      INTEGER REFERENCES players(id) ON DELETE SET NULL,
  staff_id       INTEGER REFERENCES staff(id) ON DELETE SET NULL,
  person_name    TEXT,                           -- who it is about, as written then
  kind           TEXT NOT NULL,
  body           TEXT NOT NULL,
  reporter       TEXT NOT NULL,                  -- the official who wrote it
  official_id    INTEGER REFERENCES officials(id) ON DELETE SET NULL,
  status         TEXT NOT NULL DEFAULT 'open',   -- open | closed
  decision       TEXT,                           -- suspension | none
  suspension_id  INTEGER REFERENCES suspensions(id) ON DELETE SET NULL,
  decision_note  TEXT,
  decided_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  decided_at     INTEGER,
  created_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,   -- the account it was sent from
  created_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS incident_reports_game ON incident_reports(game_id);
CREATE INDEX IF NOT EXISTS incident_reports_status ON incident_reports(status);

-- The news story the site wrote about a game once it was final (recap.js). The site keeps the story
-- right when the game sheet changes, as long as it is as the site wrote it (hash); news_id is empty
-- once the office has deleted the story, so the site doesn't write it again on its own.
CREATE TABLE IF NOT EXISTS recaps (
  game_id     INTEGER PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,
  news_id     INTEGER REFERENCES news(id) ON DELETE SET NULL,
  hash        TEXT NOT NULL,                 -- the story as the site last wrote it
  facts       TEXT NOT NULL,                 -- the game sheet it was written from
  writer      TEXT NOT NULL DEFAULT 'template',   -- template (the site's own sentences) | claude
  note        TEXT,                          -- why Claude didn't write it, when it was asked to
  made_at     INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS recaps_news ON recaps(news_id);

-- Season awards (awards.js). An award the stats decide (auto: the scoring champion, the league
-- champion...) fills itself in; the league office names the winners of the others. A winner the
-- office names for an award the stats decide takes the stats' place that season.
CREATE TABLE IF NOT EXISTS award_types (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL,
  description  TEXT,
  auto         TEXT,                             -- what the stats decide it by (awards.js AUTO); empty: the office names the winner
  winner       TEXT NOT NULL DEFAULT 'player',   -- player | team | person (a coach, official or volunteer)
  sort_order   INTEGER NOT NULL DEFAULT 0,
  active       INTEGER NOT NULL DEFAULT 1,       -- 0: not given any more (past winners stay)
  created_at   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS awards (
  id             INTEGER PRIMARY KEY,
  season_id      INTEGER NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  award_type_id  INTEGER NOT NULL REFERENCES award_types(id) ON DELETE CASCADE,
  player_id      INTEGER REFERENCES players(id) ON DELETE CASCADE,
  team_id        INTEGER REFERENCES teams(id) ON DELETE SET NULL,
  person_name    TEXT,                           -- someone who isn't a player (award_types.winner 'person')
  note           TEXT,                           -- "42 goals, 81 points", or why
  created_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS awards_season ON awards(season_id);
CREATE INDEX IF NOT EXISTS awards_player ON awards(player_id);

-- Change history (history.js): who changed a score, a roster, a suspension (and the rest of the
-- league's data), and when. The database writes these rows itself, from triggers, for every change
-- a signed-in league office user makes; nothing else writes here and nothing changes them.
CREATE TABLE IF NOT EXISTS changes (
  id         INTEGER PRIMARY KEY,
  at         INTEGER NOT NULL,                                  -- when (ms)
  grp        INTEGER,                                           -- the first change of the same save: one save's changes share it
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  who        TEXT,                                              -- their name then (kept when the account is gone)
  role       TEXT,
  via        TEXT,                                              -- the page that saved it: "POST /admin/games/12"
  tbl        TEXT NOT NULL,                                     -- the table: games, game_events, roster, suspensions...
  op         TEXT NOT NULL,                                     -- add | change | delete
  row_id     INTEGER,
  game_id    INTEGER,                                           -- what it's about, to find it again (no links: the
  player_id  INTEGER,                                           -- history outlives a deleted game or player)
  team_id    INTEGER,
  season_id  INTEGER,
  old        TEXT,                                              -- JSON: the values before (a change: only those that changed)
  new        TEXT                                               -- JSON: the values after
);
CREATE INDEX IF NOT EXISTS changes_grp ON changes(grp);
CREATE INDEX IF NOT EXISTS changes_game ON changes(game_id) WHERE game_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS changes_player ON changes(player_id) WHERE player_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS changes_team ON changes(team_id) WHERE team_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS changes_row ON changes(tbl, row_id);
CREATE INDEX IF NOT EXISTS changes_user ON changes(user_id);
