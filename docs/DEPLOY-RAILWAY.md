# Deploying HockeyWeb V2 on Railway

HockeyWeb runs as one Docker service on Railway, next to a **PostgreSQL** database and a
**Railway Bucket** (S3-compatible object storage, like Cloudflare R2) for logos, photos and news
images. Everything else (email, payments, video) is optional and switched on by adding keys.

```
┌──────────── Railway project ────────────────────────────────────────────┐
│                                                                          │
│   hockeyweb (web)  ──private network──►  Postgres                        │
│   Dockerfile, /api/health                 data, jobs (pg-boss), live bus │
│        │                                                                 │
│        └──────── S3 API ──────────────►  Bucket                          │
│                                          logos, photos, media            │
│   hockeyweb-worker (optional, same repo, RUN_WORKER=true)                │
└──────────────────────────────────────────────────────────────────────────┘
```

## 1. Create the project

1. In Railway, create a project and add **PostgreSQL** (New → Database → PostgreSQL).
2. Add a **Bucket** (New → Bucket). Pick its region; it can't be changed later.
3. Add a service from this GitHub repository and choose the branch to deploy (`V2`).
   `railway.json` tells Railway to build with the `Dockerfile` and to check `/api/health`
   before a deployment takes traffic.

## 2. Variables on the web service

| Variable | Value | Notes |
| --- | --- | --- |
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` | The private network address. No TLS is needed there; the public proxy address (`*.proxy.rlwy.net`) gets TLS automatically. Override with `DATABASE_SSL=disable\|require\|verify`. |
| Bucket credentials | Add them from the Bucket with the **AWS SDK** preset | The preset sets `AWS_ENDPOINT_URL`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_S3_BUCKET_NAME`, `AWS_DEFAULT_REGION` and `AWS_S3_URL_STYLE`, which HockeyWeb reads as they are. You can instead set `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_ENDPOINT` (`https://storage.railway.app`) and `S3_REGION` from the Bucket's Credentials tab. |
| `APP_URL` | `https://hockey.example.com` | The platform's address, used in emails and payment pages. Defaults to the service's Railway domain. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | your email, a long password | Creates the platform owner on first start. Without them the deploy log prints a one-time `/setup?code=…` link instead. Remove them after the first start. |
| `BASE_DOMAIN` | `hockey.example.com` | Optional. Gives every league `<slug>.hockey.example.com` (see §5). |

Railway provides `PORT` and `RAILWAY_PUBLIC_DOMAIN`; nothing else is required. Every variable is
listed in [`.env.example`](../.env.example).

### Optional services

| What | Variables | Then |
| --- | --- | --- |
| Payments (Stripe) | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | In Stripe, add a webhook endpoint `https://<APP_URL>/api/stripe/webhook` (events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`, `charge.refunded`). Use test keys first: the console shows the mode. |
| Email (Resend) | `RESEND_API_KEY`, `MAIL_FROM` | Verify the sending domain in Resend. Until then, mail waits in Platform console → Email. |
| Video (Cloudflare Stream) | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_STREAM_TOKEN` (an API token with Stream edit rights) | HockeyWeb sets up Stream's webhook (`/api/video/webhook`) and a playback signing key itself; use **Recheck** under Cameras & video after adding the keys. League offices then connect cameras there. |
| Recaps written by Claude | `ANTHROPIC_API_KEY` | Leagues choose the writer under Rules & standings. |

Without Stripe keys outside production (or with `DEMO_DATA=true`), checkout runs in demo mode and no
money moves. Never set `DEMO_DATA` on a real platform: it loads three fictional leagues into an
empty database.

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
same repository named `hockeyweb-worker` with `RUN_WORKER=true` and no public domain, and set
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
