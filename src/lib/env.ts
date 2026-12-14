// Server configuration, read from environment variables once. Railway sets these on the service
// (see docs/DEPLOY-RAILWAY.md). Every optional service (email, payments, video, storage, Claude)
// has a working fallback, so the platform runs with nothing but DATABASE_URL.

function first(...names: string[]): string | undefined {
  for (const n of names) {
    const v = process.env[n];
    if (v != null && String(v).trim() !== '') return String(v).trim();
  }
  return undefined;
}

const truthy = (v: string | undefined, dflt = false) => (v == null ? dflt : /^(1|true|yes|on)$/i.test(v));

function appUrl(): string {
  const explicit = first('APP_URL', 'PUBLIC_URL', 'SITE_URL');
  if (explicit) return explicit.replace(/\/+$/, '');
  const railway = first('RAILWAY_PUBLIC_DOMAIN');
  if (railway) return `https://${railway}`;
  return `http://localhost:${process.env.PORT || 3000}`;
}

export const env = {
  get databaseUrl() {
    return first('DATABASE_URL', 'DATABASE_PRIVATE_URL', 'POSTGRES_URL') || 'postgres://postgres:postgres@localhost:5432/hockeyweb';
  },
  get databasePoolMax() {
    return Number(first('DATABASE_POOL_MAX')) || 10;
  },
  /** The platform's own address: links in emails, Stripe return pages, webhooks. Never taken from a request. */
  get appUrl() {
    return appUrl();
  },
  /** Leagues get <slug>.<BASE_DOMAIN> when set (needs a wildcard DNS record). */
  get baseDomain() {
    return first('BASE_DOMAIN')?.toLowerCase().replace(/^\.+/, '');
  },
  get platformName() {
    return first('PLATFORM_NAME') || 'Sportnex';
  },
  get nodeEnv() {
    return process.env.NODE_ENV || 'development';
  },
  get isProd() {
    return process.env.NODE_ENV === 'production';
  },
  get isTest() {
    return process.env.NODE_ENV === 'test' || !!process.env.VITEST;
  },
  // ---- storage (Railway Buckets, or any S3-compatible store) ----
  get s3() {
    const bucket = first('S3_BUCKET', 'BUCKET', 'BUCKET_NAME', 'AWS_S3_BUCKET_NAME', 'AWS_BUCKET');
    const accessKeyId = first('S3_ACCESS_KEY_ID', 'ACCESS_KEY_ID', 'AWS_ACCESS_KEY_ID');
    const secretAccessKey = first('S3_SECRET_ACCESS_KEY', 'SECRET_ACCESS_KEY', 'AWS_SECRET_ACCESS_KEY');
    if (!bucket || !accessKeyId || !secretAccessKey) return null;
    return {
      bucket,
      accessKeyId,
      secretAccessKey,
      endpoint: first('S3_ENDPOINT', 'ENDPOINT', 'AWS_ENDPOINT_URL_S3', 'AWS_ENDPOINT_URL') || 'https://storage.railway.app',
      region: first('S3_REGION', 'REGION', 'AWS_REGION', 'AWS_DEFAULT_REGION') || 'auto',
      // Railway's AWS SDK preset sets AWS_S3_URL_STYLE=virtual; some clients use path-style
      forcePathStyle: truthy(first('S3_FORCE_PATH_STYLE')) || /^path$/i.test(first('AWS_S3_URL_STYLE', 'AWS_S3_ADDRESSING_STYLE') || ''),
    };
  },
  /** stream: files go through the app (cacheable, default) | redirect: to a presigned bucket link */
  get mediaDelivery(): 'stream' | 'redirect' {
    return first('MEDIA_DELIVERY') === 'redirect' ? 'redirect' : 'stream';
  },
  get dataDir() {
    return first('DATA_DIR') || './data';
  },
  // ---- services ----
  get stripeSecretKey() {
    return first('STRIPE_SECRET_KEY');
  },
  get stripeWebhookSecret() {
    return first('STRIPE_WEBHOOK_SECRET');
  },
  get stripeApiBase() {
    return first('STRIPE_API_BASE');
  },
  get resendApiKey() {
    return first('RESEND_API_KEY');
  },
  get resendApiUrl() {
    return first('RESEND_API_URL') || 'https://api.resend.com/emails';
  },
  get mailFrom() {
    return first('MAIL_FROM');
  },
  /** the wait between two messages sent to Resend (its limit is 2 a second); 550 ms unless set */
  get mailGapMs() {
    const n = Number(first('MAIL_GAP_MS'));
    return Number.isFinite(n) && n >= 0 ? Math.min(n, 60_000) : 550;
  },
  get cloudflareAccountId() {
    return first('CLOUDFLARE_ACCOUNT_ID');
  },
  get cloudflareStreamToken() {
    return first('CLOUDFLARE_STREAM_TOKEN', 'CLOUDFLARE_API_TOKEN');
  },
  get cloudflareApiBase() {
    return first('CLOUDFLARE_API_BASE') || 'https://api.cloudflare.com/client/v4';
  },
  get anthropicApiKey() {
    return first('ANTHROPIC_API_KEY');
  },
  // ---- social media (src/lib/social): leagues connect their accounts for automatic posts ----
  /** A Meta app with Facebook Login: Facebook Pages and the Instagram professional accounts linked to them */
  get metaAppId() {
    return first('META_APP_ID');
  },
  get metaAppSecret() {
    return first('META_APP_SECRET');
  },
  /** An X app (OAuth 2.0 with PKCE, as a confidential client) */
  get xClientId() {
    return first('X_CLIENT_ID');
  },
  get xClientSecret() {
    return first('X_CLIENT_SECRET');
  },
  /** Seals the tokens kept in the database (src/lib/crypto/seal.ts): 32 bytes as base64 or hex; one is made and kept when unset */
  get encryptionKey() {
    return first('ENCRYPTION_KEY');
  },
  // ---- first start ----
  get adminEmail() {
    return first('ADMIN_EMAIL')?.toLowerCase();
  },
  get adminPassword() {
    return first('ADMIN_PASSWORD');
  },
  get demoData() {
    return truthy(first('DEMO_DATA'), false);
  },
  /** DEMO_LEAGUE: public demo leagues to load at start, by slug (gljhl, pswl, coastal-u15; commas between) */
  get demoLeagues(): string[] {
    return (first('DEMO_LEAGUE') || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
  },
  get runWorker() {
    return truthy(first('RUN_WORKER'), true);
  },
  get migrateOnStart() {
    return truthy(first('MIGRATE_ON_START'), true);
  },
  get liveMaxClients() {
    return Number(first('LIVE_MAX_CLIENTS')) || 5000;
  },
  get trustProxyHops() {
    const n = Number.parseInt(first('TRUST_PROXY_HOPS') || '', 10);
    return Number.isInteger(n) && n >= 0 ? n : 1;
  },
};

export type Env = typeof env;
