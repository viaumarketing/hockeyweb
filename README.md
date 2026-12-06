# HockeyWeb: league and team websites with live scoring

HockeyWeb is a complete platform for running a hockey league:

- **League website**: scores, schedule, standings, stats and leaders, team pages, player profiles, a game centre for every game (with its live video and replay, directions and a printable game sheet), a playoff bracket, news, every roster move and trade, and an archive of past seasons.
- **Team websites**: every team gets its own site in its own colours. It runs on the same live data and can use the team's own domain.
- **Live scoring**: a scorekeeper enters goals, penalties, shots and the clock from a tablet or phone. Every page updates within a second, with no refresh.
- **Player stats**: goals, assists, points, plus/minus, shots, shooting percentage and time on ice, with captain (C), alternate (A) and affiliate (AP) badges everywhere a player appears.
- **Live draft**: teams sign in to a draft room and make their pick when they're on the clock. Fans follow the board live on the website.
- **Trades**: teams propose trades; every team involved accepts, then the league approves. Players, draft picks and list rights move automatically.
- **Player lists**: protected lists, affiliate lists and any other list the league creates, with players from the system or external players.
- **Waivers**: a player released from a protected list who fits the league's rule (where they're from, how old they are) goes on waivers for a number of business days. Other teams put in claims, and the league approves one in waiver order. With no claim approved, the player is released.
- **League rules**: edit penalty types and lengths, the points system and standings tiebreakers, and the playoff format: who qualifies, how they're seeded, byes, re-seeding, rounds and series lengths. The playoffs are built and scheduled from the standings, and the standings mark who has clinched a spot or first place and who is out.
- **Suspensions**: suspend players, coaches and team staff for a number of games, until a date or indefinitely. A suspended person is marked on their profile, the roster and every game sheet they miss.
- **Officials and game sheets**: the league's referees and linesmen, with a crew for every game. At the end of a game, a coach of each team and the referee sign the game sheet on the scorekeeper's tablet, and the referee's signature makes the result official. Referees' incident reports go straight to the league's discipline review.
- **Game recaps and score images**: when a game goes final, the site writes a news story about it from the game sheet (the result, the scorers, the goalies, the three stars, the standings or the playoff series) for the league office to publish, or publishes it right away. Claude can write them instead, with an Anthropic account. Every game also gets a score picture to post on Instagram, Facebook and X, which is also what a shared link to the game shows.
- **Records, milestones and awards**: an all-time records book (career leaders, the best seasons and games, team records); milestones spotted as they happen and shown on the game page (a first goal, a 100th point, a hat trick); and season award pages. The scoring champion and the other awards the stats decide fill themselves in, and the league names the rest (most valuable player, rookie of the year, coach of the year).
- **Change history and two-step sign-in**: a log of who changed a score, a roster, a suspension or a setting, and when, told in sentences, to settle disputes. League office accounts can add two-step sign-in (after the password, a code from an app on their phone), and the league can require it.
- **Schedule generator**: enter each team's home dates (the ice it has booked), set how many times teams meet (for example 2 home and 2 away against each division rival, 1 and 1 against the other division), and the generator picks an opponent for every home date. It can also build a schedule on league game nights.
- **Admin panel**: manage seasons, divisions, teams, rosters (edit the whole roster at once, or import a spreadsheet with a preview), players, the schedule (with the generator and CSV import), results, news (drafts, scheduled stories and previews), sponsors, users and branding. Nightly backups can be downloaded.
- **Fan accounts**: fans create a free account, follow their teams and see each one's latest result and next game. Fans and league staff sign in on the same page, and forgotten passwords are reset by email.
- **Alerts**: fans get alerts on their phone or computer, through the website, when their team's game starts, after each goal and at the final score, and by email if they want. League staff get alerts too: a trade to answer or approve, a player on waivers to claim, a suspension, a penalty to review.
- **Daily report**: every morning, each team manager gets one email with the day's trades, waivers and suspensions.
- **Game video**: a camera at each rink streams its games live on the game page, and every game is kept as a replay. The Watch page lists what's on now, what's coming and every replay. Watching is free for everyone, free with an account, or paid with a video pass.
- **Video passes**: fans buy a pass for one game, a monthly pass for every game (it renews until they cancel), or a season pass, on Stripe's checkout page. The office sets the prices, sees the sales, refunds, cancels and gives passes.
- **Sharing**: embeddable widgets, a public JSON API and calendar (ICS) feeds.

