# League plans: leagues pay a yearly subscription

Leagues join Sportnex on a **plan** and pay for it once a year. Fans' packages
([PACKAGES.md](PACKAGES.md)) are a separate thing: plans are what *leagues* pay the platform.

## The plans

The platform owner sets the plans up in the console under **League plans** (`/admin/plans`).

| Part | Choices |
| --- | --- |
| **Price** | One yearly amount. The pricing page also shows what it comes to a month. |
| **Free trial** | 1 to 90 days, or none. Each league gets one trial; the card is taken at sign-up and charged when the trial ends. |
| **Features** | Game video, the league store (its own packages and single-game passes), custom domains and recaps written by Claude. Everything else (website, office, scoring console, stats, standings, playoffs, news) comes with every plan. |
| **Team limit** | The most active teams a league on the plan can have, or no limit. |
| **Selling points** | The list on the pricing page, one per line. |
| **Status** | *Draft* (being set up), *active* (on sale), *archived* (no longer sold; leagues on it keep it). |
| **Visibility** | *Public* (on the pricing page) or *unlisted* (only by its link: a custom plan for one league). |

The demo data has three: **Community** ($490 a year, up to 8 teams), **League** ($1,490, up to
16 teams, with the store, domains and Claude recaps) and **Pro** ($3,490, every feature, no team
limit).

## How a league joins

1. A league finds the plans on **/pricing** (the "For leagues" link in the header and footer).
2. **/join** asks for an account (sign in or create one), the plan, the league's name, address
   (`sportnex…/<slug>`), time zone, first season and who gets the invoices.
3. The league is created **hidden**, with the person who signed up as its admin, and Stripe Checkout
   takes the card. Until checkout finishes, its office shows only **Plan & billing**, where it can
   continue to payment.
4. Back on **/join/done**, the office opens. The dashboard shows a **launch checklist** (season,
   teams, schedule, logo, staff) and a **Make the site public** button.

Without Stripe keys (on your computer, or with `DEMO_DATA=true`), a demo checkout stands in, so
sign-ups can be tried end to end.

## Where a league stands

| Standing | When | What happens |
| --- | --- | --- |
| No plan | Leagues made before plans existed, or by the console without one | Everything works. |
| Setting up | Signed up, checkout not finished | The office shows only Plan & billing; the site is paused. |
| Trial / Active | Paid, or in the free trial | Everything the plan includes works. |
| Payment failed | A renewal failed and Stripe is retrying | Everything works; admins see a warning to update the card. |
| Ending | Renewal stopped | Everything works until the end date. |
| Grace | The plan ended | Everything works for the grace period (14 days by default; Console → Settings → Store), with a warning. |
| Lapsed | Ended, and the grace is over | The office shows only Plan & billing, the public site, embeds and API show a "paused" page, and the scoring console stops. Renewing brings everything back. |

League admins manage the plan in the office under **Settings → Plan & billing**: change plans
(Stripe prorates upgrades and credits downgrades), stop or restart renewal, update the card and
see invoices in Stripe's billing portal, change the billing contact, and download invoices.

## Features a plan doesn't include

- **Game video**: the office's Cameras & video page explains the plan doesn't include it.
- **The store**: the office store page says so, the league's own packages leave the platform store,
  and single-game passes aren't offered.
- **Custom domains**: no new domains can be added (domains already added keep working).
- **Claude recaps**: recaps are written by the template instead.
- **Team limit**: a team can't be added, or made active, past the limit. The teams page shows how
  many are in use.

Platform admins are never locked out, so they can always help a league.

## The console

- **League plans** (`/admin/plans`): plans with the number of leagues on each, sign-ups that never
  finished checkout, and plan revenue (also on the console's dashboard).
- **Leagues → a league**: its plan card. Put it on a plan by hand (**free**, **paid outside Stripe**
  through a date, or a **trial** with no card), **record a payment** (a cheque or e-transfer, which
  moves the paid-through date and adds an invoice), **end the plan now**, or **take it off plans**
  (back to everything, no plan). A league paying by card is managed in Stripe (a link opens it).
- **Leagues**: each league's plan and standing as a badge.

## Stripe

League plans use the same Stripe account and webhook as fans' packages (see
[DEPLOY-RAILWAY.md](DEPLOY-RAILWAY.md)). Each plan becomes a Stripe product with a yearly price,
made when a league first buys it. The webhook routes league-plan checkouts, subscriptions,
invoices and refunds to the league's billing. Two background jobs keep it straight:
`plans.reconcile` re-reads the subscriptions from Stripe in case a webhook was missed, and
`plans.notices` emails, every morning, the renewal reminder (30 days before), the end of a trial
(3 days before) and the notice that a plan ended and its grace period started. Receipts, failed
payments and the welcome email go out as they happen.

## For developers

- Tables: `league_plans`, `league_billing` (one row per league), `league_invoices` (migration
  `0004_league_plans`).
- Rules (pure, unit-tested): `src/lib/billing/rules.ts` (`standingOf`, `planEnd`, `featuresFor`,
  `planProblem`).
- A league's plan: `leaguePlanState(leagueId)` and `leagueHas(leagueId, feature)` in
  `src/lib/billing/standing.ts`.
- The office lock: `billingLock()` in `src/lib/office/context.ts`, called by every office guard.
- Stripe: `src/lib/billing/stripe.ts`; sign-up: `src/lib/billing/signup.ts`; console:
  `src/lib/billing/console.ts`.
