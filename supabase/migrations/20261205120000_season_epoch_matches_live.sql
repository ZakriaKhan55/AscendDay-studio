-- Season 1 epoch: the migrations now give the LIVE value (2026-12-05, full audit SQL M1).
-- The epoch was moved to 2026-11-01 inside the 2026-10-31 launch transaction
-- (knowledge/mode-a-launch-season1-2026-10-31-sql-drafts.sql), never as a migration, so the latest
-- definition here was still 20261016140000_season_master_rollover.sql (2026-08-01). A schema rebuilt
-- from supabase/migrations would have started Season 1 three months early (ascend_season_number 2,
-- lesson ids _s2, wrong season labels, config out of step with the app's DEFAULT_EPOCH_MS).
-- Change: none on the live database. CREATE OR REPLACE with the live body (pg_get_functiondef,
-- 2026-12-05): same value, same signature, IMMUTABLE, search_path '' (as live). ACL repeated as live
-- (postgres + service_role; the SECURITY DEFINER callers run as postgres).
-- Order: any time; safe before or after the app update.
-- Rollback: none needed (no behaviour change).

BEGIN;

CREATE OR REPLACE FUNCTION public.ascend_season_epoch()
 RETURNS timestamp with time zone
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$ SELECT timestamptz '2026-11-01 00:00:00+00'; $function$;

REVOKE ALL ON FUNCTION public.ascend_season_epoch() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ascend_season_epoch() TO service_role;

COMMIT;
