# Deploying Sportnex on Railway

Sportnex runs as one Docker service on Railway, next to a **PostgreSQL** database and a
**Railway Bucket** (S3-compatible object storage, like Cloudflare R2) for logos, photos and news
images. Everything else (email, payments, video) is optional and switched on by adding keys.

```
┌──────────── Railway project ────────────────────────────────────────────┐
│                                                                          │
│   sportnex (web)   ──private network──►  Postgres                        │
│   Dockerfile, /api/health                 data, jobs (pg-boss), live bus │
│        │                                                                 │
│        └──────── S3 API ──────────────►  Bucket                          │
│                                          logos, photos, media            │
│   sportnex-worker (optional, same repo, RUN_WORKER=true)                 │
└──────────────────────────────────────────────────────────────────────────┘
```

## 1. Create the project

1. In Railway, create a project and add **PostgreSQL** (New → Database → PostgreSQL).
2. Add a **Bucket** (New → Bucket). Pick its region; it can't be changed later.
3. Add a service from this GitHub repository and choose the branch to deploy (`V2`).
   `railway.json` tells Railway to build with the `Dockerfile` and to check `/api/health`
   before a deployment takes traffic.
4. Generate a domain for the service (Settings → Networking) with target port **3000**, the port
   the image listens on.

Set the variables (§2) before the first deployment, or redeploy once they are in.

## 2. Variables on the web service

| Variable | Value | Notes |
| --- | --- | --- |
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` | The private network address. No TLS is needed there; the public proxy address (`*.proxy.rlwy.net`) gets TLS automatically. Override with `DATABASE_SSL=disable\|require\|verify`. |
| `S3_BUCKET` | `${{sportnex-files.BUCKET}}` | References to the Bucket's own variables (the Bucket here is named `sportnex-files`; use your Bucket's name), so the service always has its current keys. |
| `S3_ACCESS_KEY_ID` | `${{sportnex-files.ACCESS_KEY_ID}}` | |
| `S3_SECRET_ACCESS_KEY` | `${{sportnex-files.SECRET_ACCESS_KEY}}` | |
| `S3_ENDPOINT` | `${{sportnex-files.ENDPOINT}}` | New Buckets answer at `https://t3.storageapi.dev` with virtual-host addresses (`<bucket>.t3.storageapi.dev`), which is what Sportnex uses unless `S3_FORCE_PATH_STYLE=true`. |
| `S3_REGION` | `${{sportnex-files.REGION}}` | Railway's plain names (`BUCKET`, `ACCESS_KEY_ID`, …) and the `AWS_*` names work too. |
| `APP_URL` | `https://hockey.example.com` | The platform's address, used in emails and payment pages. Defaults to the service's Railway domain. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | your email, a long password | Creates the platform owner on first start. Without them the deploy log prints a one-time `/setup?code=…` link instead. Remove them after the first start. |
| `BASE_DOMAIN` | `hockey.example.com` | Optional. Gives every league `<slug>.hockey.example.com` (see §5). |

The image listens on `PORT` (3000 unless set). Railway provides `RAILWAY_PUBLIC_DOMAIN`, which
`APP_URL` falls back to; nothing else is required. Every variable is listed in
[`.env.example`](../.env.example).

### Optional services

