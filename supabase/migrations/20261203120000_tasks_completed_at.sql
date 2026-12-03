-- Task completion time (1.10.0, weekly goal <-> task link, Zakria D1 2026-12-03).
-- A weekly goal linked to a task ticks only when the task was completed inside the goal's week, so
-- the time a task became completed is stored: tasks.completed_at.
--
-- Order: apply BEFORE the studio test of 1.10.0. The new app sends completed_at for a task it
-- completes; while the column is missing PostgREST refuses that whole upsert (task saves fail).
-- Prod-safe: additive, NULL default; old apps never send it.
--
-- Rule kept by the trigger (runs after tasks_keep_newer and tasks_stamp: names sort k < s < s_…):
--   * not completed            -> completed_at NULL (a reopened task loses it; the app sends no null)
--   * completed by an old app  -> stamped with the row's updated_at (old apps don't send the column,
--     so on the false -> true change it still equals the old NULL)
--   * never later than updated_at (sync_stamp_row already caps updated_at at the server clock)
-- Tasks completed before this migration keep NULL: the app reads that as "finished before this
-- week" (no weekly goal tick for them).
--
-- Catalog check 2026-12-03 (read-only): tasks has no column-level grants (table-level
-- authenticated covers it); realtime publication has no column list (prattrs NULL); the only
-- function reading tasks is ascend_purge_soft_deleted_rows (column-agnostic); triggers today:
-- tasks_keep_newer, tasks_stamp. ADD COLUMN with no default is metadata-only.
-- Rollback (only before the prod push): DROP TRIGGER tasks_stamp_completed_at ON public.tasks;
-- DROP FUNCTION public.tasks_completed_at_rule(); ALTER TABLE public.tasks DROP COLUMN completed_at;

BEGIN;

ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS completed_at timestamptz;

COMMENT ON COLUMN public.tasks.completed_at IS
  'When the task last became completed; NULL while open and for tasks completed before 1.10.0 (app: Task.completedAt).';

CREATE OR REPLACE FUNCTION public.tasks_completed_at_rule()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  IF NOT NEW.completed THEN
    NEW.completed_at := NULL;
  ELSIF TG_OP = 'UPDATE' AND NOT OLD.completed AND NEW.completed_at IS NOT DISTINCT FROM OLD.completed_at THEN
    -- Completed by an app that does not send completed_at.
    NEW.completed_at := NEW.updated_at;
  END IF;
  IF NEW.completed_at > NEW.updated_at THEN
    NEW.completed_at := NEW.updated_at;
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.tasks_completed_at_rule() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS tasks_stamp_completed_at ON public.tasks;
CREATE TRIGGER tasks_stamp_completed_at
  BEFORE INSERT OR UPDATE ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION public.tasks_completed_at_rule();

COMMIT;
