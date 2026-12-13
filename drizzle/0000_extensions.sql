-- Extensions the schema relies on. Both ship with PostgreSQL (contrib) and are available on Railway.
-- pg_trgm: fast "name contains" search for players. pgcrypto: gen_random_uuid() and digests.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS pgcrypto;