| What | Variables | Then |
| --- | --- | --- |
| Payments (Stripe) | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | In Stripe, add a webhook endpoint `https://<APP_URL>/api/stripe/webhook` (events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`, `charge.refunded`). Use test keys first: the console shows the mode. The same webhook serves fans' packages and league plans. |
| Email (Resend) | `RESEND_API_KEY`, `MAIL_FROM` | Verify the sending domain in Resend. Until then, mail waits in Platform console → Email. |
| Video (Cloudflare Stream) | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_STREAM_TOKEN` (an API token with Stream edit rights) | Sportnex sets up Stream's webhook (`/api/video/webhook`) and a playback signing key itself; use **Recheck** under Cameras & video after adding the keys. League offices then connect cameras there. |
| Recaps written by Claude | `ANTHROPIC_API_KEY` | Leagues choose the writer under Rules & standings. |
| Automatic social posts | `ENCRYPTION_KEY` (32 bytes as base64 or hex, e.g. `openssl rand -base64 32`), then `META_APP_ID` + `META_APP_SECRET` (Facebook and Instagram) and/or `X_CLIENT_ID` + `X_CLIENT_SECRET` (X) | The account tokens kept in the database are sealed with `ENCRYPTION_KEY` (without it, a key is made and kept in the database; tokens sealed with that one still open after you set yours). Once set, keep it: tokens sealed with it can't be opened without it. In the Meta app (Facebook Login for Business), add the redirect `https://<APP_URL>/office/_/social/callback/meta`; in the X app (OAuth 2.0, confidential client, read and write), add `https://<APP_URL>/office/_/social/callback/x`. Leagues then connect their accounts under Social media. A webhook (Zapier, Make, Discord, Slack) needs no keys. |
| Spiideo cameras | none | Spiideo pushes its broadcast into the camera's Cloudflare Stream live input (RTMP or SRT), like any encoder, so Cloudflare Stream must be set up. Sportnex never calls Spiideo; the camera's Spiideo setup card lists the steps in Spiideo Play. |

Without Stripe keys outside production (or with `DEMO_DATA=true`), checkout runs in demo mode and no
money moves. Never set `DEMO_DATA` on a real platform: it loads three fictional leagues into an
empty database, with demo accounts that anyone could sign in to.

To show the platform with a demo league instead, set `DEMO_LEAGUE=gljhl` (or `pswl`, `coastal-u15`;
commas between). The next start loads that league if no league uses its slug yet: a season under way,
the schedule into the spring, free video, a free plan, and games the demo simulator plays live at their
times. It adds no accounts and nothing for sale, and it is never loaded twice, so the variable can
stay. The log says `[demo-league] … loaded at /gljhl`.

## 3. First start

On start the service migrates the database (`MIGRATE_ON_START`, on by default; an advisory lock
lets several instances start at once), creates the owner account, and starts the live-update
listener and the job runner. Watch the deploy log for `[boot] ready`.

Then sign in at `/login` with the owner account and open the **Platform console** (`/admin`):

1. **Leagues → New league** for each league (slug, name, abbreviation, time zone, colours).
2. Add each league's administrators by email; they get an invitation.
3. **Packages** → create what you sell (one league, several, or all), with monthly, yearly or
   one-time prices, and set them active.

## 4. Scaling

One service does everything by default. To run more web instances, add a second service from the
same repository named `sportnex-worker` with `RUN_WORKER=true` and no public domain, and set
`RUN_WORKER=false` on the web service before raising its replicas. Live updates reach every
instance through PostgreSQL `LISTEN/NOTIFY`, and jobs run once whichever instance picks them up.

Files never live on the service's disk once a Bucket is configured, so instances are
interchangeable. Without a Bucket, files go to `DATA_DIR` (`/app/data` in the image): attach a
Railway volume there or uploads disappear on the next deploy.

`MEDIA_DELIVERY=stream` (default) serves files through the app with year-long cache headers, so a
CDN or the browser keeps them; `redirect` sends visitors to short-lived presigned Bucket links
instead.

## 5. League addresses

Every league is always at `https://<APP_URL>/<slug>`. Two more options:

- **Subdomains**: set `BASE_DOMAIN=hockey.example.com`, create a wildcard DNS record
  `*.hockey.example.com` pointing at the service, and add the wildcard as a custom domain on the
  service. Sign-in is shared across subdomains.
- **A league's own domain** (`www.myleague.ca`): add it to the service's custom domains in Railway,
  create the CNAME record Railway shows, then add the domain in the league office under
  League settings → Domains. Sign-in, checkout and the office stay on the platform's address;
  league pages link there.

## 6. Moving a V1 league

See [MIGRATING-FROM-V1.md](MIGRATING-FROM-V1.md): download the V1 database and uploads, then
run `npm run import:v1` against the Railway database.

## 7. Backups and operations

- Postgres: enable Railway's database backups for the Postgres service.
- The health check (`/api/health`) answers 503 when the database is unreachable.
- The Platform console's **System** page shows storage, database, live connections and job
  queues.

## References

- Railway Storage Buckets: https://docs.railway.com/storage-buckets
- Buckets guide (uploads, serving files): https://docs.railway.com/guides/storage-buckets-guide
- `railway bucket` CLI (credentials, presets): https://docs.railway.com/cli/bucket
- Config as code (`railway.json`): https://docs.railway.com/reference/config-as-code
