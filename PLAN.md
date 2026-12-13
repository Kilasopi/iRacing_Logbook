# iRacing_Logbook: plan

Personal iRacing app, harvested from [pit-wall](../pit-wall). Planned 2026-12-13.

## Context
- **pit-wall** (`~/Programming/pit-wall`) was built for team endurance racing with Team MURDER.
  - The team nearly dissolved in 2026, and as of 2026-12-13 it's getting a soft revive.
  - The team features (stint planner, live telemetry in an endurance race) have never had real use, and I've been the only user.
- **iRacing_Logbook** is the personal tool I'll actually use:
  - this week's schedule and upcoming races in my favourite series
  - iRating and SR history
  - analysis of past races ("where did I go wrong")
- **Approach (decided 2026-12-13):** a new sibling repo that harvests the working infrastructure from pit-wall (Postgres, the relay backend, the dashboard scaffold, Garage61, the schedule scraper) and strips the team code. pit-wall stays the team app, and both move forward side by side.
  - *Option considered:* building the personal features inside pit-wall, isolated so they could be lifted out later. I rejected it in favour of a clean personal codebase.
- **Who does the work:** I write the code. Claude reviews and explains, and steps in to migrate files only if I'm stuck and ask.

---

## Part 1: iRacing Data API findings (as of 2026-12-13)

**Bottom line: OAuth2 is live, but no new clients are being issued right now. I don't have an iRacing client, so the Data API is blocked.**

- **OAuth2 is real.** It's at `oauth.iracing.com` and replaced email/password login.
  - The access token is a JWT that lasts about 10 minutes. Send it as `Authorization: Bearer <token>`.
  - The refresh token lasts about 7 days and is **single-use**: store the new one after every refresh.
  - Read `expires_in` and `refresh_token_expires_in` from the `/token` response rather than hardcoding lifetimes.
  - For identity (cust_id), call `/iracing/profile` rather than decoding the JWT.
- **Every flow needs an issued `client_id`.**
  - Authorization Code (PKCE) and `password_limited` both need one.
  - There's no public-client, client-credentials or personal-token route.
- **Issuing new client IDs is paused.**
  - iRacing's support article (last modified 2026-03-23) and the docs' client-registration page both say so.
  - The resumption will be announced on the forums and in release notes. As of 2026-12-13 there's no sign it has resumed.
- **Legacy email/password auth is retired.** It went with the 2026 S1 release on 2025-12-09, so plain login is not a workaround.
- **`password_limited` is the right grant once I have a client.**
  - It's headless, allows up to 3 users, and needs an active subscription.
  - It doesn't enforce 2FA, but device-verification prompts can still show up.
  - The secret and password are both masked as `base64(sha256(value + lowercase(trim(id))))`. The secret is masked with the client_id and the password with the email.
  - Each call takes 2 seconds or more and is rate limited, so call it once at startup.
  - Tokens come from `POST https://oauth.iracing.com/oauth2/token`.
- **How the `/data` API works,** from the forum post "General Availability of /data API" (edited 2025-10-30):
  - **`password_limited` is the intended flow** for members pulling their own data.
  - **Request:** `GET https://members-ng.iracing.com/data/<service>/<method>?...` with `Authorization: Bearer <access_token>`.
  - **Two-step fetch:** the response is `{ "link": "<signed S3 URL>" }`. Then `GET` that link (no auth header) for the JSON. The signed link expires, so fetch it right away and store the JSON, not the link.
  - **Rate limits:** check `x-ratelimit-limit`, `x-ratelimit-remaining` and `x-ratelimit-reset` (epoch) on every call. A 429 means back off until the reset time.
  - **Errors:** standard HTTP codes with a JSON body, for example 401 `{ "error": "Unauthorized" }`. For a 401, refresh the token once, then fail.
  - **Maintenance:** a 503 with `"error": "Site Maintenance"`. The `note` field is optional. Skip the run and retry later rather than crash.
  - **Self-documenting:** `GET /data/doc`, `/data/doc/<service>` and `/data/doc/<service>/<method>` list every endpoint and parameter.
  - **Design for `relay/iracing.js` (later):**
    - `getToken()` (password_limited, masking, refresh rotation)
    - `dataGet(path, params)`: the two-step fetch with a rate-limit check, 401 refresh-and-retry, and 503 skip
    - a sync job that writes to `personal.*`

