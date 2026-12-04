-- Drop three functions nothing calls (Zakria's go 2026-12-04 13:33 PKT;
-- knowledge/mode-a-version-names-and-dead-code-2026-12-04.md).
--   ascend_recompute_focus_awards(uuid,date,text)  old 3-argument wrapper of ascend_recompute_focus_awards_day
--   ascend_focus_r1_points(integer,integer)        rule no function, trigger or cron calls it (R1 days are scored by ascend_focus_log_items)
--   ascend_preview_penalties(uuid,date,date)       read-only debug helper, never used by the app
-- Checked before writing: no caller in any function body, trigger, cron job, policy, view, app code
-- or Edge Function; only postgres/service_role (and the read-only role) could execute them.
-- Run once; safe for production (no app version calls them). Rollback bodies:
-- work/snapshots/drop-unused-functions-2026-12-04.json.
DROP FUNCTION IF EXISTS public.ascend_recompute_focus_awards(uuid, date, text);
DROP FUNCTION IF EXISTS public.ascend_focus_r1_points(integer, integer);
DROP FUNCTION IF EXISTS public.ascend_preview_penalties(uuid, date, date);
