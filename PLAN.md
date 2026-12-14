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
  - refresh once a day (skip when the `ETag` hasn't changed)
  - use an honest User-Agent, for example `iracing-logbook/1.0`, instead of a spoofed `Mozilla/5.0`

**Action:** request a personal `password_limited` client through the forum thread linked from the support article (forums.iracing.com/discussion/93956), and subscribe to it.

| Feature | Blocked? | Route available now |
|---|---|---|
| This week's schedule and favourite series | **No** | The rewritten `iRacingScheduleScraper.js` (Step 3): every series, every season |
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

### Step 1: Repo and environment (done 2026-12-13)
- [x] `git init`, and copy `.gitignore`, `.dockerignore` and `LICENSE` from pit-wall. Check that `.gitignore` still covers `.env` and `node_modules`.
- [x] New `.env.example`:
  - Keep `DATABASE_URL` (same Neon URL), `JWT_SECRET` (new value), `GARAGE61_ACCESS_TOKEN` and `DASHBOARD_URL`.
  - Ports: `PORT=4200`, dashboard 5174.
  - Add placeholder `IRACING_CLIENT_ID` and `IRACING_CLIENT_SECRET`.
  - Drop `IRACING_EMAIL`/`PASSWORD` (dead), `AGENT_*` and `DISCORD_*`.
  - `DASHBOARD_URL` isn't read by anything yet (pit-wall's relay never used it). Kept for CORS later.
- [x] Real `.env` with a newly generated `JWT_SECRET`, not pit-wall's.

### Step 2: Database (`db/`) (done 2026-12-13)
- [x] Copy `db/migrate.js` and `db/package.json` from pit-wall, and make the `personal` schema changes from Part 2.
  - The runner itself runs `CREATE SCHEMA IF NOT EXISTS personal` before creating `personal.schema_migrations`, so `001` is a no-op that documents the schema.
- [x] **Don't copy** `schema.sql` or any of pit-wall's 27 migrations.
- [x] Write the first migrations:
  - `001_create_personal_schema.sql`
  - `002_favourite_series.sql`: `series_name TEXT PRIMARY KEY`, `added_at`. Keyed by name because the schedule PDF has no series IDs (its links carry season IDs, which change every season). From migration 005 on, `series_name` holds the series key from Step 3, not the raw title.
  - `003_series_schedule.sql`: one row per series per week. `series_name`, `category`, `week_start DATE`, `week`, `track`, `length_minutes` and `length_laps` (both nullable, one or the other), `car_classes TEXT[]`, `start_times TIMESTAMPTZ[]`, `updated_at`, and `UNIQUE (series_name, week_start)` for the refresh upsert.
  - `004_series_cadence.sql`: `interval_minutes`, `offsets_minutes INTEGER[]` and `cadence_text` (see the cadence notes in Step 3).
  - Never edit an applied migration. Add a new one instead.
- [x] Run `npm run migrate`, then check:
  - only `personal.*` objects appear
  - `public.schema_migrations` is unchanged
  - pit-wall's `db/` still says "No pending migrations." (27 files, 27 recorded rows)

### Step 3: Relay (`relay/`)
- [x] Copy as-is from pit-wall: `garage61.js`, `iRacingScheduleScraper.js`, `Dockerfile` (now `EXPOSE 4200`) and `specialEventsScraper.js`.
- [x] `package.json`: named `iracing-logbook-relay`, `main: server.js`, `start` and `dev` (nodemon) scripts.
  - Keep express, cors, pg, dotenv, bcrypt, jsonwebtoken, pdf-parse and cheerio (needed by `specialEventsScraper.js`).
  - **Decided 2026-12-13:** keep `ws` and `simple-oauth2` for the special events work, though nothing requires them yet.
