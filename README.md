# AscendDay

**A gamified self-improvement web app.** Habits, bad habits, workouts, reading, skills, focus sessions, a time tracker, a journal, goals and plans live in one place. Everything you log earns points. Points move you up ranks and through weekly, monthly and season leagues against real people.

- Live: https://ascendday.com (public site + the app at clean paths such as `/dashboard`)
- Slogan: "Step up every day." Former name: Ascend (kept only as an SEO alias).
- Use it in any browser, or install it as an app (PWA) for the best daily use. There is no app-store app.

> **How to read this file.** Stable facts are stated plainly. Facts that change over time are marked **(changes — check `<where>`)**. Always trust the code and the live database over this file. If you find a mismatch, fix this file in the same change.

---

## 1. Product in one minute

| Area | What the user does | Where it lives |
|---|---|---|
| Track | Habits, bad habits, exercise, reading, skills, time tracker | `src/components/views/*` |
| Mind | Focus (focus timer, schedule, decisions, emotions), journal, recovery (addiction check-ins), neuroplasticity lessons | same |
| Plan | Weekly goals, goals → projects → tasks, improvement plans, lessons | same |
| Play | Leagues, ranks, accountability partners | same |

- **One score.** Almost every action earns points; skipping a chosen habit or slipping on a bad habit costs points. Rank thresholds and point values: **(changes — check `src/lib/points/pointsConfig.ts`, `src/lib/leagues/tiers.ts`)**.
- **Seasons.** Fixed-length seasons with UTC boundaries; a season end also closes that week and month. Current season dates **(changes — check `src/lib/time/leagueTime.ts` and SQL `ascend_season_*`)**.
- **Leagues.** Today one all-members board per period (weekly, monthly, season). Grouping into smaller leagues is planned only at larger user counts. **(changes — check `ascend_league_boards` SQL)**.
- **Guest mode.** The app works signed-out with local data; signing in syncs it.
- Section count shown on the site is computed from code (`APP_SECTION_COUNT` in `src/marketing/features/catalog.ts`); never hard-code it in copy.

## 2. Tech stack

- **Frontend:** Vite + React 18 + TypeScript (strict) + Tailwind CSS. Single-page app plus a prerendered marketing site.
- **Backend:** Supabase (Postgres, auth, realtime, pg_cron, pg_net, Edge Functions). No custom server.
- **Hosting:** Vercel (static build + small serverless functions in `api/`). Monitoring: Sentry. Bot check: Cloudflare Turnstile.
- **PWA:** `public/manifest.json`, `public/sw.js` (offline shell + Web Push).
- Versions: **(changes — check `package.json`)**. Node 22 in CI.

## 3. Repository map

```
src/
  main.tsx, App.tsx       app entry; App wires auth, routing, push, sync
  types.ts                AppState (the whole client state shape)
  components/
    views/                one file per page (HabitTracker, ReadingHub, PrefrontalCortex = Focus page, ...)
    ui/, ui/primitives/   shared UI (Tabs, Dialog, Form fields, charts)
    <module>/             per-module parts (habits/, reading/, pfc/, nav/, settings/ ...)
  lib/
    store/                app state store, state merger, data-loss guards
    actions/              use<Module>Actions hooks: the only place UI changes state
    sync/                 per-module sync to Supabase tables (outbox, pull, realtime)
    auth/                 sign-in, session hydration, supabase.ts (client + settings save)
    points/               pointsConfig + *Awards.ts (client previews mirroring SQL)
    time/                 clock.ts (trusted time), dates.ts (day/week keys), leagueTime.ts
    leagues/, partners/, reading/, focus/, timeTracker/, content/ (lessons, legal)
    app/                  routes, push, install (PWA), analytics, error reporting
  marketing/              public site: pages, feature catalog, SEO checks, llms.txt, prerender
  dev/                    UI Gallery (dev only, see section 6)
api/                      Vercel functions (feedback form, missing-asset)
supabase/migrations/      all SQL (tables, RLS, triggers, award functions, cron). archive/ = old
supabase/functions/       Edge Functions: send-push, sign-in-username
public/                   icons, manifest, service worker, OG images, marketing screenshots
scripts/                  prerender.ts, run-tests.mjs
.github/workflows/        ci.yml (build, lint, type-check, tests), indexnow.yml
```

