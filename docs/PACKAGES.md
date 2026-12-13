# Packages: selling access to many leagues

HockeyWeb sells fans access to leagues' games. The platform owner creates **packages**; each one
unlocks features in a set of leagues, and people buy it at one of its **prices**. Leagues can also
sell their own packages and **single-game passes**.

## What a package is

| Part | Choices |
| --- | --- |
| **Leagues covered** | *Selected leagues* (one league, or a bundle such as "Western Bundle"), or *every league*, which also covers leagues that join later. A league's own package covers only that league. |
| **Features** | Live games, replays, premium stats, ad-free, downloads. |
| **Prices** | *Recurring*: every N months or years, with an optional free trial. *One-time*: access for a number of days (for example 120 days) or until a date (a season pass). A package can have several prices, e.g. monthly and yearly. |
| **Status** | *Draft* (being set up), *active* (on sale), *archived* (no longer sold; buyers keep what they paid for). |
| **Visibility** | *Public* (on the packages page) or *unlisted* (only by its link). |
| **Highlight** | A ribbon on the packages page, such as "Best value". |

Amounts are in cents in the database and shown in the store's currency (Platform console →
Settings).

## Who can watch a league's video

Each league chooses, in its office under **Cameras & video**:

- **Free**: everyone.
- **Account**: anyone signed in.
- **Package** (default): people with a package that covers the league, a pass for that game, or a
  gift (comp).

League staff and platform admins can always watch. Every check goes through
`src/lib/commerce/access.ts`: watch pages, the video player, the API and the account pages all
ask it, so a rule changes in one place.

## How a fan buys

1. **Packages** (`/packages`, filtered with `?league=<slug>`) lists what is on sale; each
   package has its own page.
2. The fan picks a price and signs in (or creates an account).
3. HockeyWeb opens **Stripe Checkout** (cards, and whatever wallets Stripe turns on), with promo
   codes allowed.
4. Back on `/checkout/success`, access starts at once. Stripe's notices (the webhook) confirm it
   and keep it up to date: renewals, failed payments, cancellations and refunds.
5. **Account → Packages & passes** shows what the fan has, when it renews or ends, receipts,
   cancelling or resuming renewal, and Stripe's billing page.

A game pass is bought from the game's watch page (`/checkout/game/<gameId>`) at the price the
league sets.

What each status means for access:

| Status | Access |
| --- | --- |
| Active, trialing | Yes |
| Past due (a renewal failed; Stripe is retrying) | Yes, while Stripe retries |
| Cancelled | Until the end of the time already paid for |
| Expired, refunded, failed | No |

## Running the store

**Platform console** (`/admin`):

- **Packages**: create and edit packages and prices, the leagues they cover and their status.
  HockeyWeb creates the matching product in Stripe itself (separately for test and live
  mode), so prices are never managed in Stripe's dashboard.
- **Promo codes**: percent or amount off, once / for N months / forever, a redemption limit,
  an expiry date, and the packages they apply to. Kept in step with Stripe coupons.
- **Sales & subscribers**: every purchase, with refunds, cancelling, stopping renewal, gifting
  access to someone by email, and a CSV export.
- **Revenue share**: what each league earned, by month (below).
- **Dashboard**: recurring revenue, revenue for the last 30 days, active subscriptions, new
  accounts and the latest sales.

**League office** (`/office/<league>`):

- **Passes & packages**: the league's own packages and prices, single-game passes (on or off,
  and the price), gifts for this league, and who bought.
- **Reports**: the league's sales, watch time by game and team, and its estimated share of the
  platform's packages.

## The revenue share

- What a league sells itself (its own packages and game passes) is the league's, less the
  platform's fee (**platform fee %**, 10% by default).
- For the platform's packages, **league share %** (50% by default) of each package's net revenue
  in a month goes to the leagues it covers. It is split by how long the package's buyers watched
  each league's games that month, or evenly when nobody watched.
- Watch time comes from the video player: it reports every few seconds while it plays, at most
  60 seconds per report, and every view is tied to the purchase that unlocked it.

Both percentages are under Platform console → Settings. The report for past months uses the
percentages set today.

## Demo mode

Without a Stripe key, outside production or with `DEMO_DATA=true`, checkout runs in demo mode: a
clearly labelled page activates the purchase and no money moves. Demo mode can never run in
production with a Stripe key set.

## Setting up Stripe

See [DEPLOY-RAILWAY.md](DEPLOY-RAILWAY.md#optional-services): the keys, the webhook address and
the events to send. Start with test keys; the console shows which mode it is in.
