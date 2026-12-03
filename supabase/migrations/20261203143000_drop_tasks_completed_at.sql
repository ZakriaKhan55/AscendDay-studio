-- Drop tasks.completed_at (weekly goal <-> task link removed in 1.9.3, Zakria 2026-12-03).
-- Order: AFTER 1.9.3 is live on prod (1.10.0 apps send completed_at; a missing column fails their task upsert).
-- Catalog check 2026-12-03: only tasks_completed_at_rule reads the column; no view, policy or cron uses it.

BEGIN;
DROP TRIGGER IF EXISTS tasks_stamp_completed_at ON public.tasks;
DROP FUNCTION IF EXISTS public.tasks_completed_at_rule();
ALTER TABLE public.tasks DROP COLUMN IF EXISTS completed_at;
COMMIT;