Some code identifiers keep the old name on purpose (`ascend` package name, `ascend_*` SQL, `pfc*` names, storage keys). Do not rename them; stored data depends on them.

## 4. How data flows

### System map

```mermaid
flowchart TB
  U([User]) --> SITE[Public site<br/>src/marketing, prerendered]
  U --> APP[App in the browser or installed PWA<br/>main.tsx → App.tsx]

  subgraph Client [Browser]
    APP --> ROUTES[Routing<br/>lib/app/routes.ts]
    APP --> AUTHUI[Sign-in<br/>components/auth/AuthPage.tsx]
    ROUTES --> VIEWS[Pages<br/>components/views/*]
    VIEWS --> ACTIONS[State changes<br/>lib/actions/use*Actions]
    ACTIONS --> STORE[App state<br/>lib/store/store.ts]
    ACTIONS -. point previews .-> AWARDS[lib/points/*Awards.ts]
    STORE --> SYNC[Sync<br/>lib/sync: outbox, pull, realtime]
    STORE --> CLOCK[Trusted time<br/>lib/time/clock.ts, dates.ts]
    APP --> PUSHC[Push subscription<br/>lib/app/push.ts]
    SW[Service worker<br/>public/sw.js]
  end

  subgraph Vercel
    SITE
    FEED[api/feedback.ts<br/>Turnstile check]
  end

  subgraph Supabase
    AUTH[(Auth)]
    TABLES[(Per-module tables<br/>habits, reading, workouts, focus_logs, ...)]
    TRIG[Award triggers +<br/>ascend_recompute_* functions]
    PE[(point_entries<br/>server-only)]
    PROF[(profiles<br/>season points)]
    CRON[pg_cron jobs<br/>penalties, league archives,<br/>season rollover, reminders, purge]
    NOTIF[create_notification_atomic]
    EF1[Edge fn send-push]
    EF2[Edge fn sign-in-username]
    SNOW[server_now]
  end

  AUTHUI --> AUTH
  AUTHUI --> EF2
  SYNC <--> TABLES
  CLOCK --> SNOW
  TABLES --> TRIG --> PE --> PROF
  CRON --> PE
  CRON --> NOTIF
  NOTIF --> EF1 -- Web Push --> SW
  PUSHC -- save_push_subscription --> TABLES
  VIEWS -- feedback form --> FEED -- GitHub issue --> GH[(Feedback repo)]
  PROF --> VIEWS
```

### Write, read and points

```mermaid
sequenceDiagram
  participant UI as Page (components/views)
  participant A as use*Actions
  participant S as Store (local state + cache)
  participant O as sync/outbox
  participant DB as Supabase table
  participant T as Award trigger (SQL)
  participant P as point_entries / profiles

  UI->>A: user logs something
  A->>S: update state (optimistic)
  S->>O: changed rows
  O->>DB: upsert (user_id, id), updated_at wins
  DB->>T: insert/update fires trigger
  T->>P: recompute that day's award
  P-->>S: pull by cursor + realtime → merge (never replace)
  S-->>UI: new totals, rank, league place
```

### Where things are, in words

1. **Write:** UI → `lib/actions/use<Module>Actions` → state update → `lib/sync/outbox.ts` upserts that module's rows to its own Supabase table. A small settings document is saved separately.
2. **Read:** on sign-in, profile + settings + every synced table are pulled and **merged** into local state. After that, deltas arrive by cursor and realtime.
3. **Points:** database triggers on each module table recompute awards into `point_entries`. **The server is the source of truth for points**; the client's `*Awards.ts` files only preview and must mirror the SQL.
4. **Scheduled work:** pg_cron runs penalties, league archives, season rollover, reminders, pact expiry and cleanups **(list changes — check `select jobname from cron.job`)**.
5. **Notifications:** SQL creates them through `create_notification_atomic`; the `send-push` Edge Function delivers Web Push to `public/sw.js`.

Per-module table pattern: primary key `(user_id, id)`, `updated_at` last-write-wins, soft delete via `deleted_at`, `server_updated_at` cursor, owner-only RLS, realtime on. Soft-deleted rows are purged after a retention window **(changes — check `PURGE_AFTER_DAYS` in `src/lib/sync/pull.ts`)**.