**Without a client, what still works?**

*Blocked outright:* history from **before I start recording**, meaning official past results, iR/SR charts and lap data.

*Going forward, most of it can be captured locally:*
- **`.ibt` files** (disk telemetry turned on in iRacing). The session info YAML typically includes:
  - `DriverInfo` with every car's `IRating` and `LicString` at the start of the session. Comparing them race to race gives **iR/SR history**.
  - `ResultsPositions` with finishing positions, laps, incidents and fastest laps, if I stay connected until the session ends.
  - My full lap-by-lap telemetry, the base for the **"where I went wrong"** analysis.
- **Garage61:** my laps and telemetry, plus faster drivers' laps to compare against.
- **Borrowing an existing client:** a `password_limited` client allows up to 3 registered users. Someone who already has one could ask iRacing to add me, if iRacing agrees.
- **Not doing:** scraping iRacing or stats sites with login cookies. It goes against the third-party crackdown, and it breaks easily.

**Schedule scraping is fine.**
- pit-wall's scraper reads iRacing's **public** season PDF (`members-assets.iracing.com/public/schedulepdf/SeasonSchedule.pdf`) with no login.
- Tidy-ups for the harvested copy:
  - refresh once a day
  - use an honest User-Agent, for example `iracing-logbook/1.0`, instead of a spoofed `Mozilla/5.0`

**Action:** request a personal `password_limited` client through the forum thread linked from the support article (forums.iracing.com/discussion/93956), and subscribe to it.

| Feature | Blocked? | Route available now |
|---|---|---|
| This week's schedule and favourite series | **No** | The harvested `iRacingScheduleScraper.js` with the 160-minute filter removed |
| iRating and SR history | For past races | `.ibt` from now on; the API later (results carry iR/SR before and after) |
| Past results, laps, incidents | For past races | Garage61 and `.ibt` from now on |
| "Where I went wrong" | Partly | Garage61 and `.ibt` now; the official `lap_data` and `event_log` later |

---

## Part 2: Shared-database rules (same Neon DB as pit-wall, separate schema)

1. **iRacing_Logbook owns a `personal` Postgres schema.** Its first migration is `CREATE SCHEMA IF NOT EXISTS personal;`.
2. **Separate migration tracking.** The harvested `db/migrate.js` writes to `personal.schema_migrations`, not `public.schema_migrations`, so neither app ever applies the other's migrations.
   - Change the `CREATE TABLE IF NOT EXISTS`, `SELECT name FROM` and `INSERT INTO` statements.
   - Create the schema before the tracking table.
3. **Schema-qualify every query** (`personal.favourite_series`). Don't rely on `search_path` from connection options, because Neon's pooled endpoint may not honour them.
4. **Read-only use of pit-wall tables:**
   - `SELECT` from `public.users` for login with my existing account.
   - Optionally read `public.drivers` for my `iracing_id`.
   - Never write to `public.*`, and never add migrations that touch `public`.
5. **No double writers.**
   - pit-wall keeps writing endurance events to `public.race_events` and `public.race_series`.
   - iRacing_Logbook writes its own `personal.*` schedule tables.
6. **Living alongside an active pit-wall:**
   - **`public.users` is a contract.** pit-wall must not rename or drop `users.username` or `users.password_hash` without updating this app. pit-wall's README roadmap notes this.
   - **The ports must differ:** relay 4200 vs 4000, dashboard 5174 vs 5173.
   - **Expect drift in the shared code.** When fixing `iRacingScheduleScraper.js`, `garage61.js` or auth in either repo, check whether the other copy needs it too. A shared package is a later option.
   - **No team features here.** Team stuff goes into pit-wall.
   - **One Garage61 token works for both,** but the rate limits are shared.

