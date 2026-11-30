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
api/                      Vercel functions (feedback form, missing-asset)
supabase/migrations/      all SQL (tables, RLS, triggers, award functions, cron). archive/ = old
supabase/functions/       Edge Functions: send-push, sign-in-username
public/                   icons, manifest, service worker, OG images, marketing screenshots
scripts/                  prerender.ts, run-tests.mjs
.github/workflows/        ci.yml (build, lint, type-check, tests), indexnow.yml
```

Some code identifiers keep the old name on purpose (`ascend` package name, `ascend_*` SQL, `pfc*` names, storage keys). Do not rename them; stored data depends on them.

## 4. How data flows

1. **Write:** UI → `lib/actions/use<Module>Actions` → state update → `lib/sync/outbox.ts` upserts that module's rows to its own Supabase table. A small settings document is saved separately.
2. **Read:** on sign-in, profile + settings + every synced table are pulled and **merged** into local state. After that, deltas arrive by cursor and realtime.
3. **Points:** database triggers on each module table recompute awards into `point_entries`. **The server is the source of truth for points**; the client's `*Awards.ts` files only preview and must mirror the SQL.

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