- [x] Structure (done 2026-12-13):
  - `server.js`: dotenv first, express, cors, mounts routers, `app.listen(PORT || 4200)`.
  - `db.js`: the pool with Neon SSL handling (matches `sslmode=require` or `verify-full`).
  - `auth.js`: `POST /api/auth/login` (reads `public.users` only; 400 if username or password is missing) and `requireAuth`.
  - `routes/*.js`: one `express.Router()` per feature, requiring `pool` from `../db`, mounted behind `requireAuth`.
  - **Dropped** `register` (it wrote to `public.users`), the WebSocket server and `broadcastToDashboards`, and every team route.
- [x] Login works with the existing pit-wall account. Usernames are case-sensitive (`Kilasopi`).
- [x] `routes/favourites.js`: `GET`, `POST` (201 new, 200 existing, 400 blank) and `DELETE /api/favourites/:seriesName` (204, 404) on `personal.favourite_series`.
- [x] **Scraper rewrite** (`iRacingScheduleScraper.js`, done 2026-12-13), checked against the 2027 S1 preliminary PDF (142 series, 1,666 weeks) and the 2026 S4 Week 13 PDF (50 series):
  - Split into `fetchScheduleText()` (network), `parseSchedule(text)` (pure, testable on a saved text dump) and `parseCadence(text)`.
  - **Series titles come from the table of contents**, not the "Season" text. Some titles have no "Season" (Chili Bowl, Porsche Supercup qualifiers) or write it as `2027 - Season 1`, and missing one attaches its weeks to the previous series.
  - Heat racing lengths are `H:8L C:10L F:50L` or `H:12M F:25M`; the feature (`F:`) is stored.
  - Only the Chili Bowl's dated one-off cadence is left unparsed (stored as `cadence_text` only).
  1. Drop blank lines, the `-- N of M --` page markers (180 of them, some in the middle of blocks) and the page-number line just before each marker.
  2. Split into sections on the six exact heading lines: `OVAL`, `SPORTS CAR`, `FORMULA CAR`, `DIRT OVAL`, `DIRT ROAD`, `UNRANKED`. Match only these. `SRX` on its own line is a car name, not a heading.
  3. Split sections into series on `/\d{4} Season/`, not the hardcoded `"2026 Season"`. Skip `X Class Series (...)` subheadings.
  4. Series name: remove only `\d{4} Season( \d+)?` and stray dashes. **Keep "Fixed"**, normalised to `Name - Fixed`, because fixed and open versions are separate series and would collide on the unique key.
  5. Cars: from the title line to the `-->` ratings line. Cadence: the line after `-->` (it doesn't always start with "Races").
  6. Weeks: `Week N (YYYY-MM-DD) Track`. Return `anchorDate` for `week_start`. Join each week block into one string and read `/(\d+)\s+laps\b/` and `/(\d+)\s+mins\b/`. The `(YYYY-MM-DD HH:MM 1x)` line is the in-game date, not the race time.
  7. Cadence: about 40 formats. Interval lines go to `interval_minutes` + `offsets_minutes`; fixed-day lines go to `start_times`; anything unparsed keeps only `cadence_text` and gets logged.
     - **Offsets count from 00:00 GMT and are always smaller than the interval.** "every 30 min at :15 and :45" is 30 with `{15}`. "every odd 2 hours on the hour" is 120 with `{60}`.
  8. Remove `qualifies()`, and send `User-Agent: iracing-logbook/1.0`.
  - Test against a saved text dump of the PDF before fetching the live one.
- [x] Schedule refresh (`scheduleRefresh.js`, done 2026-12-13): checks on startup and hourly, downloads only when the saved schedule is over a day old (so nodemon restarts don't refetch). One upsert per run on `(series_name, week_start)`, then deletes future weeks the PDF no longer lists; past weeks are kept. Skips saving if fewer than 20 series parse. `SCHEDULE_REFRESH=off` disables it.
- [x] `routes/schedule.js` (done 2026-12-13), behind `requireAuth`:
  - `GET /api/schedule?date=&category=&favourites=true`: each series' week running on `date` (default today, GMT), i.e. its latest `week_start` on or before it and within 7 days, with `is_favourite` and `next_race_at` (falls back to next week's start times for fixed-day series).
  - `GET /api/schedule/series`: every series name and category, for a favourites picker.
  - `GET /api/schedule/series/:seriesName`: every week of one series, for "upcoming weeks".
  - `next_race_at` for interval series doesn't check that the week is still running; on a season's last day it can point past the end.
- [ ] **Scraper follow-up from the 2026-12-15 check** (`iRacingScheduleScraper.js`). Written on another machine before the 2026-12-13 rewrite above was pushed, so some points may already be covered: check each against the current code. **This now blocks the whole schedule:** the final 2027 S1 PDF went live on 2026-12-15 (Last-Modified 16:10 GMT, 150 series). The current scraper only matches `"2026 Season"`, only reads `SPORTS CAR`, and keeps only races of 160 minutes or more, so it finds almost nothing. It has to work for **any season and every series**, because series come and go between seasons. Checked on 2026-12-15 against both the 2026 S4 PDF (155 series) and the 2027 S1 PDF (150 series):
  1. **Clean the lines.** Trim them, then drop blank lines and the `-- N of M --` page markers. Only drop a bare-number line (the page number) when it comes **right before** a page marker.
     - Endurance lengths are written the same way: `180` on one line, `mins` on the next. Dropping every number-only line loses every endurance length.
  2. **Take series titles from the table of contents, not a `Season` regex.**
     - The contents are the lines before the first exact `OVAL` line that contain dot leaders (`. . .`). Strip the dots and the trailing page number from each.
     - Those lines give, in order: section headings (the six below), `X Class Series (SECTION)` subheadings, then series titles. Category and class come from that order.
     - Then split the body on **exact matches** of those titles. In both PDFs every title matched exactly one body line, with none missing and none duplicated.
     - **Why:** some titles have no `\d{4} Season`, so a regex split misses them. Their weeks then get stuck onto the previous series: Porsche Esports Supercup's May–June 2026 weeks ended up on the end of LMP3 Trophy. Titles that break a regex:
       - `Porsche Esports Supercup Global Open Qualifiers` (no year, in both PDFs)
       - `2026 THE Production Car Challenge` (year first)
       - `2026 iRacing Chili Bowl Nationals Presented by SimpleTire`
       - `AMSOIL USAC Sprint Car 2027 - Season 1` (dash before "Season")
  3. **Sections:** the six exact heading lines are `OVAL`, `SPORTS CAR`, `FORMULA CAR`, `DIRT OVAL`, `DIRT ROAD` and `UNRANKED`. `SRX` on its own line is a car name, not a heading.
  4. **Two names per series:** keep the full PDF title for display, and build a **series key** for matching (favourites, and the same series across seasons). A key built this way matched 148 series across S4 and S1 with no collisions. In this order:
     1. Normalise every dash to ` - `, for example `Formula C -Dallara F3 Series by Thrustmaster-2027 Season 1-Fixed`.
     2. Remove `\d{4}\s*-?\s*Season(\s+\d+)?` and a leading year (`2026 THE Production Car Challenge`).
     3. Remove `by …` and `Presented by …` up to the next ` - ` or the end of the title. Sponsors change between seasons: Mini Stock Rookie and Micro Sprint Rookie dropped "by Thrustmaster", Formula Vee dropped "by trophi.ai", Super Formula Lights dropped "by RSS", and Dallara F3 added "by Thrustmaster".
     4. Remove **every** `Fixed`, then add one ` - Fixed` back if there was one. `NASCAR Tour Modified Series - Fixed - 2026 Season 4 - Fixed` has it twice. Open and fixed versions are separate series.
     5. Keep words that come after "Season" in year-long series. `NASCAR iRacing Series - 2026 Season Open` and `… Season Fixed` are two series, and so are the `- Lates` and other WoO PQS variants.
     6. Collapse stray dashes and spaces.
  5. **Cars:** from the title line to the `-->` ratings line. **Cadence:** the line after `-->`, which doesn't always start with "Races".
  6. **Weeks:** `Week N (YYYY-MM-DD) Track`.
     - Each week starts at **00:00 GMT on its date** and ends where the next week starts, not 7 days later. Endurance series date their weeks on the race weekend (Fri 18 or Sat 19 Dec), not Tuesday.
     - For the length, join the week block into one string and read `/(\d+)\s+laps\b/` and `/(\d+)\s+mins\b/`.
     - The `(YYYY-MM-DD HH:MM 1x)` line is the in-game date, not the race time.
     - A wrapped track name continues on the next line, before the `(` in-game-date line.
  7. **Cars or tracks that change per week:** Ring Meister and Draft Master change cars every week (Draft Master changes tracks too).
     - Ring Meister's series car line reads `See race week for cars in use that week.`. The week's cars sit between the `Week N` line and the `(` in-game-date line, where a wrapped track name would go: week 1 is `…Nordschleife - Industriefahrten` then `Radical SR10`.
     - When the series car line says "See race week", treat those in-between lines as that week's `car_classes`, not as track text.
     - Draft Master uses the same layout (checked). Its week cars wrap across several lines, for example `[Legacy] NASCAR Cup Chevrolet Impala COT -` then `2009`, so join them before splitting on commas.
  8. **Cadence:** about 40 formats. Interval lines go to `interval_minutes` + `offsets_minutes`; fixed-day lines go to `start_times`; anything unparsed keeps only `cadence_text` and gets logged.
     - **Offsets count from 00:00 GMT and are always smaller than the interval.** "every 30 min at :15 and :45" is 30 with `{15}`. "every odd 2 hours on the hour" is 120 with `{60}`.
     - Wording seen: `:15 & :45`, `:15 and :45 past`, `at :15 after`, `Races on every hour on the hour | Qualifying every hour at :30`, `Open Qualifier every hour at :15 after - Race every hour at :45 after`, `every other Saturday at …` (every other weekend), and `Races on Wednesday and Saturdays at 14 and 19 GMT`.
  9. **Never use the year in a title to filter.** 2027 S1 weeks 1–3 are 15, 22 and 29 Dec **2026**. Some leftover `2026 Season` series are still in the 2027 S1 PDF with only past weeks (Nürburgring Endurance Championship, Creventic, DTM), and filtering by date drops those on its own.
  10. Remove `qualifies()`, and send `User-Agent: iracing-logbook/1.0`.
  - **Optional season ID:** each series title in the PDF links to `members-ng.iracing.com/web/racing/official/series-list/<id>/go-racing` (150 links, ids around 6706–6711). The id is most likely a **season** id, so it changes every season and can't be the key across seasons.
    - pdf-parse 2.4.5's `getPageLinks()` crashes (`t.getViewport is not a function`). Searching the raw PDF bytes for `/URI(...)` works.
  - **Logos are not in the PDF.** It has one image, the page-1 banner. They're on `iracing.com/series/` as `s100.iracing.com/wp-content/uploads/YYYY/MM/<slug>-feature.jpg`, linked from `iracing.com/series/<slug>/` pages. The filenames are typed by hand and there's no numeric id, so match by name. Plan: a small hand-kept map for favourite series only. Season pages exist at `iracing.com/seasons/2027-s1/` (not looked at yet).
  - **Test fixtures:** test against saved text dumps of the S4 and 2027 S1 PDFs before fetching the live one. Expect 155 and 150 series, with every contents title found once in the body.
- [ ] **Migration 005** (don't edit 002/003, they're applied): add `series_title TEXT` (the full PDF title, for display) to `personal.series_schedule`, and store the series key in `series_name`.
  - Favourites keep only the key. A favourite that isn't running this season shows as "not running this season" and is never deleted.
  - Old weeks stay as history, so the key also makes "this series over past seasons" possible.
  - Optionally add a `season` label (for example `2027 S1`) and the season id.
- [ ] **Schedule refresh follow-up** (from the 2026-12-15 check; the refresh itself is done above):
  - Daily rather than weekly, because iRacing re-issues the PDF (it changed on 2026-12-15, the day the season started).
  - Send the stored `ETag` (`If-None-Match`) or compare it, and skip parsing when nothing changed. The PDF is about 500 KB.
- [ ] **Optional:** special events (pit-wall lines 457–587), writing to `personal.*`.
- [ ] **Rework** the Garage61 route (pit-wall line 1164) for "my laps".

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
  - Pass variables with `env_file: .env`. Inside the container, `server.js` looks for `/.env`, which won't exist, and dotenv quietly skips it.
  - If the build context is `./relay`, add a `relay/.dockerignore` with `node_modules`. The root `.dockerignore` doesn't apply there.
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
  - [x] logging in with the existing pit-wall account works
  - [x] favourites can be added, listed and removed, and need a token
  - [x] `GET /api/schedule` returns this week, including series shorter than 160 minutes, from every category
  - the scraper finds 155 series in the 2026 S4 dump and 150 in the 2027 S1 dump, including the four titles without `\d{4} Season`
  - LMP3 Trophy has exactly 12 weeks (no Porsche Esports Supercup weeks stuck on the end)
  - endurance series have their lengths (GT Endurance 180 min, IMSA Endurance 160 min, Production Endurance 120 min)
  - Ring Meister and Draft Master rows have the week's cars, and the track names have no car text in them
  - a series whose sponsor changed (for example Formula Vee, "by trophi.ai" in S4 and none in S1) keeps the same key across the two seasons
  - the Garage61 route returns my laps
- **Dashboard:**
  - the new dashboard (5174) and pit-wall's (5173) both load side by side
  - login, the schedule page and favourite filtering work
  - there are no requests to the agent websocket
- **Isolation:** after one refresh cycle of both relays, `public.race_events` still holds only endurance events, and `personal.series_schedule` holds everything.

## Open questions
- "every 2 hours at :15" doesn't say even or odd hours. Assume even (from 00:00 GMT) and check against the in-game race list.
- Store `UNRANKED` as its own category, or skip it?
- **pit-wall's scraper is broken now.** It hardcodes `"2026 Season"`, and 2027 S1 went live on 2026-12-15, so it finds nothing. Port the title-from-contents fix there too (Part 2, rule 6).
- **Unpushed work on the home dev PC?** GitHub's last commit is `b5ef52c` (2026-12-13 17:12). In that commit `relay/package-lock.json` has `ws` and `simple-oauth2` but `relay/package.json` doesn't. Commit and push from home, then pull on the laptop, before more relay work. The laptop also has no `.env`; copy it by hand if the relay needs to run there.
- **Special events** (`2026 THE Production Car Challenge`, the Chili Bowl, Porsche Esports Supercup qualifiers) are in the season PDF as normal series. Show them on the schedule, or keep them for the special events work?
- **The year-long 2026 series** (NASCAR iRacing Series Open/Fixed, Modified Tour, SLM Tour, Dirt 410 Tour, Dirt SLM Tour, WoO PQS) are in S4 but not 2027 S1. Check whether they come back when the 2027 versions are announced.
- Case-insensitive login (`lower(username) = lower($1)`)? Only safe if pit-wall can't have two usernames differing by case.
- Switch `DATABASE_URL` to `sslmode=verify-full`? `db.js` already handles it, and it silences the `pg` warning.

## Sources
- [iRacing: OAuth Client Credentials](https://support.iracing.com/support/solutions/articles/31000177790-oauth-client-credentials)
- [iRacing OAuth docs: access token](https://oauth.iracing.com/oauth2/book/access_token.html)
- [iRacing OAuth docs: auth overview](https://oauth.iracing.com/oauth2/book/auth_overview.html)
- [iRacing OAuth docs: token endpoint](https://oauth.iracing.com/oauth2/book/token_endpoint.html)
- [iRacing: Legacy authentication retirement](https://support.iracing.com/support/solutions/articles/31000173894-enabling-or-disabling-legacy-read-only-authentication)
- [go-iracing (password_limited usage)](https://github.com/rubenv/go-iracing)