---

## Part 3: Migration checklist

Repo: `~/Programming/iRacing_Logbook`. Layout: `relay/`, `dashboard/`, `db/`, plus `.env`, `.env.example` and `docker-compose.yml` at the root.
npm package names must be lowercase, for example `iracing-logbook-relay`.

### Step 1: Repo and environment
- [ ] `git init`, and copy `.gitignore`, `.dockerignore` and `LICENSE` from pit-wall. Check that `.gitignore` still covers `.env` and `node_modules`.
- [ ] New `.env.example`:
  - Keep `DATABASE_URL` (same Neon URL), `JWT_SECRET` (new value), `GARAGE61_ACCESS_TOKEN` and `DASHBOARD_URL`.
  - Ports: `PORT=4200`, dashboard 5174.
  - Add placeholder `IRACING_CLIENT_ID` and `IRACING_CLIENT_SECRET`.
  - Drop `IRACING_EMAIL`/`PASSWORD` (dead), `AGENT_*` and `DISCORD_*`.

### Step 2: Database (`db/`)
- [ ] Copy `db/migrate.js` and `db/package.json` from pit-wall, and make the `personal` schema changes from Part 2.
- [ ] **Don't copy** `schema.sql` or any of pit-wall's 27 migrations.
- [ ] Write the first migrations:
  - `001_create_personal_schema.sql`
  - `002_favourite_series.sql` (`series_id` or `series_name`, `added_at`)
  - `003_series_schedule.sql` (series, week, track, start times, duration)
- [ ] Run `npm run migrate`, then check:
  - only `personal.*` objects appear
  - `public.schema_migrations` is unchanged
  - pit-wall's `db/` still says "No pending migrations."

### Step 3: Relay (`relay/`)
- [ ] Copy as-is from pit-wall: `garage61.js`, `iRacingScheduleScraper.js`, `Dockerfile`, and optionally `specialEventsScraper.js`.
- [ ] `package.json`:
  - Keep express, cors, pg, dotenv, bcrypt, jsonwebtoken and pdf-parse.
  - Keep cheerio only with special events.
  - Drop `ws` and `simple-oauth2`.
- [ ] New `server.js`, built from pieces of **pit-wall's `relay/server.js`**:
  - **Keep** lines 1–86: dotenv, express, the pool with Neon SSL handling, `POST /api/auth/login` and `requireAuth`. Point the login query at `public.users`.
  - **Drop** `register` (single user) and the WebSocket server and `broadcastToDashboards` (about lines 155–183). Use a plain `app.listen`.
  - **Adapt** the schedule refresh block (about lines 374–428):
    - remove the 160-minute filter (`qualifies()` in the scraper)
    - write to `personal.series_schedule`
    - add `GET /api/schedule?week=` and favourite-series CRUD routes
  - **Optional:** the special events block (about lines 457–587), writing to `personal.*`.
  - **Rework** the Garage61 route (around line 1164) for "my laps".
  - **Drop** all team routes: drivers, entry-drivers, session-history, signups, teams, votes, locks, availability blocks, roster, race-settings, registered-races, claim-driver.
  - Put routes in `relay/routes/*.js` from the start.

### Step 4: Dashboard (`dashboard/`)
- [ ] Copy the scaffold:
  - `package.json`, `vite.config.*` (port 5174; keep the no-store plugin only if you use a tunnel), `components.json`, `jsconfig.json`, `index.html`, `.oxlintrc.json`, `Dockerfile`, `public/`
  - `src/main.jsx`, `src/index.css`, `src/App.css`
- [ ] Copy as-is:
  - `src/lib/utils.js`, `relay.js`, `carClasses.js`, `carModelImages.js`, `carTypes.js`
  - `src/components/ui/*` (including `cars/`), `ColorSwatch`, `ThemePalette`, `HelpPopover`, `RequireAuth`
  - hooks: `useAuth`, `useTheme`, `useTimeZone`
