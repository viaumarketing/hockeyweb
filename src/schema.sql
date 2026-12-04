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
  role           TEXT NOT NULL DEFAULT 'scorekeeper',
  team_id        INTEGER REFERENCES teams(id) ON DELETE SET NULL,
  created_at     TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sessions (
  token       TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  INTEGER NOT NULL
);
