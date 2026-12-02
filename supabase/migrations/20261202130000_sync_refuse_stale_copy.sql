-- Refuse a re-sent old copy of a document row (stale-copy guard, 2026-12-02).
--
-- Incident (third of its kind, Yahya): a desktop tab booted, two account loads overlapped, and the
-- device's old cached copy of a finished book and of a ticked Time Tracker day was uploaded as a
-- fresh edit. sync_keep_newer_row compares only the row updated_at (the upload time), so the old
-- content won. The client root cause is fixed separately (one account load at a time); this guard
-- protects the server from any client, old bundle or future bug, that re-sends an old copy.
--
-- Rule (BEFORE UPDATE, per row):
--   content time = data->>'updatedAt' (ISO instant written by the app on every real edit).
--   Keep the stored row (RETURN NULL, exactly like sync_keep_newer_row) when
--     incoming content time < stored content time
--     AND the upload's write time is more than 10 minutes after its own content time.
--   A real edit is uploaded with its edit time, which equals its content time within milliseconds
--   (same trustedNow() clock), so offline edits synced late and skewed clocks are never refused by
--   this rule; only a copy whose content is old AND that claims to be a fresh write is.
--   strict tables (reading_books, time_tracker_days): an incoming copy WITHOUT updatedAt over a
--     stored row WITH one is also refused (every real edit stamps it; an unstamped day is an
--     untouched template fill, an unstamped book is a never-edited legacy copy).
--   loose tables (skills, list_orders, time_tracker_templates): an incoming copy without
--     updatedAt is left to the existing last-write-wins rule.
--   Never refused: a stored row without a parseable content time (legacy), an incoming value
--   that is present but not a parseable ISO instant (wrong type, other format), soft deletes and anything touching a deleted row
--   (deleted_at set on either side: the keep_newer triggers keep deciding those), inserts.
--
-- RETURN NULL (not OLD): the row is not written, server_updated_at does not move and the id is
-- missing from the upsert's RETURNING, so the client re-reads that row by id (outbox noteRefused ->
-- refetch list -> pull reads refused ids), the same path every keep_newer refusal already uses.
--
-- Order: BEFORE triggers fire by name. <table>_keep_newer < <table>_keep_newer_content <
-- <table>_stamp, so this runs after the keep-newer check and before sync_stamp_row caps
-- updated_at (the write time is capped here with least(…, clock_timestamp()) the same way).
-- A refused row fires no later trigger, so no award trigger runs and no points move.
--
-- The trigger function is SECURITY INVOKER and parses inline (no helper function), because a
-- helper would need EXECUTE for authenticated; trigger functions themselves need none at fire time.
--
-- Rollback:
--   DROP TRIGGER reading_books_keep_newer_content ON public.reading_books;
--   DROP TRIGGER time_tracker_days_keep_newer_content ON public.time_tracker_days;
--   DROP TRIGGER skills_keep_newer_content ON public.skills;
--   DROP TRIGGER list_orders_keep_newer_content ON public.list_orders;
--   DROP TRIGGER time_tracker_templates_keep_newer_content ON public.time_tracker_templates;
--   DROP FUNCTION public.sync_keep_newer_content_row();

CREATE OR REPLACE FUNCTION public.sync_keep_newer_content_row()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_strict boolean := coalesce(TG_ARGV[0], 'loose') = 'strict';
  v_iso constant text := '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$';
  v_old_text text;
  v_new_text text;
  v_old timestamptz;
  v_new timestamptz;
  v_sent timestamptz;
BEGIN
  -- Deletes, undeletes and writes to a deleted row: unchanged (keep_newer rules decide).
  IF OLD.deleted_at IS NOT NULL OR NEW.deleted_at IS NOT NULL THEN
    RETURN NEW;
  END IF;

  -- Stored content time; a legacy row without a parseable one is never protected.
  v_old_text := CASE WHEN jsonb_typeof(OLD.data -> 'updatedAt') = 'string' THEN OLD.data ->> 'updatedAt' END;
  IF v_old_text IS NULL OR v_old_text !~ v_iso THEN
    RETURN NEW;
  END IF;
  BEGIN
    v_old := v_old_text::timestamptz;
  EXCEPTION WHEN others THEN
    RETURN NEW;
  END;

  -- Incoming content time. Absent, JSON null or '' = no stamp; any other value that is not an
  -- ISO instant (wrong type, other format, impossible date) = never refuse.
  IF coalesce(jsonb_typeof(NEW.data -> 'updatedAt'), 'null') = 'null' OR NEW.data ->> 'updatedAt' = '' THEN
    IF v_strict THEN
      RETURN NULL;  -- an unstamped copy never replaces a stamped edit on a strict table
    END IF;
    RETURN NEW;
  END IF;
  v_new_text := CASE WHEN jsonb_typeof(NEW.data -> 'updatedAt') = 'string' THEN NEW.data ->> 'updatedAt' END;
  IF v_new_text IS NULL OR v_new_text !~ v_iso THEN
    RETURN NEW;
  END IF;
  BEGIN
    v_new := v_new_text::timestamptz;
  EXCEPTION WHEN others THEN
    RETURN NEW;
  END;

  v_sent := least(coalesce(NEW.updated_at, clock_timestamp()), clock_timestamp());
  IF v_new < v_old AND v_sent - v_new > interval '10 minutes' THEN
    RETURN NULL;  -- an old copy re-sent as a fresh write: keep the stored row
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_keep_newer_content_row() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS reading_books_keep_newer_content ON public.reading_books;
CREATE TRIGGER reading_books_keep_newer_content
  BEFORE UPDATE ON public.reading_books
  FOR EACH ROW EXECUTE FUNCTION public.sync_keep_newer_content_row('strict');

DROP TRIGGER IF EXISTS time_tracker_days_keep_newer_content ON public.time_tracker_days;
CREATE TRIGGER time_tracker_days_keep_newer_content
  BEFORE UPDATE ON public.time_tracker_days
  FOR EACH ROW EXECUTE FUNCTION public.sync_keep_newer_content_row('strict');

DROP TRIGGER IF EXISTS skills_keep_newer_content ON public.skills;
CREATE TRIGGER skills_keep_newer_content
  BEFORE UPDATE ON public.skills
  FOR EACH ROW EXECUTE FUNCTION public.sync_keep_newer_content_row('loose');

DROP TRIGGER IF EXISTS list_orders_keep_newer_content ON public.list_orders;
CREATE TRIGGER list_orders_keep_newer_content
  BEFORE UPDATE ON public.list_orders
  FOR EACH ROW EXECUTE FUNCTION public.sync_keep_newer_content_row('loose');

DROP TRIGGER IF EXISTS time_tracker_templates_keep_newer_content ON public.time_tracker_templates;
CREATE TRIGGER time_tracker_templates_keep_newer_content
  BEFORE UPDATE ON public.time_tracker_templates
  FOR EACH ROW EXECUTE FUNCTION public.sync_keep_newer_content_row('loose');