- [ ] Copy and strip:
  - `NavBar.jsx`: remove `useAgentSocket`, `useRelaySocket`, `useTeamSlugs`, the team links and the live badges. Links become Home, Schedule, Ratings and Races.
  - `LoginPage.jsx`: remove the signup link.
  - `Schedule.jsx`: remove `EventSignups`; add favourite filtering and a "this week" view.
  - `useRaceEvents` and `useSpecialEvents`: point them at the new endpoints.
- [ ] New `App.jsx`: `/login`, `/` (personal home) and `/schedule`, plus placeholders for `/ratings` and `/races`.
- Leave behind:
  - the RaceView pages, Races pages, TeamSelect, Spectate, Drivers, Signup and ClaimProfile pages
  - the team, race-event, live and agent hooks
  - `lib/agent.js`, `host.js` and `slug.js`
  - the datacards and the signup/roster components

### Step 5: Compose and launch
- [ ] `docker-compose.yml`: only `relay` and `dashboard`, on the new ports.
- [ ] Cloudflared only if remote access is wanted, with its own hostname.
- [ ] `.claude/launch.json` with `dashboard` and `relay` on the new ports.

### Not carried over (pit-wall keeps them)
- `agent/`, `collector/` and `shared/` (live telemetry)
- the Discord notifier
- the multi-team logic

---

## Part 4: Personal feature build order
1. **Schedule:** this week's schedule, favourite series and upcoming weeks.
2. **Garage61 "my laps":** recent sessions, best and average laps, consistency.
3. **`.ibt` import:** parse after each race. Python with `pyirsdk` fits, as a side tool writing into `personal.*`.
   - iRacing saves `.ibt` files on the gaming PC in `Documents\iRacing\telemetry\`. Sync that folder to the dev PC with **Syncthing**.
   - Later: a small uploader on the gaming PC that sends new files to the relay over the Cloudflare tunnel.
   - Files are tens to hundreds of MB per race, so store parsed results, not raw files.
4. **When an iRacing client arrives:**
   - `relay/iracing.js` (see Part 1)
   - a sync job for `results/search_series`, `results/get`, `results/lap_data`, `results/event_log` and `member/chart_data`
   - then the iR/SR charts and per-race analysis pages

## Before you start (non-code)
- [ ] Request an iRacing `password_limited` client (Part 1 action).
- [ ] Turn on disk telemetry in iRacing on the gaming PC.
- [ ] Set up Syncthing for the telemetry folder.

## Done already
- [x] pit-wall README roadmap entry for this split, and the `public.users` contract (pit-wall commits `99f86f4`, `e33d623`)

## Verification
- **DB:** `npm run migrate` creates only `personal.*` objects, and pit-wall's migrations still show nothing pending.
- **Relay:**
  - logging in with the existing pit-wall account works
  - `GET /api/schedule` returns this week, including series shorter than 160 minutes
  - the Garage61 route returns my laps
- **Dashboard:**
  - the new dashboard (5174) and pit-wall's (5173) both load side by side
  - login, the schedule page and favourite filtering work
  - there are no requests to the agent websocket
- **Isolation:** after one refresh cycle of both relays, `public.race_events` still holds only endurance events, and `personal.series_schedule` holds everything.

## Sources
- [iRacing: OAuth Client Credentials](https://support.iracing.com/support/solutions/articles/31000177790-oauth-client-credentials)
- [iRacing OAuth docs: access token](https://oauth.iracing.com/oauth2/book/access_token.html)
- [iRacing OAuth docs: auth overview](https://oauth.iracing.com/oauth2/book/auth_overview.html)
- [iRacing OAuth docs: token endpoint](https://oauth.iracing.com/oauth2/book/token_endpoint.html)
- [iRacing: Legacy authentication retirement](https://support.iracing.com/support/solutions/articles/31000173894-enabling-or-disabling-legacy-read-only-authentication)
- [go-iracing (password_limited usage)](https://github.com/rubenv/go-iracing)
