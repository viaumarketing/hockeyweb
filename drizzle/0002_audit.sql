-- Change history. Every insert, update and delete on the league's data, made inside withActor()
-- (src/db/actor.ts sets hw.actor_* for the transaction), is written to audit_log by these
-- triggers. Changes the platform makes by itself (no actor) are not recorded. For an update, only
-- the columns that changed are kept. Secrets are never kept.
CREATE OR REPLACE FUNCTION hw_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  actor text := current_setting('hw.actor_id', true);
  o jsonb;
  n jsonb;
  r jsonb;
  d_old jsonb := '{}'::jsonb;
  d_new jsonb := '{}'::jsonb;
  k text;
  noise text[] := ARRAY['updated_at', 'version', 'search_name'];
  gid int;
  gstatus text;
BEGIN
  IF actor IS NULL OR actor = '' THEN
    RETURN NULL;
  END IF;

  IF TG_TABLE_NAME = 'games' THEN
    -- the clock running and the period changing during a game are not history
    noise := noise || ARRAY['clock_remaining_ms', 'clock_running', 'clock_started_at', 'period', 'intermission'];
  ELSIF TG_TABLE_NAME = 'users' THEN
    noise := noise || ARRAY['last_login_at', 'totp_last_step', 'stripe_customer_id', 'stripe_mode'];
  END IF;

  IF TG_OP = 'INSERT' THEN
    n := to_jsonb(NEW); r := n;
  ELSIF TG_OP = 'DELETE' THEN
    o := to_jsonb(OLD); r := o;
  ELSE
    o := to_jsonb(OLD); n := to_jsonb(NEW); r := n;
    FOR k IN SELECT jsonb_object_keys(n) LOOP
      CONTINUE WHEN k = ANY (noise);
      IF (o -> k) IS DISTINCT FROM (n -> k) THEN
        d_old := d_old || jsonb_build_object(k, o -> k);
        d_new := d_new || jsonb_build_object(k, n -> k);
      END IF;
    END LOOP;
    IF d_new = '{}'::jsonb THEN
      RETURN NULL;
    END IF;
    o := d_old; n := d_new;
  END IF;

  -- shots, lineups and player numbers of a game still being played are entered by the second; once
  -- the game is final, changes to them are history
  IF TG_TABLE_NAME IN ('game_shots', 'game_lineups', 'game_player_stats') THEN
    gid := (r ->> 'game_id')::int;
    SELECT status INTO gstatus FROM games WHERE id = gid;
    IF gstatus IS DISTINCT FROM 'final' THEN
      RETURN NULL;
    END IF;
  END IF;

  IF TG_TABLE_NAME = 'users' THEN
    IF o ? 'password_hash' OR n ? 'password_hash' THEN
      n := coalesce(n, '{}'::jsonb) || '{"password": "changed"}'::jsonb;
    END IF;
    o := o - 'password_hash' - 'totp_secret' - 'totp_backup_codes' - 'totp_pending';
    n := n - 'password_hash' - 'totp_secret' - 'totp_backup_codes' - 'totp_pending';
  ELSIF TG_TABLE_NAME = 'cameras' THEN
    o := o - 'ingest';
    n := n - 'ingest';
  END IF;

  INSERT INTO audit_log (tx_id, user_id, actor_name, actor_role, via, ip, league_id, table_name, row_id, op,
                         game_id, player_id, team_id, season_id, old_data, new_data)
  VALUES (
    txid_current(),
    nullif(actor, '')::int,
    nullif(current_setting('hw.actor_name', true), ''),
    nullif(current_setting('hw.actor_role', true), ''),
    nullif(current_setting('hw.via', true), ''),
    nullif(current_setting('hw.ip', true), ''),
    CASE WHEN TG_TABLE_NAME = 'leagues' THEN (r ->> 'id')::int
         ELSE coalesce((r ->> 'league_id')::int, nullif(current_setting('hw.league_id', true), '')::int) END,
    TG_TABLE_NAME,
    coalesce(r ->> 'id', r ->> 'domain', r ->> 'key',
             concat_ws(':', r ->> 'package_id', r ->> 'event_id', r ->> 'game_id', r ->> 'season_id',
                       r ->> 'team_id', r ->> 'player_id', r ->> 'league_id', r ->> 'period')),
    lower(TG_OP),
    CASE WHEN TG_TABLE_NAME = 'games' THEN (r ->> 'id')::int ELSE (r ->> 'game_id')::int END,
    CASE WHEN TG_TABLE_NAME = 'players' THEN (r ->> 'id')::int ELSE (r ->> 'player_id')::int END,
    CASE WHEN TG_TABLE_NAME = 'teams' THEN (r ->> 'id')::int ELSE (r ->> 'team_id')::int END,
    CASE WHEN TG_TABLE_NAME = 'seasons' THEN (r ->> 'id')::int ELSE (r ->> 'season_id')::int END,
    o,
    n
  );
  RETURN NULL;
END
$$;
--> statement-breakpoint
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'users', 'leagues', 'league_members', 'league_domains', 'seasons', 'divisions', 'season_teams', 'venues',
    'teams', 'staff', 'players', 'roster_entries', 'roster_moves', 'games', 'game_events', 'goal_on_ice',
    'game_shots', 'game_lineups', 'game_player_stats', 'penalty_classes', 'penalty_types', 'news', 'sponsors',
    'playoff_teams', 'playoff_series', 'home_dates', 'suspensions', 'penalty_reviews', 'officials',
    'game_officials', 'game_signoffs', 'incident_reports', 'awards', 'award_types', 'player_lists',
    'list_entries', 'drafts', 'draft_picks', 'trades', 'trade_items', 'waivers', 'waiver_claims',
    'packages', 'package_leagues', 'package_prices', 'purchases', 'promo_codes', 'cameras', 'videos'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS hw_audit ON %I', t);
    EXECUTE format('CREATE TRIGGER hw_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION hw_audit()', t);
  END LOOP;
END
$$;