## 5. Rules that must not break

- **Merge, never replace.** Hydration and sync merge state. The server deletes only from explicit tombstones, never because an id is missing.
- **Points are server-authoritative.** Changing a point rule = SQL function + matching `*Awards.ts` + `pointsConfig.ts` + tests + help/marketing copy, together.
- **Earlier days' points never drop** on delete/edit (only exception: removing a book, whose confirm shows the points).
- **Time only via `lib/time/clock.ts`.** ESLint bans bare `new Date()` / `Date.now()`. Day and week keys come from `dates.ts`.
- **Notifications only via the SQL function `create_notification_atomic`.**
- **Security:** `SECURITY DEFINER` functions pin `search_path`; new tables get explicit GRANTs and owner RLS; no system/cron function is executable by `anon`/`authenticated`.
- **CSP is enforced.** A new inline script needs its hash in `vercel.json`; CI fails on `eval`/`new Function` in built JS.
- **One database.** Development and production share the same Supabase project, so any applied SQL is live. Never insert test or fake data into real accounts.
- **UI wording:** say "league", never "group". Design rules are binding for UI work.

## 6. Run it locally

```bash
npm ci
# create .env.local with the keys below (no .env.example in the repo)
npm run dev
```

Client env (public values): `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_TURNSTILE_SITE_KEY`, `VITE_SENTRY_DSN` (optional).
Server/build env (secrets, Vercel only): `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `TURNSTILE_SECRET_KEY`, `GITHUB_FEEDBACK_REPO`, `GITHUB_FEEDBACK_TOKEN`, `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT`.
Without Supabase env the app runs in local-only guest mode, which is enough for UI work. Never commit secrets.

### UI Gallery (dev only)

Run `npm run dev` and open `http://localhost:5173/?gallery`. It shows the real UI components (buttons, forms, dialogs, lists, charts, league cards, dashboard parts, auth screens) with fake data, in light and dark theme, with no store and no Supabase. Use it to check a component's look before testing the real pages.

- Code: `src/dev/Gallery.tsx` and `src/dev/gallery/*` (one file per group; `registry.ts` lists the groups).
- Loaded only behind `import.meta.env.DEV`, so it is never in a production build. Never import `src/dev` from app code.
- When you add a shared component, add a sample to the matching gallery group so it can be checked here. Groups and contents **(change often — check `registry.ts`)**.

## 7. Checks

| Command | What it does |
|---|---|
| `npm run build` | type-check + Vite build + prerender marketing pages |
| `npx eslint src --quiet` | lint (includes the time-source ban) |
| `npm run typecheck:api` | type-check `api/` functions |
| `npm test` | fixture tests (`src/**/__tests__/*.test.ts`); CI runs them in two time zones |
| `npx vite-node <file>.test.ts` | run one test file (the runner ignores file arguments) |

Production deploys only commits that pass CI (job name "Build, lint, type-check, test"; renaming it breaks the Vercel deployment check).

## 8. Common changes: what else to touch

- **New synced module:** entry in `SYNCED_COLLECTIONS` (`lib/sync/syncedCollections.ts`) + a migration following the table pattern above + the purge list + data-loss guard lists.
- **New page/section:** view in `components/views`, nav in `components/nav/navConfig.ts`, route in `lib/app/routes.ts`; if public, a feature page in `src/marketing/features` (the render test checks section counts and FAQs).
- **Season or period math:** SQL period/season functions and their client mirrors together.
- **Public copy:** SEO limits (title ≤ 60 chars, description 120–160) are enforced by tests; FAQ JSON-LD and `/llms.txt` are generated from the same arrays.
- **Release note:** user-visible releases update `src/lib/releaseNote.ts` and the version in `package.json` **(changes every release)**.

## 9. Status and roadmap

Live features, open work and known issues change weekly and are not tracked here **(changes — check recent commits, the What's New note in `src/lib/releaseNote.ts`, and the live site)**.

Not built (as of this writing; verify before claiming): AI coach, payments, app-store apps, calendar sync, wearables, smaller league groups.

---

Made by Zakria Khan. Feedback: the contact page on https://ascendday.com.