Everything is in one Node.js app with a single SQLite file. No external database is needed. Email is optional and goes through [Resend](https://resend.com) (see [Email](#email)); video goes through [Cloudflare Stream](https://developers.cloudflare.com/stream/) (see [Game video](#game-video)), and payments for video passes through [Stripe](https://stripe.com) (see [Video passes](#video-passes)).

---

## Quick start

Requires **Node.js 22.13 or newer**. It uses the built-in `node:sqlite`.

```bash
npm install
```

```bash
npm start
```

Open http://localhost:3000. On first start, the app creates a **demo league**: 12 fictional teams, full rosters, a previous season with playoffs, a current season with results up to today, and live games in progress. It also has protected and affiliate lists, last summer's completed draft, next summer's draft ready to start, trades (some approved, one waiting for the Stallions to answer and one waiting for league approval), and waivers (two players on waivers now, claims waiting for the league's decision, one player claimed and one released). Every game has a crew of referees and linesmen, finished games have signed game sheets (the ones from the last game night still wait for the referee), and there are referees' incident reports, two of them waiting for the league's decision.

| Login (at `/login`) | Password | Can do |
| --- | --- | --- |
| `admin@example.com` | `admin123` | Everything |
| `scorekeeper@example.com` | `score123` | Live scoring and results for any game |
| `manager@example.com` | `team123` | Stonebridge Stallions: team site, roster, news, sponsors, scoring their games, lists, trades, draft room |

Fans create their own account at `/signup`.

To watch the demo games play themselves (clock, shots, goals, penalties, overtime, shootouts and the signed game sheet):

```bash
DEMO_SPEED=20 npm run demo
```

### Start your real league

```bash
DEMO_DATA=false ADMIN_EMAIL=you@yourleague.ca ADMIN_PASSWORD='a-long-password' npm start
```

With an empty database, this creates a blank league with one admin account. If you leave out `ADMIN_PASSWORD`, a random password is generated and printed in the console. Then:

1. **Settings & Branding**: league name, logo, colours, period lengths, time zone.
2. **Seasons & Divisions**: create the season and your divisions (add conference names if you use them).
3. **Teams & Rosters**: add teams (logo, colours, arena, social links, ticket info), then players by hand or by CSV.
4. **Schedule & Results → Home dates**: enter the dates each team has its arena booked (or let team managers enter their own). Then **Generate schedule**: set how many times teams meet, preview, and create. See [Schedule](#schedule-home-dates-and-the-generator). You can also import a CSV of games or add games one at a time.
5. **Standings & Tiebreakers**, **Penalty Types** and **Playoffs**: the points system (2-1-1 by default), tiebreakers, penalty lists and playoff format. The defaults suit most leagues (see [League rules](#league-rules)).
6. **Users & Access**: invite scorekeepers and team managers.
7. **Email**: set up a mail service so fans get their confirmation and password emails (see [Email](#email)).

To reset the database, stop the server and run `npm run seed` (demo) or `npm run seed:blank`. **Both erase all data.**

### Started with the demo? Remove it

A site that started with the demo league can drop it and keep its sign-in. On Railway, add the variable `REMOVE_DEMO_DATA=1` and delete `DEMO_SIMULATOR`; the site removes the demo when it starts and says what it removed in the deploy log. On your own computer, run `npm run remove-demo`, then restart the site. It acts once: delete `REMOVE_DEMO_DATA` afterwards (left on, it does nothing more).

- **Saved first**: a copy of the whole database, in `backups/before-removing-demo-<date>-<time>.db` in the data folder. The daily backups don't replace it.
- **Removed**: everything the demo made: teams, players, games and their stats, seasons, news, sponsors, lists, trades, drafts, waivers, suspensions, officials, cameras and replays, passes, awards, recaps, the change history, the alerts and emails sent, and the league's settings (the demo's name, colours, contact details and rules such as the waiver rule). The demo's scorekeeper and team manager accounts go too, as their passwords are in this README.
- **Kept**: the league office's accounts, with their passwords and two-step sign-in, so you stay signed in. Accounts people made also stay: fans, and staff you added (a team manager's team is gone, so give them their new one in **Users & Access**). The penalty types stay too.
- **After**: the league is like a new one: one season, one division and a name to change. Follow the steps above from **Settings & Branding**. The demo's live games, cameras and free passes stop for good, even if `DEMO_SIMULATOR` is still set.

The league office account the demo made signs in as `admin@example.com`. To sign in with your own address instead, add an admin account with your email in **Users & Access**, sign in with it, then delete the `admin@example.com` account there. If a league office account still has the demo password (`admin123`), the deploy log says so: change it in **My account**.

---

## Live scoring

Open **Dashboard → Score live**, or open any game and choose *Score this game live*. The console is built for a tablet at the scorer's bench and also works on a phone.

**Before the game**, a short checklist:

1. **Lineups**: each team's active roster is dressed for you. Suspended players are left out and listed. Tap *Edit lineup* to scratch or dress players, change jersey numbers, or add a player who isn't on the roster (see [Adding players and jersey numbers](#adding-players-and-jersey-numbers)).
2. **Starting goalies**: the goalie with the most starts is picked. Tap *Change* to pick another.
3. **Officials**: the crew the league gave the game (see [Officials and game sheets](#officials-and-game-sheets)). Without one, type the officials' names (optional).
4. **Time keeping**: *Run the clock here* (start and stop the game clock on the console; times fill in by themselves and the website shows the clock) or *Use the arena clock* (type the time from the scoreboard for each goal and penalty; the website shows the period only).

Then tap **Start game** at the opening face-off.

**During the game**:

- Big **Goal**, **Penalty** and **Goalie** buttons for each team, and **+ Shot / −** counters. Opening Goal or Penalty stops the clock, and the time is filled in from it.
- In the goal and penalty windows, tap the players or type their jersey numbers. The **strength** (power play, shorthanded, empty net) is worked out from the penalties being served and pulled goalies. Coincidental penalties are handled: one minor each plays 4 on 4, and equal majors offset.
- **Save + another** records penalties from the same stoppage together. A bench penalty, or a goalie's, is served by a skater you pick.
- The **penalty box** counts down each penalty and says when the player comes out. A power-play goal releases the minor.
- **Pull goalie / Back in** with one tap.
- Every goal and penalty shows an **Undo** button for a few seconds. Any line in the **game log** can be edited or deleted.
- **Ended a period too soon?** Go back into it at the right time.
- **Built for bad Wi-Fi**: every change is saved on the device first and sent in order. If the connection drops, changes stay queued and show right away, and each one is saved exactly once, even if the connection drops mid-send or the server restarts.
- A **Shots only** screen (two big buttons) for a second scorekeeper on another device.

On a keyboard: **Space** starts and stops the clock, **V** / **H** add a visitor or home shot, **Shift+V** / **Shift+H** open a goal, number keys type a jersey number or time, **Enter** saves, **Esc** closes, **Ctrl+Z** undoes, and **?** shows help.

**End game** shows a summary (goals by period, shots, penalties) to check, then makes the game final in regulation, overtime or a shootout, and asks for the three stars. Standings, stats, leaders and goalie records update right away. Then a coach of each team and the referee **sign the game sheet** on the console, which makes the result official (see [Officials and game sheets](#officials-and-game-sheets)). For games without a scoresheet, use **Quick final score** on the game's page.

### Adding players and jersey numbers

The scoresheet can fix the roster on the spot, before or during the game:

- **Change a jersey number**: in *Edit lineup*, tap the player's number, type the new one, and tap *Save lineup*. The number changes on the team's roster, so the game sheet, stats, rosters and the website show it right away, and so do the team's next games. If two dressed players end up with the same number, the console says so before you save.
- **Add a player**: tap *＋ Add a player* in *Edit lineup*, or *Not on the roster? Add a player* while picking the scorer, an assist or the penalized player (they're picked for you once added).
  - **From the system**: type two letters or more of the name. Each match shows the position, year of birth, hometown and last team. Choose one, give a jersey number, and add them as an *Active player* (dressed in the team's next games too) or an *Affiliate (AP)* call-up (dressed for this game only; it counts toward the AP game limit).
  - **Someone new to the league**: first and last name, position and number. If the system already has someone with that name, the console says so, so the same person isn't added twice.
  - The player joins the team's roster for the season (it shows in the team's roster moves and on the transactions page) and is dressed for this game.
- **Who can**: the league office and scorekeepers, for both teams; a team manager, for their own team only. Nobody can add a player who is on the other team in this game. A player on a third team's roster this season can be added by the league office only. The usual scoresheet locks apply: a team manager can't change a final game, and only the league office changes an official one.
- Works offline like the rest of the console: a player added with no connection is kept on the device and added once the connection is back (the lineup shows them as *Added when the connection is back*).

Every change is recorded in [Change history](#change-history).

### Plus/minus, shots and time on ice

- **Plus/minus**: when you record a goal, open *On ice for this goal* in the goal window and tick the skaters for each team. The scorer and assists are ticked for you. Even-strength, shorthanded and empty-net goals count; power-play goals and penalty shots don't.
- **Shots per player**: turn on *Ask for the shooter's number on every shot* in the console's **Game info** tab. Goals saved with *Count it as a shot on goal* count for the scorer. You can also type shot totals per player in the **Player stats** tab.
- **Time on ice**: type it per player in the **Player stats** tab (for example `18:32`), or use *Paste time on ice* with one `number time` line per player from your arena's TOI report.

Stats pages, game summaries, player profiles and the API show +/-, SOG, S% and TOI per game. Columns only appear for games where the data was recorded.

### Captains and affiliate players

On a team's roster page, set the **C / A** column for captains and alternates, and use the **Affiliate (AP)** status for call-ups. The badges show on rosters, stats, game summaries and player pages. Set an **AP game limit** in Settings to see each AP player's games played against the limit.

Fans see the game update live on the scoreboard, the game centre, team websites and embedded widgets. When a goal is scored, a goal alert pops up.

---

## The league website

- **Team logos on top.** Every league page starts with a row of the teams' logos, above the scoreboard and the league's header. Each logo opens that team's page. On a phone, swipe the row to see every team.
- **Phones first.** Live games come first on the home page and the scoreboard strip starts at today. Schedules open at today's games. On a phone, the stats table keeps goals, assists and points next to the name, and the menu opens under the header with its close button in reach.
- **Game pages.** When the rink has a camera, the game plays live on its page and its replay plays there afterwards (see [Game video](#game-video)). For a game this site doesn't stream, a **Watch** button links to the game's own stream (Admin → the game → *Stream or video link*) or the home team's (*Live stream URL* on the team's profile). After the game, a game's own link stays as its video. Previews have a **Directions** link to the rink. A final game sheet has a **Print** button: it prints both teams' stats on a few pages, without the menu and colours.
- **Transactions** (`/transactions`) lists the season's roster moves (players added, called up as AP, released or moved to another team) and approved trades. Moves are recorded when the league office or a team changes a roster in the current season; a player added and taken off the same day was a mistake, and nothing is listed. Spreadsheet imports and past seasons aren't listed. The league office can take any move off the page with its ✕.
- **Season archive** (`/seasons`): every season with its champion, regular-season leader and links to its standings, schedule, stats and playoffs.
- **Search** ignores accents and capitals and matches the start of names: `levesque` finds Lévesque.
- **Sharing and search engines.** Every page has its own title and description for link previews (a game's title has the score). `/sitemap.xml` and `/robots.txt` are generated. Team websites point search engines at the league's own page for each game, player and story, so the same page isn't listed once per team. A web app manifest gives the site its name and icon on a phone's home screen.

## Team websites

Each team's website has a home page with the next game and a countdown, a live game, recent results and division standings. It also has schedule, roster, stats, standings, news and team info pages. Each site can be reached in three ways:

| How | Example | Setup |
| --- | --- | --- |
| Path | `https://yourleague.ca/sites/stonebridge-stallions` | None, it always works |
| Subdomain | `https://stallions.yourleague.ca` | Set **Base domain** in Settings and add a wildcard DNS record `*.yourleague.ca` |
| Own domain | `https://www.stallionshockey.ca` | Point the domain's DNS (CNAME) here, add it at your host, and enter it under the team's **Custom domain** |

Team managers sign in to edit their own team's profile, website content, roster, news and sponsors.

## Fan accounts

- **Sign in** (the round icon at the top right of the league site, or `/login`) is one page for everyone: fans go on to their account and league staff to the office. Someone who signs in from a game page goes back to it.
- **Creating an account** (`/signup`) takes an email address and a password of at least 8 characters, and optionally a name and a favourite team. The site emails a link to confirm the address.
- **My account** (`/account`) shows the teams the fan follows, each with its last result, live game and next game and a link to add its games to their calendar, and the fan's [alerts](#alerts). Fans also change their name, email and password there, or delete the account. Changing the email or the password, or deleting the account, asks for the current password. A new email address has to be confirmed, and the old one is told about the change.
- **Forgotten passwords** (`/forgot`): the site emails a link that works once, for one hour. Choosing a new password signs the account out on its other devices. The page gives the same answer whether or not an address has an account.
- Fan accounts can't open the league office. League staff sign in on the same page and can follow teams too.
- **League office → Fan Accounts** lists fans and how many follow each team. The office can search by email or name, send a password link, count an address as confirmed or delete an account. Staff accounts stay under **Users & Access**.
- Limits: 10 new accounts an hour from one internet address, 3 emails of each kind an hour to one address, and 10 password checks on the account page in 15 minutes.

### Email

The site sends email through [Resend](https://resend.com). To set it up:

1. Create an account at resend.com, add your league's domain and add the DNS records Resend shows. This lets your emails reach inboxes.
2. Create an API key.
3. On Railway, add the variables `RESEND_API_KEY` (the key) and `MAIL_FROM` (an address at that domain, like `office@yourleague.ca` or `League Office <office@yourleague.ca>`).
4. In **League office → Email**, send yourself a test email.

Until then nothing is sent. Each email waits in the outbox on **League office → Email**, where the league office can read it and pass a link on by hand. Links in emails start with the **Site URL** from Settings, or the address Railway gives the site. They never use an address taken from a visitor's request. The Email page lists the last 100 emails and whether each one went out. The list is kept for 90 days, and an email's text isn't kept once it's sent.

## Alerts

Fans get alerts about the teams they follow on their phone or computer. Alerts come through the website, so there's no app to install, and nothing to set up: the site makes its own key for alerts the first time it needs one.

- **Turning them on.** On **My account → Alerts**, a fan presses **Turn on alerts on this device** and allows notifications when the browser asks. A test alert arrives right away. Alerts are turned on separately on each phone or computer. The card lists the devices with alerts on, and each has a button to turn it off. On an iPhone or iPad, the fan first adds the league to the Home Screen (in Safari: **Share → Add to Home Screen**) and opens it from there. The card explains this on those devices.
- **What fans get.** On their phone or computer: when a game starts, each goal with the score and the scorer, the final score, and a game today or tomorrow that is postponed or cancelled. By email, if they ask for it: one email on the morning of game day with the day's games, the final score, and postponed or cancelled games. Each fan picks which alerts they want on the same card. Email alerts go only to confirmed email addresses.
- **When they go out.** A goal goes out 30 seconds after it's entered. If the scorekeeper takes it back in that time, nothing goes out, and if they fix it, the fixed goal goes out. The final score replaces goals still waiting. Game alerts go out only on the day of the game (and the night after, for a game that ends after midnight), so a score fixed in the office a week later sends nothing. Each alert goes out once, even if a game is reopened and finished again.
- **League staff** get alerts about the office's work. Team managers hear when a trade is proposed to their team, when it's approved or rejected, when one of their players is suspended, when another team puts a player on waivers, and how their claims and their own released players end. Admins hear when a trade is waiting for the league's approval, when waiver claims close and need a decision, and when a penalty needs review, such as a game misconduct. Staff turn alerts on under **My account** in the league office. Office emails are off unless they turn them on. Whoever did something isn't alerted about it.
- **Stopping emails.** Every alert email has a **Stop these emails** link, and mail apps can show their own unsubscribe button. Either one stops that kind of email without signing in.
- **League office → Alerts** shows how many devices have alerts on, how many fans get each kind of email, and the recent alerts with how many devices got each one. There the office can turn game alerts off for the whole league (staff alerts keep working), choose the hour game-day emails go out, and send a test alert to their own devices.

Alerts reach phones and computers through the push service of each browser's maker (Google, Mozilla, Apple or Microsoft). Email alerts need the mail service set up (see [Email](#email)). Emails sent together go out about half a second apart, within the mail service's limit.

### Daily report to team managers

Every morning, each team manager gets one email with what happened in the league since the same time the day before:

- **Trades** the league approved, with what each team gets.
- **Waivers**: players put on waivers (marked *New*), every player still on waivers with the time claims close, players waiting for the league's decision, and how waivers ended (claimed, and by which team, or released).
- **Suspensions**: new ones, and ones lifted or rescinded. A team sees the league's public suspensions and its own. The league office sees all of them.
- **Waiting for you**: trades the team has to answer (for the league: trades to approve and waiver claims to decide).

A day with nothing to report sends nothing. The report goes out at 7:00 AM league time unless the league picks another hour, once a day (a server that restarts doesn't send it twice). Settings are under **League office → Alerts → Daily report to team managers**: turn it off for the league, pick the hour (5 AM to noon), and send it to the league's admins too. **Preview today's report** shows it as the league or any team gets it, and **Send me a copy** emails it to you. Each manager can turn it off under **My account**, or with the **Stop these emails** link in the email. The report goes only to addresses that can get mail, and only once the mail service is set up (see [Email](#email)). Until then each report waits in the outbox on **League office → Email**.

## Game video

Every game can be streamed on its own page and kept as a replay. A camera at each rink sends its video to Cloudflare Stream, which plays it to fans and saves each broadcast.

- **On the game page.** While the rink's camera is sending video, from up to two hours before puck drop, the game page plays it live. When the camera stops, Cloudflare saves the broadcast, and soon after it plays on the same page as the replay. If the camera dropped out and came back, the replay has parts. Before the game, the page says the game will be streamed there. Pages left open switch to the live video, or to the replay, by themselves.
- **The Watch page** (`/watch`, in the menu once there is video) lists the games on now, the games of the next two weeks and every replay, for all teams or one.
- **Who can watch** (League office → Cameras & Video): everyone, fans with a free account, or fans with a video pass (see [Video passes](#video-passes)). League staff can always watch.
- **Cameras.** Each rink gets a camera (League office → Cameras & Video → *Add a camera*), and it streams the home games of the teams that play there. A game at another rink can use that rink's camera instead (the game's page in the office → *Camera*). A camera's page has the address and stream key for the encoder at the rink (OBS Studio, a phone app such as Larix Broadcaster, or a hardware encoder), a check of whether it's sending video now, and a button for a new stream key. Team managers find their rink's camera under **Rink Camera** in their menu: they see its stream key and can check it.
- **Recordings** (League office → Recordings): every broadcast, the game it shows and whether it's ready. A recording goes to the camera's game that was on when it began, or the next one to start within three hours (the warm-up), or one that had just ended. The office can move a recording to another game, hide it, or delete it here and at Cloudflare.
- **Demo.** The demo league has a demo camera at each rink. While one of its games is live, the game page plays a sample video, and each finished game gets a sample replay. On a demo camera's page, **Connect** turns it into a real one once Cloudflare Stream is set up.

### Setting up Cloudflare Stream

1. In your Cloudflare account (dash.cloudflare.com), turn on **Stream**. It's a paid add-on, billed by the minutes of video stored and the minutes watched.
2. Create an API token (**My Profile → API Tokens → Create Token → Create Custom Token**) with the permission **Account · Stream · Edit**.
3. On Railway, add the variables `CLOUDFLARE_ACCOUNT_ID` (it's on your account's home page in Cloudflare) and `CLOUDFLARE_STREAM_TOKEN` (the token).
4. In **League office → Cameras & Video**, press **Connect**. The site checks the token, makes a key to sign video links with, and asks Cloudflare to say when a replay is ready. Cameras added before then get their stream keys.

Cloudflare sends its notices to the site's public https address: the **Site URL** in Settings, or the address Railway gives the site. Without them, the site still finds new replays by asking Cloudflare. While a game is near, the site asks every 30 seconds whether its camera is sending video.

## Video passes

When **Who can watch** is *Fans with a video pass*, fans buy a pass to watch:

| Pass | What it plays | Paid |
|---|---|---|
| **Game pass** | One game, live and its replay | Once |
| **Monthly pass** | Every game, live and replays | Each month, until the fan cancels |
| **Season pass** | Every game of the current season, the playoffs included, and their replays | Once |

- **Buying.** A game page's video shows the passes for that game and their prices. A signed-in fan picks one and pays on Stripe's own checkout page (card, Apple Pay, Google Pay); the site never sees the card. Back on the game page, the video plays. The **Passes** page (`/passes`) explains each pass, and the Watch page says what a pass costs. Visitors without an account are asked to sign in or create one first.
- **Free games.** A game can be made free to watch with just an account (the game's page in the office → *Free to watch*), for a season opener, say. It's marked "Free game".
- **The fan's account page** lists their passes and where each stands (active, renews or ends on a date, a payment on its way, a failed renewal). A monthly pass can be stopped there (it plays until the end of the month paid for) or resumed; one whose renewal failed is stopped at once, so the card isn't tried again. **Receipts and card** opens Stripe's billing page. Deleting the account stops a monthly pass first, so it isn't charged again.
- **League office → Passes & Sales**: connecting Stripe, who can watch, the prices and currency, passes in use and what they brought in (before Stripe's fees), and every pass: find one by email, refund a game or season pass, cancel a monthly pass at once, end a pass the office gave, or **give a pass** (one game, every game for some days, or the season) to a sponsor or a fan whose stream dropped. New prices apply to passes bought from then on; monthly passes keep the price they started with.
- **Renewals and refunds.** Stripe tells the site (a webhook) when a payment goes through, a month renews or ends, a renewal fails, or a payment is refunded in Stripe's Dashboard. A monthly pass whose renewal failed keeps playing for a day while Stripe tries the card again. The site also asks Stripe about monthly passes when their month ends, in case a notice didn't come.
- **Demo.** Until Stripe is set up, the demo league sells passes through a demo checkout: no card is asked for and nothing is charged.

### Setting up Stripe

1. Create a Stripe account at stripe.com and activate it, so payouts reach the league's bank account. Stripe charges a fee on each payment.
2. In Stripe's Dashboard, **Developers → API keys**: copy the **Secret key** (`sk_live_…`). To try everything first, switch on **Test mode** and use its secret key (`sk_test_…`): nothing is charged, and Stripe's test card `4242 4242 4242 4242` works.
3. On Railway, add the variable `STRIPE_SECRET_KEY` with that key.
4. In **League office → Passes & Sales**, press **Connect**. The site checks the key, asks Stripe to send its notices to `/hooks/stripe` at the site's public https address (the **Site URL** in Settings, or the address Railway gives the site), and sets up the billing page where fans see receipts, change their card and cancel. Press it again after changing the key or the site's address.
5. Set the prices, then choose **Fans with a video pass** under *Who can watch*.

Without notices (a site that isn't public yet), passes still start when fans come back from checkout. To make the notice address by hand in Stripe's Dashboard instead, add its signing secret as `STRIPE_WEBHOOK_SECRET`.

## League office

The admin panel at `/admin`. League admins see everything; team managers see their own team; scorekeepers see only scoring.

### Rosters and players

- **Edit the whole roster at once.** Change numbers, statuses (active, AP, injured, suspended) and C/A letters in the table, then press **Save changes**. The page says when there are changes not saved yet, and asks before you leave it. After saving, it points out a number worn by two players or more than one captain.
- **Adding a player.** Under **Already in the system?**, type part of a name: the search ignores accents and capitals (`gagne` finds Gagné), and shows each player's position, birth year and current team. Pick one and press **Add this player**. Use **New to the league** only for someone who has never played in the league. If the name and birthdate match a player already in the system, the page says so; tick **This is a different person** if it really is someone else.
- **Import from a spreadsheet.** Paste rows or upload a CSV under **Import from a spreadsheet**. Common column names work: `#` or `Number`, `First Name` and `Last Name` (or one `Name` column), `Position`, `Shoots`, `Birthdate` (2009-03-14, Mar 14 2009 or 14/03/2009; a date like 03/04/2009 that could be read two ways is refused), `Hometown`, `Height`, `Weight` and `Status`. You get a preview first; nothing is saved until you confirm. Only the cells that have something in them change, so a sheet with just names and numbers doesn't erase birthdates. Players already in the system are matched, not added twice, and a player on another team's roster this season is skipped unless their status is AP.
- **Download a roster** with **Download this roster (CSV)** under the import. It has the columns the import reads, so a team can edit it in a spreadsheet and bring it back.
- **Players** lists every player in the league once, with a search, team and position filters, and pages of 100.

### Schedule and results

- The schedule opens at today's games. **Needs a result** lists the past games with no score yet.
- When a game is added or moved, the page points out a team playing twice that day or two games at the same arena and time.
- A game's teams can't change once it has a scoresheet (goals, penalties, lineups or shots) or belongs to a playoff series.
- **Mark scheduled** or **Postpone** clears a score typed in by hand. A game with a scoresheet asks you to delete its goals and penalties first, so nothing is lost by accident. A playoff game needs a winner.
- Games from a past season can be changed only by the league office.
- **Import from CSV** reads dates like `2027-01-08` or `Jan 8 2027`, times like `7:30 PM`, and teams by abbreviation, city or full name (accents optional). Rows it can't read are skipped, and the message says which and why ("row 4: no team called "Hawks"").

### News

New stories start as drafts. **Publish** puts a story on the site now; set **Publish date and time** in the future to schedule it, and it appears on the site at that time (in the league's time zone). Drafts and scheduled stories can be opened with **Preview** by the league office and, for a team's story, by that team's manager; nobody else can see them.

### Forms

If a save is refused (a missing name, an email already in use), the form comes back with what you typed, except passwords and files.

Links typed in the office (a team's website, tickets, stream and social pages, sponsors, the league's social pages) must be web addresses: `www.team.ca` is saved as `https://www.team.ca`, and anything else is dropped.

## Schedule: home dates and the generator

### Matchups: how many times teams meet

On **Schedule & Results → Generate schedule**, under **Matchups**, choose:

- **By division**: games against each team in the same division, and games against each team in the other division(s). The default is **4 and 2**: each division rival twice at home and twice away, and each team in the other division once at home and once away.
- **The same against everyone**: one number for every pair of teams.

Games against a team are split evenly between home and away. With an odd number (3, for example), one team gets the extra home game, and the generator spreads those extras so every team's home and away totals stay balanced. The page shows how many games and home games that makes for each team. The setting is saved for next time.

### Home dates

**Schedule & Results → Home dates** lists every team with its home dates, the home games it needs under the matchups, and a status: **Ready**, **short** (it can't fit all its home games), **extra** (some dates will stay open), or **None**. Click **Edit dates** for a team to:

- **Add a weekly home date**: every Friday at 7:30 PM from the first to the last date, except holidays.
- **Add a list of dates**: one per line, with a time after the date if it isn't the usual one (`2026-10-10 7:30 PM`).
- Edit the date, time, arena or notes in the table, or delete dates.
- **Set an opponent** on a date when that game is already arranged (a rivalry night, a game moved by agreement). The generator keeps it and counts it. Leave it on **Generator picks** otherwise.

The **On the schedule** column shows the game each date already has, including a red **Away at …** when the team plays away on its own home date.

You can also import a CSV for all teams with the columns `team`, `date`, `time`, `venue` (or `arena`), `opponent` (optional) and `notes`, and download the same file. Teams are matched by abbreviation or name.

**Dates to check** lists days when more teams have home ice than can play: with 12 teams, at most 6 games fit on one day, so a 7th home date that day stays open. Move one of those dates.

**Team managers** see **Our home dates** on their schedule page and can add, edit, import and delete their own team's dates only. They can't run the generator.

### Generating the schedule

Under **Dates**, pick where the games go:

- **Each team's home dates**: every game is played on one of the home team's dates. Nobody plays twice on the same day, each pair meets the number of times the matchups call for, home and away are balanced, and the generator spreads out rematches and avoids back-to-back days, three games in three days, and away games on a team's own home date.
- **League game nights**: everyone plays on the nights you pick (for example Friday 7:30, Saturday 7:00, Sunday 2:00) between the first and last dates, skipping holidays.

Uncheck any team that sits out, then click **Preview schedule**. Nothing is saved yet. The preview shows:

- **Needs attention**: games that couldn't be placed and why (a team needs more home dates, or no date is left when both teams are free), crowded days, and pairs that already meet more often than the matchups call for.
- **Balance check**: games, home and away for each team against what it needs, home dates left open, back-to-back games, and away games on a home date.
- **Games between teams**: a grid with each team's home and away games against every other team. Cells that don't match the matchups are red.
- **Home dates left open**: dates with no game, so the ice can be released.
- The first 80 games.

**Replace the games that haven't been played yet**: when ticked, the unplayed games of that type are deleted and the schedule is rebuilt. Played games stay. When not ticked, every game already on the schedule stays. In home-dates mode, games that stay count toward the matchups, so the generator only adds the games still missing (useful when the first half of the season is already set).

**Create games** saves exactly the games in the preview. If you changed a setting after the preview, it shows a new preview instead, so check it and click Create again. The **random seed** gives the same schedule each time; change it for a different one.

## Player movement

### Player lists (protected, affiliate and more)

**Admin → Player Lists**. The league creates each list and chooses its rules: a maximum per team, whether a player can be on only one team's list, whether team managers edit their own entries, whether it's shown on the website, and whether it's locked (frozen). Then teams add players:

- **From the system**: search any player in the league.
- **External players**: anyone not in the system yet (name, position, birthdate, hometown, current team). You can create a player profile for them later.
- **CSV import** for long lists.

On an **affiliate list**, *Call up as AP* puts the player on the team's current roster as an affiliate player. Public lists appear at `/lists` and on each team's website.

### Draft

**Admin → Draft → New draft**: name, date, rounds, straight or snake order, time per pick, and the list drafted players are added to (for example the protected list). The order defaults to reverse standings; you can reorder it or randomize it (lottery). Add your prospect pool by hand, from the system or by CSV.

On draft day the league opens the **draft room** and presses **Start**. Every team signs in and opens the same room:

- The team on the clock sees *You're on the clock* and its **Draft** buttons turn on. Other teams see who is picking and the countdown.
- A team can pick from the prospect pool, any player in the system, or a player who isn't listed.
- The league can pause, restart the clock, skip a pick, undo the last pick, make a pick for any team and change who owns a pick.

Fans follow the board live at `/draft` (by round or by team), with the team on the clock, the countdown and each pick as it comes in. Picks can be traded before and during the draft.

### Trades

**Admin → Trades → Propose a trade**. Pick two or three teams, then tick what each one gives: roster players, draft picks, list rights, or anything else (for example *future considerations*). In a three-team trade, choose where each item goes.

1. The proposing team accepts automatically. Each other team accepts or rejects. The league office can record a team's answer for it.
2. Once every team has accepted, the league approves or rejects it.
3. On approval, players move to their new rosters (their list rights go with them), picks change owners and list rights move. If anything in the trade is no longer valid, nothing moves.

Trades waiting for someone show on the dashboard and as a badge in the menu. Approved trades are published at `/transactions`, on each team website's Transactions page and on player profiles, with the season's other roster moves (see [The league website](#the-league-website)).

### Waivers

Some players released from a protected list don't go free right away. They go on waivers first, so other teams get a chance to claim them. Waivers are off until the league turns them on in **League office → Waivers → Change the waiver rule**:

- **Where players are from**: one place a line, matched against each player's hometown. A place is a province or state (`ON`, `Quebec`), a country (`Canada`, `USA`) or a town (`Smiths Falls, ON`). Provinces can share a line: `ON, QC`. Leave it empty for players from anywhere.
- **Ages**: the youngest and oldest age, or just one of them. The age counted is the one the player turns in the year the season starts (hockey's way: on December 31), or the player's age on the day they're released.
- **Business days on waivers** (1 to 15) and **the hour claims close** on the last one (5:00 PM unless changed). Weekends and the league's holidays don't count. **Add holidays** fills in Canada's holidays for a year (New Year's Day, Family Day, Good Friday, Victoria Day, Canada Day, the Civic Holiday, Labour Day, Thanksgiving, Christmas and Boxing Day, moved to the Monday when they fall on a weekend). Remove any day the office works, and add the league's own days.
- **Waiver order**: which claim the league approves first. Either the team lowest in the standings when claims are decided, or the first claim made.

The page shows the rule in a sentence and how many players on protected lists it covers now, so the league can check a rule before it starts using it. A player with no hometown or birth date on file goes on waivers too, and so does a player whose hometown doesn't say its province or state (just *Ottawa*), so nobody slips through. On a protected list, only the league changes an external player's hometown or birth date.

How it works:

1. A team releases a player from its protected list (**Release** on the list page). If the player fits the rule, the player goes on waivers instead, and the button's message says until when. The player stays on the list, marked *On waivers*, but no longer counts against the team's limit. A player on waivers can't be traded, moved or changed.
2. Every other team's managers hear about it, and each can put in a claim (with a note to the league) on **League office → Waivers** until claims close. A team can withdraw its claim, and claim again, until the league decides. Teams don't see each other's claims. The league can enter a claim for a team, and needs room on that team's list.
3. When claims close, the league sees the claims in waiver order and approves one. The player's rights move to that team's list and the other claims close. The league can also turn a claim down at any time. With no claims, or none approved, the player is released from the list when claims close.

The league office can close claims early, or cancel the waivers to put a player released by mistake back on the team's list. The league can also release a player at once, without waivers (**More → Release now, without waivers**). Each team hears how its claims and its released players end. Players on waivers, claimed and released are published at `/transactions` and on each team website's Transactions page (for lists shown on the website). They're also in the [daily report](#daily-report-to-team-managers). Changes to the rule apply to players released after the change: a player already on waivers keeps the deadline it was given.

## League rules

The league office sets these in the **League** section of the admin menu. Team managers can't change them.

### Penalty types

**Admin → Penalty Types** has two lists:

- **Penalty lengths**: the buttons the scorekeeper picks from (Minor 2, Double minor 4, Major 5, Misconduct 10, Game misconduct 20, Match penalty 20). For each length, set the minutes, whether it gives the other team a **power play**, and whether it goes into the **suspension review** list. Add your own (for example a 10-minute gross misconduct). Turn one off to hide it from the scorekeeper; past games keep it.
- **Infractions**: Tripping, Fighting, Abuse of Officials and so on, each with its **usual length**. When the scorekeeper picks an infraction, its usual length is selected, and they can change it. Tick *Review for suspension* to send every call of that infraction to the review list, whatever its length. Renaming an infraction also renames it in past games.

The *Called* column shows how often each one was used. A length that has been used can't be deleted (turn it off instead). *Add missing standard types* puts back any of the standard infractions you deleted.

Penalty minutes, power-play opportunities, the console's penalty clock (who is short-handed) and the suspension review list all follow these settings. Penalties entered before this feature existed are linked to the length with the same minutes.

### Standings and tiebreakers

**Admin → Standings & Tiebreakers** sets:

- **Points** for a win, an overtime loss, a shootout loss and a tie (any can be 0).
- **Clinched and eliminated**: show the marks (on by default) and, while the season's schedule isn't all entered, how many games each team plays (see below).
- **Ranking order**: up to 8 criteria, in order. Teams are ranked on the first. Teams still level move on to the next, and so on. If they're tied on everything, they're listed by name. The choices are points, points percentage, fewest games played, wins, regulation wins (RW), regulation + overtime wins (ROW), head-to-head points, head-to-head goal differential, goal differential, goals for, fewest goals against, fewest regulation losses and fewest penalty minutes.

Head-to-head counts only the games between the teams that are still tied, whether that's two teams or more. Each division and conference is ranked on its own. The page previews the current standings and shows, for every team, which criterion put it ahead of the team below. The rules apply right away, including to past seasons, and drive the website standings, playoff seeds and the draft order. The public standings page explains the order in its legend.

#### Clinched and eliminated

The standings mark each team once its place is certain:

| Mark | Meaning |
|---|---|
| **x** | Clinched a playoff spot |
| **y** | Clinched first place in the division ("first place" in a league of one division) |
| **z** | Clinched first place in the conference |
| **e** | Eliminated from the playoffs |

A team has clinched when it still makes the playoffs after losing every game it has left while every other team wins all of theirs. It's out when winning every game it has left isn't enough, even if every other team loses all of theirs. A team that could finish level with it counts against it, because who wins a tiebreaker isn't known until the games are played. So a mark is never taken back. It can come a game later than a full calculation would find it (two teams that play each other can't both win), but it's never early.

- **Games left** are the regular-season games on the schedule that aren't final or cancelled. Postponed games count. If the schedule isn't all entered yet, enter the season's **games per team** on **Admin → Standings & Tiebreakers**, so no team is marked too early.
- Marks follow the playoff format: who qualifies by division, conference, league or wild card. When every team makes the playoffs there are no x or e marks, only first places.
- Before the season ends, the standings must be ranked first by something games left can be counted for: points, points percentage, wins, RW, ROW or fewest regulation losses. Ranked by goal differential first, for example, the marks wait for the end of the season.
- Once the regular season is over, the final standings and their tiebreakers decide. Once the playoffs start, the teams in the bracket do, including a team the league put in.
- The marks show on the standings (with a key in the legend), the home page, team websites, widgets, the playoff picture (where an eliminated team is no longer "chasing a spot") and the API (`clinch` on each team in `/api/v1/standings`). A team's own page says **Clinched** and what, never that it's out.
- **Admin → Standings & Tiebreakers** can turn the marks off. Its preview shows each team's games left and mark either way.

### Playoffs

**Admin → Playoffs** sets the **playoff format** and runs the playoffs.

**Who makes it** (*Who makes the playoffs*):

- **Top teams in each division** (for example the top 4).
- **Top teams in each conference**.
- **Top teams in the league** (for example the top 6).
- **Division leaders plus wild cards**: the top teams in each division, then the best remaining teams as wild cards (per conference, or league-wide if there are no conferences).

**Who plays whom**: inside each division (or conference) until one team is left, then the division champions meet, or one **league-wide bracket**. Seeds follow the standings and their tiebreakers: 1 plays the lowest seed, 2 the second-lowest, and so on. If the number of teams isn't 4, 8 or 16, the top seeds get a **bye**. Other options:

- *Division winners get the top seeds*, when teams from different divisions are seeded together.
- *Re-seed after every round*: the best team left plays the lowest. Otherwise winners follow a fixed bracket.
- **Home ice**: 2-2-1-1-1, 2-3-2 or alternating. The higher seed has home ice.
- **Rounds**: the name and length (best of 1, 3, 5, 7 or 9) of each round. Names you haven't changed follow the format (*Division Semifinals*, *Quarterfinals*...).

Until the playoffs start, the admin page and the public **Playoffs** page show the **playoff picture** if the season ended today: who's in, how they got in, the first-round matchups and the teams chasing a spot. The standings show a dashed **playoff cut** line.

**Running the playoffs**:

1. **Start the playoffs** once the regular season is over. To put a different team in a spot (for example an ineligible team), change it in the *Who's in* list first. Tick *Put the games on the schedule now* and choose the first date, the days between games and the start time. Every game of every series goes on the schedule.
2. Games a series doesn't need are **cancelled automatically** (and come back if a result is changed). Until then they show as *if necessary* on the website.
3. When a round is over, click **Create the next round**. The winners are paired (re-seeded or by bracket), and their games are scheduled.
4. **Remove the last round** (or *Reset the playoffs* in round 1) undoes a round while none of its games has been played.

Each season keeps the format it started with, so changing the format later only affects future playoffs. The public bracket shows every round, series scores, game results, the rounds still to come and the champion. Seasons whose playoff games were entered by hand still show them as before.

## Suspensions

**Admin → Suspensions → + New suspension**. Choose the team, then the person: a player on the roster, a coach or staff member, or anyone else (type their name and role). Enter the reason, the game where it happened, and the length:

- **Number of games**: the team's next *N* league games after the incident. Postponed, cancelled and exhibition games don't count. If some games were served before you entered it, put them in *Games already served*.
- **Until a date**: every game from the start date through the end date.
- **Indefinite**: every game until the league lifts it.

Games are counted from the schedule automatically, so there is nothing to update after each game. If the schedule runs out, the games left carry over to the next games scheduled. If a suspended player is traded, the rest is served with the new team's games.

While a suspension is in effect:

- The **player profile** shows a *SUSPENDED* badge, the games served (for example 1 of 3) and the next game they miss. Their full suspension history is listed under *Discipline*.
- **Game sheets** (preview and box score) list who is suspended for that game, with *SUSP* next to the player in the lineup and next to the penalty that caused it.
- **Team rosters**, staff lists and the team website show a *SUSP* badge.
- The **scorekeeper console** lists who is suspended before the game starts. Suspended players are left out of the starting lineup and can't be the default starting goalie. If the scorekeeper dresses one anyway, the console asks them to confirm.
- Fans can see every suspension at `/suspensions`, and the API at `/api/v1/suspensions`.

The league can **Lift** a suspension (end it early and keep the games already missed) or **Rescind** it (cancel it completely and remove it from the website, for example after an appeal). Untick *Publish on the website* to keep a suspension internal.

**Penalties to review**: penalties whose length or infraction is marked *Review for suspension* under **Penalty Types** (game misconducts and match penalties by default), match penalties, gross misconducts and any penalty of 20 minutes or more go into a review list on the Suspensions page, with a badge in the menu. Click *Suspend…* (the form is filled in from the penalty) or *No suspension*. Change the minutes under **Settings → Discipline review**. Penalties on a game sheet in the admin panel also have a *Suspend…* button.

Team managers see their own team's suspensions under **Suspensions**; only the league office can create or change them.

## Officials and game sheets

**Admin → Officials** lists the league's referees and linesmen: number, whether they work as a referee or a linesman, level, email and phone, their games this season and their next game. *+ Add an official* adds one. Someone who has worked games stays on the list for the record: untick *Active* instead of deleting them, and they keep their games but aren't offered for new ones.

**Crews.** Each game has up to two referees and two linesmen. Choose them on **Officials → Assign crews**, which lists the games of the next 1, 2 or 4 weeks, or on the game's own page. *Suggest* fills the empty places with officials who are free that day, giving games to those with the fewest so far. Nothing is saved until *Save crews*. An official put on two games close together on the same day is marked, and saving says so. The console shows the crew in its checklist and **Game info** tab; the game page and the API list the referees and linesmen once the game starts. A league without a list of officials can still type their names in the console.

**Signing the game sheet.** Once a game is final, the console shows **✍ Sign the game sheet**: the score, goals by period, shots, penalties and the crew, with a line for each team and one for the referee.

1. **A coach of each team signs.** Tap *Sign*, then the coach's name (the team's staff is listed; for anyone else, choose *Someone else…* and type a name and title), and sign in the white box with a finger, a pen or the mouse. Someone who can't sign on the screen can *Sign with the typed name*.
2. **The referee signs last**, and that makes the result **official**. The console locks: from then on, only the league office can change the game. Until then, *Take off* removes a signature so it can be signed again.

The league office sees the signatures on the game's page, under **Game sheet**. There it can *Make it official* without signatures (for a game sheet signed on paper) or *Clear the signatures* so the sheet is signed again. Reopening the game clears them too. The **Officials** page and the dashboard list the final games from the last week that the referee hasn't signed yet. The public game page shows that the result is official and which referee signed. The signatures themselves are shown only to league staff, never on the website or in the API.

**Incident reports.** In the console, **📝 Incident report** lets the referee or a linesman report a fight, abuse of an official, a match penalty or anything else, from the start of the game until two days after it. They choose what happened and who it is about (a player, picked by number; a coach or staff member; the team; or someone else), pick the penalty it is about if there is one, write what happened and say who is writing. The report goes straight to the **discipline review** on the Suspensions page, next to the penalties waiting there, and the league's admins get an alert. Teams don't see reports.

The league office reads each report and decides:

- **Suspend…** opens the suspension form filled in from the report. Saving the suspension closes the report. If the suspension is deleted later, the report goes back to the review.
- **No suspension** closes it, with an optional note. The penalty it is about leaves the review list too.

The office can also add a report on a game's page (*+ Add a report*), for example one that came by email.

## Game recaps and score images

**Recaps.** A few seconds after a game goes final, the site writes a news story about it from the game sheet: a headline, a summary for the news list and link previews, and the story (the result, who scored and when, the goalies, the shots and the power play, the career milestones players reached, and the standings or the playoff series). Under the story come the three stars, each team's next game, the scoring period by period and a link to the box score. On the site the story is tagged **Game Recap**, the news page has a **Game recaps** tab, each team's news includes the recaps of its games, and the game page links to its recap.

- **Draft or published** (League office → News → *Game recaps*): *Write a draft for me to publish*, *Publish it right away*, or *Don't write recaps*. The dashboard says when recaps are waiting, with a link to them. The game's page in the office (**Recap and score images**) shows its recap with *Publish*, *Write it again* and *Edit the story*.
- **Kept right.** While a recap is as the site wrote it, the site writes it again when the game sheet changes: a goal fixed, the three stars picked, the attendance typed in. Once someone edits the story, it's theirs and the site leaves it alone; the game's page in the office says when the game sheet has changed since. *Write it again* replaces the story with a fresh one from the game sheet.
- **Not played after all.** A game marked postponed, cancelled or scheduled again, or deleted, takes the site's story with it; a story someone edited stays. A game reopened to fix its sheet keeps its story until it's final again.
- **Deleted stays deleted.** A recap the office deletes isn't written again. *Write a recap* on the game's page writes one whenever the office wants one, also when recaps are off.
- **Written by Claude.** With an Anthropic API key on the server (the `ANTHROPIC_API_KEY` variable) and *Who writes them* set to *Claude*, Claude writes the headline, the summary and the story from the same facts, and is told to use only those facts. The three stars, the next games and the scoring under the story stay the site's own. Each recap is one request to the Anthropic API, billed to that account. If Claude can't write one (no key, a refused key, no credit, the service busy), the site writes it, and the game's page in the office says why. Claude writes with the newest Claude Opus model the key can use, or the model `RECAP_MODEL` names. Requests allow Anthropic's server-side fallback: a request the model declines is answered by another model Anthropic picks; an account without that is asked again without it.

**Score images.** Every game has two pictures, drawn by the site: `/games/<id>/share.png` (1200 × 630, for Facebook, X and link previews) and `/games/<id>/square.png` (1080 × 1080, for Instagram). They show the teams' logos and colours, the score (the start time for a game still to come, the period for a game being played), the records or the series, the three stars, the arena and the attendance.

- **Posting them.** The game's page in the office shows both: open one and save it. A recap uses the wide one as its picture, and a link to a game shared anywhere (Facebook, X, messaging apps) shows it.
- **Up to date.** A picture changes when the game does. Its address carries a version, so a link shared after a goal shows the new score.
- **Logos.** A team logo or league logo uploaded as a PNG file is drawn in. Other kinds of logo (JPEG, GIF, WebP, SVG, or a link to another site) show as the shield or badge the site draws for a team without a logo. A PNG with a transparent background, at least 400 pixels across, looks best.
- **Limits.** Drawing a new picture takes a moment, so one internet address can have 40 new pictures drawn a minute, and everyone together 160 (`SHARE_IMAGES_PER_MINUTE` sets the first; the second is four times it). Pictures already drawn come from memory.

The demo league has recaps of its last 10 games, published.

## Records, milestones and awards

**Records** (`/records`, in the More menu): the league's best careers, seasons and games, counted from the final games on the site. The regular season and the playoffs each have their own book; exhibition games never count.

- **Career**: points, goals, assists, penalty minutes, goalie wins and shutouts (the top 10).
- **One season** (in the playoffs, one playoff year): goals, assists, points, power-play and short-handed goals, plus/minus, penalty minutes, goalie wins and shutouts, and in the regular season the goals-against average and save percentage of goalies who played at least 40% of the season's games (the top 5). A season still being played is marked *so far*.
- **One game**: goals, assists, points, saves, goals by a team and the biggest win.
- **Teams**: the most points, wins and goals in a season, the fewest goals against (whole seasons only) and the longest winning streak; in the playoffs, championships and the most playoff wins in one year.
- Ties share a place, listed in the order they happened: whoever got there first comes first.

**Milestones.** The site spots them as they happen, the regular season and the playoffs apart.

- **Career milestones**: a first goal, point, win and shutout, then every 25th goal, 50th assist, 50th point, 100th game, 25th win and 5th shutout. In the playoffs: every 10th goal, 25th assist and point, 50th game, 10th win and 5th shutout.
- **Big nights**: a hat trick (or more goals) and a five-point game (or more points).
- **Where they show**: during the game, the game page tags each goal with what it made, and lists the game's milestones beside the box score. A player's page lists their milestones and awards, the records page the latest ones, and a game's recap tells its career milestones.
- **Careers that started before the site.** The records and career totals count the games on the site. If the league played seasons before its first season on the site, the site doesn't know where its veterans' careers started, so career milestones are only for players who joined after that first season (big nights are for everyone). If the site has every game the league has played, tick *This site has every game the league has played* (League office → **Awards & Records**): every player then gets career milestones, and the records page says the records go back to the league's first season.

**Awards** (`/awards`, a season at a time; `/awards/<id>` has an award's winners season by season).

- **The stats decide** the League Champion (the playoffs), the Regular-Season Champion (first place), the Scoring Champion (the most points; a tie goes to more goals), the Top Goal Scorer and the Top Goaltender (the lowest goals-against average among goalies who played at least 40% of the games). The office can add others the stats decide: the top scorer on defence, the best save percentage, the most wins and the playoff scoring leader. While that part of the season is being played, the page shows who is leading; the winner is decided when it is over. Players tied share the award.
- **The league office names** the other winners (League office → **Awards & Records**): Most Valuable Player, Top Defence Player, Rookie of the Year, Playoff MVP, Sportsmanship Award and Coach of the Year to begin with. Choose the season, then the player (with their team), the team, or the person (a coach, an official, a volunteer), and a note shown with the winner. During the season, an award still to be named shows *To be announced*.
- **Settling a tie, or another pick.** A winner the office names for an award the stats decide takes the stats' place that season. *Remove* gives it back to the stats.
- **The award list.** Rename, reorder, describe or add awards. Untick *Given* for an award the league doesn't give any more: its past winners stay on the site. Deleting an award deletes its winners too.

The demo league has every game it has played on the site, and last season's award winners named.

## Change history and two-step sign-in

### Change history

**Change History** (League office → League, admins only) lists every save made in the league office, newest first: who made it, their role, when, and where it was made when the page doesn't say (the scorekeeper console, a file import, a password reset, Users & Access, My Account). Then what changed, in sentences, with what each field was and is now: *Changed a goal by Tyler Ryan from Sawyer Mills (STB, 3rd 6:36) in STB at WBK, Sun, Nov 29 · Second assist: none → Riley Singh*.

- **What's in it**: games and scores (results, times and dates, goals and penalties; lineups and shots once a game is final), rosters and players, team staff, suspensions, teams, seasons and divisions, awards, settings, and office accounts (roles, a password changed, two-step sign-in turned on or off, never a password, key or code).
- **What isn't**: the clock running during a game, fans' own accounts, the demo's live games, and what the site does by itself (recaps, backups, pass renewals). A save that fails part way leaves nothing in the history, as it leaves nothing in the league.
- **Finding something**: filter by area (games and scores, rosters and players, suspensions, and so on), by person and by dates. A game's, a player's and a suspension's page in the office shows its 5 latest changes and links to the rest. A person's name links to everything they changed.
- Deleting a game is one line: its goals, penalties and lineups went with it. The history still names what was deleted since.

The demo league has a few days of changes: a missed assist added from the console, a shots correction, a new number, a game moved and a note on a suspension.

### Two-step sign-in

After the password, a 6-digit code from an app on the person's phone. Google Authenticator, Microsoft Authenticator, 1Password, Authy and most phones' password managers work. Someone who has the password but not the phone can't sign in.

- **Setting it up** (My Account → Two-step sign-in): type your password, scan the QR code with the app (or type the key shown under it), then type the code the app shows. Other devices signed in to the account are signed out. Then save the 10 **backup codes**: each signs you in once without the phone. They are shown only then. Make new ones under My Account at any time; the old ones stop working.
- **Signing in**: the password, then the code. Each code works once. Five wrong codes stop the sign-in and email the account, since someone has its password, and wrong codes count toward the sign-in limit like wrong passwords. The code step waits 10 minutes.
- **A new phone**: My Account → **Set up on a new phone**. The old phone keeps working until the new one is set up.
- **The league's rule** (Users & Access → Two-step sign-in): each person chooses, required for league admins, or required for every office account. An admin can require it once their own account has it. Someone it's required of can open only My Account until they set it up, and can't turn it off.
- **A lost phone**: sign in with a backup code. Lost those too? A league admin chooses **Turn off** next to the account on Users & Access, which also signs it out everywhere, and the person sets it up again.
- **The only admin, locked out**: run `npm run two-step-off -- you@example.com` on the server. On Railway, where the data is on the service's volume, add the variable `TWO_STEP_OFF` with the account's email and deploy: the site turns two-step sign-in off for it when it starts. Sign in, set it up again, then delete the variable. It acts once: setting two-step sign-in up again keeps it on while the variable is still there. Both ways are in the change history.
- A password reset link doesn't get past two-step sign-in: after choosing a new password, you sign in with it and a code.

## Widgets, API and calendars

- **Widgets** (`/embed/scoreboard`, `/embed/standings`, `/embed/schedule`, `/embed/leaders`, `/embed/news`): copy the iframe code from **Admin → Widgets & API** and paste it into any site (WordPress, Wix, Squarespace). Widgets update live.
- **JSON API** (`/api/v1/...`): read-only and CORS-enabled. Covers league, teams, standings (with each team's clinched or eliminated mark), schedule, scoreboard, games, stats, players, news, playoffs (format, seeds and bracket), drafts, transactions, public lists, suspensions and roster moves (`/api/v1/roster-moves?team=<slug>`). Games carry their `stream_url`; once a game starts, its `referees` and `linesmen`; and `official` once the referee has signed the game sheet. Live streams (Server-Sent Events) are at `/api/live?games=1,2` for games and `/api/live?draft=1` for a draft.
- **Calendars**: `/schedule.ics` and `/teams/<slug>/schedule.ics` can be subscribed to in Google, Apple or Outlook calendars. Events use team names, the rink's address and the stream link. Times are written in UTC, so every calendar shows them in its own time zone. A game with no time yet is an all-day event. Calendars check for changes every 6 hours.
- **CSV export**: on the schedule and stats pages.

---

## Deploying

Any host that runs Node 22 works. With **Railway**:

1. Create a service from this repository. The start command is `npm start`.
2. Add a **volume** mounted at `/data` and set `DATA_DIR=/data`. The database and uploaded logos and photos are stored there.
3. Set `DEMO_DATA=false`, `ADMIN_EMAIL` and `ADMIN_PASSWORD` before the first start. A site that started with the demo can remove it later: see [Started with the demo? Remove it](#started-with-the-demo-remove-it).
4. Add your domains, including team custom domains, under the service's **Domains** settings.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `DATA_DIR` | `./data` | Where the SQLite database and uploads live |
| `DEMO_DATA` | `true` | `false` creates a blank league on first start |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | demo logins | First admin account |
| `DEMO_SIMULATOR` / `DEMO_SPEED` | off / `1` | Auto-play today's games (demo only; never once the demo is removed) |
| `REMOVE_DEMO_DATA` | off | `1` removes the demo league when the site starts, once, keeping the league office's accounts and a copy from before (see [Started with the demo? Remove it](#started-with-the-demo-remove-it)) |
| `TRUST_PROXY_HOPS` | `1` | Proxies in front of the app (Railway has one); used to find visitors' addresses for the sign-in limit |
| `LIVE_MAX_CLIENTS` | `5000` | Most open pages that get live updates at once. Past this, visitors get pages without live updates and their browser tries again every 30 seconds. Signed-in league staff (scorekeepers, the draft room) always get them; fans count like other visitors |
| `RESEND_API_KEY` | none | Sends email through Resend. Without it, emails wait in the office's outbox (see [Email](#email)) |
| `MAIL_FROM` | none | The address emails come from, at a domain verified in Resend |
| `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_STREAM_TOKEN` | none | Game video through Cloudflare Stream (see [Game video](#game-video)). Without them, the demo cameras play a sample video and other cameras wait |
| `STRIPE_SECRET_KEY` | none | Video passes paid through Stripe (see [Video passes](#video-passes)). Without it, the demo league sells passes through a demo checkout, and other leagues can't sell them |
| `STRIPE_WEBHOOK_SECRET` | none | Only for a notice address made by hand in Stripe's Dashboard; **Connect** sets one up itself |
| `ANTHROPIC_API_KEY` | none | Lets Claude write the game recaps (see [Game recaps and score images](#game-recaps-and-score-images)). Without it, the site writes them |
| `RECAP_MODEL` | newest Claude Opus | The Claude model that writes recaps |
| `RECAP_DELAY_MS` | `4000` | How long after a change to a final game its recap is written (four times as long when Claude writes them), so a burst of changes makes one recap |
| `SHARE_IMAGES_PER_MINUTE` | `40` | New score pictures one internet address can have drawn in a minute; everyone together, four times that |
| `TWO_STEP_OFF` | none | An office account's email: turns its two-step sign-in off when the site starts, once, for an admin locked out (see [Two-step sign-in](#two-step-sign-in)). Delete it once they're back in |

### Backups

Every night the site saves a copy of its database in `DATA_DIR/backups` and keeps the last 7. On **Settings & Branding → Backups**, the league office can download any of them, or a fresh copy made on the spot. Keep a downloaded copy somewhere other than the server as well. The copies hold the data (teams, players, games, stats, news and accounts). Logos and photos are files in `DATA_DIR/uploads`: copy that folder to keep them too.

To restore a copy, stop the service, put the copy in place of `DATA_DIR/league.db`, delete `league.db-wal` and `league.db-shm` next to it if they are there, and start the service again.

### Speed

- Pages, styles and data are sent compressed: the 200 KB schedule page arrives as about 10 KB.
- The fonts (Inter and Barlow Condensed, under the SIL Open Font License) are served by the site itself, so pages don't wait on another site, and visitors' browsers don't contact Google.
- Standings and stats are worked out once and kept until the games they count change. A shot, goal or penalty in a game being played leaves them in place until the game is final. A change to one season's games leaves the other seasons' as they are.
- Everyone watching a live game gets the same box score, built once after each change.
- Each open page with live scores holds one connection to the server. A browser that stops reading, like a phone that lost its signal, is disconnected and reconnects when it can. `LIVE_MAX_CLIENTS` caps the number of connections.

### Security

- Passwords are stored as scrypt hashes, and sessions as hashes of their tokens. Changing a password signs that account out on its other devices.
- Links sent by email (confirming an address, choosing a new password) are stored as hashes too. Each works once, only the newest one works, and it stops working when the account's email address changes. Password links expire after an hour.
- Fan accounts can't open the league office, and count like any visitor for live updates.
- After 8 failed sign-ins to one account, or 20 from one address, sign-in is paused for 15 minutes. Wrong two-step codes count as failed sign-ins.
- Two-step sign-in follows the standard every code app uses (RFC 6238). Each code works once, backup codes are kept as scrypt hashes, and turning it on, making new backup codes or turning it off asks for the password again. The setup's QR code is drawn by the site itself, so the key never goes to another service.
- The change history is the league admins' only, and keeps no passwords, keys or codes.
- Team managers can change their own team's games until they are final; after that, only the league office and scorekeepers can. Once the referee signs the game sheet, only the league office can. Games from a past season can be changed only by the league office.
- Signatures are checked strictly when they are saved, so they can be drawn back safely, and only league staff see them.
- Uploaded images are checked by their content, not their name, and served so that they can't run scripts.
- Players' birthdates show only the year on the public site and in the API.
- Video plays only through links the site signs, which expire after 8 hours, so a copied link stops working and the league decides who can watch. A camera's stream key is shown only to the league office and the managers of the teams that play at that rink. Notices from Cloudflare are accepted only with a valid, recent signature.
- Alerts are encrypted for each device and signed with the site's own key, so only that device can read them and the push service knows they come from the site. Alerts are only sent to the browser makers' push services. The link that stops alert emails is signed, so it can't be changed to stop someone else's emails.
- Fans pay on Stripe's own page, so card numbers never reach the site. A pass starts only when Stripe confirms the payment (the site asks Stripe itself, whatever the page or notice says), each checkout makes one pass at most, and Stripe's notices are accepted only with a valid signature less than five minutes old.

## Development

```bash
npm run dev
```

```bash
npm test
```

`npm run dev` restarts the server when its code changes, and reads page templates fresh on every request (`npm start` keeps them in memory). `npm test` runs the stats engine, clinched and eliminated, schedule generator, lists, trades, draft, waivers, daily report, routes, permissions, security, speed, fan account, video, video pass, alert, officials, recap, score image, records, milestone, award, change history and two-step sign-in tests. The two-step tests read the setup's QR code with a reader written from the QR code standard, so the code a phone scans is checked against the standard rather than the site's own drawing. The video tests talk to a stand-in for Cloudflare Stream on the same machine (`CLOUDFLARE_API_BASE` points the site at it), the pass tests to a stand-in for Stripe (`STRIPE_API_BASE`), and the alert tests to a stand-in push service (`PUSH_TEST_ENDPOINT`) that decrypts each alert the way a browser does, and a stand-in for Resend (`RESEND_API_URL`). The Claude tests talk to a stand-in for the Anthropic API (`ANTHROPIC_BASE_URL`).

```
server.js              app setup, team-domain routing, error pages
src/schema.sql         database schema
src/lib/stats.js       standings, skater/goalie/team stats, game summaries
src/lib/clinch.js      clinched and eliminated: who is sure of a playoff spot or first place, and who is out
src/lib/games.js       game operations (events, clock, shots, finals) and live updates
src/lib/live.js        Server-Sent Events hub
src/lib/schedule.js    schedule generator (home dates and game nights)
src/lib/homedates.js   teams' home dates and the matchups setting
src/lib/lists.js       player lists (protected, affiliate, custom)
src/lib/trades.js      trade proposals, approvals and execution
src/lib/draft.js       draft order, picks, clock and board
src/lib/waivers.js     waivers: the rule (places, ages), business days and holidays, claims, the league's decisions
src/lib/digest.js      the daily report to team managers: trades, waivers and suspensions
src/lib/accounts.js    fan accounts: sign-up, emailed links, followed teams
src/lib/mail.js        email through Resend, or the office's outbox
src/lib/notify.js      alerts: who gets which, when they go out, staff alerts, the link that stops emails
src/lib/officials.js   officials: crews, the signed game sheet, incident reports
src/lib/recap.js       game recaps: the facts of a game, the site's own story, keeping it right
src/lib/claude.js      recaps written by Claude (the Anthropic Messages API)
src/lib/records.js     the records book: career, season, game and team records
src/lib/milestones.js  milestones: career totals and big nights, found as games are played
src/lib/awards.js      season awards: what the stats decide, the winners the office names
src/lib/share.js       score images: what they show, drawing them, serving them
src/lib/history.js     the change history: recording each save (database triggers), and telling it in sentences
src/lib/twostep.js     two-step sign-in: setting it up, the code step, backup codes, the league's rule, getting back in
src/lib/totp.js        the codes a phone app shows (RFC 6238) and backup codes
src/lib/qr.js          QR codes, drawn without packages (for the two-step setup)
src/lib/gfx/           drawing without packages: fonts (font.js), shapes and text (raster.js), PNG files (png.js)
src/lib/push.js        sending one alert to one browser (web push: encrypted and signed)
src/lib/video.js       game video: cameras, live video, replays, signed links (Cloudflare Stream or the demo)
src/lib/passes.js      video passes: what each fan may watch, Stripe checkout, renewals, refunds, notices
src/lib/secrets.js     keys the site keeps for itself, such as the one that signs video links
src/routes/            public site, team sites, admin, API, widgets
views/                 EJS templates
public/                CSS, fonts, browser JavaScript (site.js, scorekeeper.js, draft.js, alerts.js), the alerts service worker (sw.js) and the demo video
```
