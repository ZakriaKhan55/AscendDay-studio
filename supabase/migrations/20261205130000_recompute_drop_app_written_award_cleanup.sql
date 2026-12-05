-- Award recomputes: drop the legacy clean-up of app-written award rows (2026-12-05, full audit F5).
-- Before the server owned each award (2026-10-15) the app wrote its own point rows; every recompute
-- still soft-deleted those app-written rows of the day it ran for. Live check 2026-12-05: point_entries
-- holds 0 such rows (deleted rows included), and point_entries_guard_server_owned drops every app write,
-- so none can come back. The clauses only cost a scan per recompute.
-- Change: CREATE OR REPLACE of seven functions, each the LIVE body (pg_get_functiondef 2026-12-05;
-- journal's CRLF line ends normalised) except focus, which is the body of
-- 20261205124000_focus_floor_keeps_day_rows.sql (apply that one first):
--   workout, journal: the final UPDATE that soft-deleted non-prefix rows of the day is removed.
--   skill, reading, focus (p_floor variants): that final UPDATE and the IF p_floor THEN RETURN that
--     only guarded it are removed (nothing follows it any more). The earlier floor guard
--     "IF p_floor AND <award would drop> THEN RETURN" stays, so an earlier day still never drops.
--   habit, bad_habit: the last UPDATE keeps only its "rows that no longer hold" clause (server ids not
--     kept this run); the OR branch for app-written sources is removed.
-- The 3-argument skill/reading wrappers are not touched.
-- Matching app change: src/lib/points/*Awards.ts day-entry checks match only server ids, and load no
-- longer filters retired app rows.
-- Same signatures, so owner, SECURITY DEFINER and search_path '' stay; ACL repeated as live
-- (service_role only).
-- Zero effect: no row matched the removed clauses.
-- Order: after 20261205124000; safe before or after the app update.
-- Rollback: re-run each function's body from live (pg_get_functiondef before this migration), focus from
--           20261205124000_focus_floor_keeps_day_rows.sql.

BEGIN;

CREATE OR REPLACE FUNCTION public.ascend_recompute_workout_awards(p_user uuid, p_day date, p_tz text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_key       text        := to_char(p_day, 'YYYY-MM-DD');
  v_day_start timestamptz := p_day::timestamp AT TIME ZONE p_tz;
  v_day_end   timestamptz := (p_day + 1)::timestamp AT TIME ZONE p_tz;
  v_cap       numeric     := 10; -- WORKOUT_POINTS.dailyCap
  v_used      numeric     := 0;
  v_count     int         := 0;
  v_first     timestamptz;
  v_kept      text;
  v_kept_row  jsonb;
  v_at        timestamptz;
  v_id        text        := 'workout_award_' || to_char(p_day, 'YYYY-MM-DD');
  v_item      record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('workout_awards:' || p_user::text || ':' || v_key));

  FOR v_item IN
    SELECT public.ascend_workout_points(w.data) AS points,
           public.ascend_instant(w.data->>'createdAt') AS logged_at
    FROM public.workouts w
    WHERE w.user_id = p_user
      AND w.deleted_at IS NULL
      AND w.data->>'date' = v_key
    ORDER BY 2 NULLS LAST, w.id COLLATE "C"
  LOOP
    v_count := v_count + 1;
    v_used := v_used + least(v_item.points, greatest(v_cap - v_used, 0));
    IF v_first IS NULL AND v_used > 0 THEN
      v_first := coalesce(v_item.logged_at, now());
    END IF;
  END LOOP;

  IF v_used > 0 THEN
    SELECT pe.data->>'timestamp', pe.data INTO v_kept, v_kept_row
    FROM public.point_entries pe
    WHERE pe.user_id = p_user AND pe.id = v_id AND pe.deleted_at IS NULL;
    v_at := least(greatest(v_first, v_day_start), now());
    INSERT INTO public.point_entries AS pe (user_id, id, data, created_at, updated_at)
    VALUES (p_user, v_id, jsonb_build_object(
      'id', v_id,
      'amount', v_used::int,
      'reason', 'Workouts logged (' || v_count || ')',
      'source', 'exercise',
      'timestamp', coalesce(v_kept, to_char(v_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
      'metadata', jsonb_build_object('date', v_key, 'workouts', v_count)
    ) || jsonb_strip_nulls(jsonb_build_object('gainedAt', public.ascend_award_gained_at(v_kept_row, v_used::int))), now(), now())
    ON CONFLICT (user_id, id) DO UPDATE
      SET data = EXCLUDED.data, deleted_at = NULL, updated_at = greatest(now(), pe.updated_at)
      WHERE pe.data IS DISTINCT FROM EXCLUDED.data OR pe.deleted_at IS NOT NULL;
  ELSE
    UPDATE public.point_entries pe
    SET deleted_at = now(), updated_at = greatest(now(), pe.updated_at)
    WHERE pe.user_id = p_user AND pe.id = v_id AND pe.deleted_at IS NULL;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.ascend_recompute_workout_awards(uuid, date, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ascend_recompute_workout_awards(uuid, date, text) TO service_role;

CREATE OR REPLACE FUNCTION public.ascend_recompute_skill_awards(p_user uuid, p_day date, p_tz text, p_floor boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_key       text        := to_char(p_day, 'YYYY-MM-DD');
  v_day_start timestamptz := p_day::timestamp AT TIME ZONE p_tz;
  v_day_end   timestamptz := (p_day + 1)::timestamp AT TIME ZONE p_tz;
  v_cap       numeric     := 10; -- SKILLS_POINTS.dailyCap
  v_used      numeric     := 0;
  v_count     int         := 0;
  v_first     timestamptz;
  v_kept      text;
  v_kept_row  jsonb;
  v_kept_amt  numeric;
  v_at        timestamptz;
  v_id        text        := 'skill_award_' || to_char(p_day, 'YYYY-MM-DD');
  v_item      record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('skill_awards:' || p_user::text || ':' || v_key));

  FOR v_item IN
    SELECT public.ascend_skill_session_points(l.data) AS points,
           public.ascend_instant(l.data->>'createdAt') AS logged_at
    FROM public.skill_logs l
    WHERE l.user_id = p_user
      AND l.deleted_at IS NULL
      AND l.data->>'date' = v_key
      AND EXISTS (
        SELECT 1 FROM public.skills s
        WHERE s.user_id = p_user AND s.id = l.data->>'skillId' AND s.deleted_at IS NULL
      )
    ORDER BY 2 NULLS LAST, l.id COLLATE "C"
  LOOP
    v_count := v_count + 1;
    v_used := v_used + least(v_item.points, greatest(v_cap - v_used, 0));
    IF v_first IS NULL AND v_used > 0 THEN
      v_first := coalesce(v_item.logged_at, now());
    END IF;
  END LOOP;

  SELECT pe.data->>'timestamp',
         CASE WHEN jsonb_typeof(pe.data->'amount') = 'number' THEN (pe.data->>'amount')::numeric END,
         pe.data
  INTO v_kept, v_kept_amt, v_kept_row
  FROM public.point_entries pe
  WHERE pe.user_id = p_user AND pe.id = v_id AND pe.deleted_at IS NULL;

  IF p_floor AND v_used <= coalesce(v_kept_amt, 0) THEN
    RETURN; -- an earlier day never drops
  END IF;

  IF v_used > 0 THEN
    v_at := least(greatest(v_first, v_day_start), now(), v_day_end - interval '1 millisecond');
    INSERT INTO public.point_entries AS pe (user_id, id, data, created_at, updated_at)
    VALUES (p_user, v_id, jsonb_build_object(
      'id', v_id,
      'amount', v_used::int,
      'reason', 'Skill practice (' || v_count || ')',
      'source', 'skill',
      'timestamp', coalesce(v_kept, to_char(v_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
      'metadata', jsonb_build_object('date', v_key, 'sessions', v_count)
    ) || jsonb_strip_nulls(jsonb_build_object('gainedAt', public.ascend_award_gained_at(v_kept_row, v_used::int))), now(), now())
    ON CONFLICT (user_id, id) DO UPDATE
      SET data = EXCLUDED.data, deleted_at = NULL, updated_at = greatest(now(), pe.updated_at)
      WHERE pe.data IS DISTINCT FROM EXCLUDED.data OR pe.deleted_at IS NOT NULL;
  ELSE
    UPDATE public.point_entries pe
    SET deleted_at = now(), updated_at = greatest(now(), pe.updated_at)
    WHERE pe.user_id = p_user AND pe.id = v_id AND pe.deleted_at IS NULL;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.ascend_recompute_skill_awards(uuid, date, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ascend_recompute_skill_awards(uuid, date, text, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.ascend_recompute_reading_awards(p_user uuid, p_day date, p_tz text, p_floor boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_key       text        := to_char(p_day, 'YYYY-MM-DD');
  v_day_start timestamptz := p_day::timestamp AT TIME ZONE p_tz;
  v_day_end   timestamptz := (p_day + 1)::timestamp AT TIME ZONE p_tz;
  v_pages     numeric     := 0;
  v_count     int         := 0;
  v_used      int;
  v_first     timestamptz;
  v_kept      text;
  v_kept_row  jsonb;
  v_kept_amt  numeric;
  v_at        timestamptz;
  v_id        text        := 'reading_award_' || to_char(p_day, 'YYYY-MM-DD');
  v_item      record;
  v_books     jsonb       := '{}'::jsonb; -- per book: running total "t", best "b", owed "d", in pages
  v_total     numeric;
  v_owed      numeric;
  v_best      numeric;
  v_new_best  numeric;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('reading_awards:' || p_user::text || ':' || v_key));

  FOR v_item IN
    SELECT ev.kind, ev.book_id, ev.pages, ev.logged_at
    FROM (
      SELECT 0 AS kind,
             b.id AS book_id,
             l.id AS ord_id,
             -- What the log counts (ascend_reading_log_counted: the same-place rule, in the log's unit),
             -- in pages: a chapter log in whole tenths of a chapter, 2 pages each.
             CASE WHEN (CASE WHEN lower(l.data->>'unit') IN ('pages', 'chapters') THEN lower(l.data->>'unit')
                             ELSE lower(b.data->>'unit') END) = 'chapters'
                  THEN round(coalesce(c.amount, public.ascend_reading_log_pages(l.data)) * 10) * 2
                  ELSE coalesce(c.amount, public.ascend_reading_log_pages(l.data)) END AS pages,
             public.ascend_instant(l.data->>'createdAt') AS logged_at
      FROM public.reading_logs l
      JOIN public.reading_books b
        ON b.user_id = l.user_id AND b.id = l.data->>'bookId' AND b.deleted_at IS NULL
      LEFT JOIN public.ascend_reading_log_counted(p_user, v_key, v_key) c ON c.log_id = l.id
      WHERE l.user_id = p_user
        AND l.deleted_at IS NULL
        AND l.data->>'date' = v_key
        AND (l.data->>'finish') IS DISTINCT FROM 'true'
      UNION ALL
      SELECT 1,
             b.id,
             b.id || '#' || s.ord,
             (s.e->>'pagesAfter')::numeric - (s.e->>'pagesBefore')::numeric,
             public.ascend_instant(s.e->>'at')
      FROM public.reading_books b
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(b.data->'unitSwitches') = 'array' THEN b.data->'unitSwitches' ELSE '[]'::jsonb END
      ) WITH ORDINALITY AS s(e, ord)
      WHERE b.user_id = p_user
        AND b.deleted_at IS NULL
        AND jsonb_typeof(s.e) = 'object'
        AND s.e->>'date' = v_key
        AND jsonb_typeof(s.e->'pagesBefore') = 'number'
        AND jsonb_typeof(s.e->'pagesAfter') = 'number'
    ) ev
    ORDER BY ev.logged_at NULLS LAST, ev.kind, ev.ord_id COLLATE "C"
  LOOP
    v_total := coalesce((v_books->v_item.book_id->>'t')::numeric, 0);
    v_best := coalesce((v_books->v_item.book_id->>'b')::numeric, 0);
    v_owed := coalesce((v_books->v_item.book_id->>'d')::numeric, 0);
    IF v_item.kind = 0 OR v_item.pages < 0 THEN
      v_total := v_total + v_item.pages;
    ELSE
      v_total := v_total + least(v_item.pages, v_owed); -- a raising switch only gives back what is owed
    END IF;
    IF v_item.kind = 1 THEN
      v_owed := greatest(v_owed - v_item.pages, 0);
    END IF;
    v_new_best := greatest(v_best, v_total);
    v_pages := v_pages + (v_new_best - v_best);
    v_books := v_books || jsonb_build_object(v_item.book_id, jsonb_build_object('t', v_total, 'b', v_new_best, 'd', v_owed));
    IF v_item.kind = 0 THEN
      v_count := v_count + 1;
      IF v_first IS NULL AND least(floor(v_pages / 2), 10) > 0 THEN
        v_first := coalesce(v_item.logged_at, now());
      END IF;
    END IF;
  END LOOP;

  v_used := least(floor(v_pages / 2), 10)::int;

  SELECT pe.data->>'timestamp',
         CASE WHEN jsonb_typeof(pe.data->'amount') = 'number' THEN (pe.data->>'amount')::numeric END,
         pe.data
  INTO v_kept, v_kept_amt, v_kept_row
  FROM public.point_entries pe
  WHERE pe.user_id = p_user AND pe.id = v_id AND pe.deleted_at IS NULL;

  IF p_floor AND v_used <= coalesce(v_kept_amt, 0) THEN
    RETURN; -- an earlier day never drops
  END IF;

  IF v_used > 0 THEN
    v_at := least(greatest(v_first, v_day_start), now(), v_day_end - interval '1 millisecond');
    INSERT INTO public.point_entries AS pe (user_id, id, data, created_at, updated_at)
    VALUES (p_user, v_id, jsonb_build_object(
      'id', v_id,
      'amount', v_used,
      'reason', 'Pages logged (' || v_count || ')',
      'source', 'reading',
      'timestamp', coalesce(v_kept, to_char(v_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
      'metadata', jsonb_build_object('date', v_key, 'logs', v_count)
    ) || jsonb_strip_nulls(jsonb_build_object('gainedAt', public.ascend_award_gained_at(v_kept_row, v_used))), now(), now())
    ON CONFLICT (user_id, id) DO UPDATE
      SET data = EXCLUDED.data, deleted_at = NULL, updated_at = greatest(now(), pe.updated_at)
      WHERE pe.data IS DISTINCT FROM EXCLUDED.data OR pe.deleted_at IS NOT NULL;
  ELSE
    UPDATE public.point_entries pe
    SET deleted_at = now(), updated_at = greatest(now(), pe.updated_at)
    WHERE pe.user_id = p_user AND pe.id = v_id AND pe.deleted_at IS NULL;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.ascend_recompute_reading_awards(uuid, date, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ascend_recompute_reading_awards(uuid, date, text, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.ascend_recompute_journal_awards(p_user uuid, p_day date, p_tz text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_key       text        := to_char(p_day, 'YYYY-MM-DD');
  v_day_start timestamptz := p_day::timestamp AT TIME ZONE p_tz;
  v_day_end   timestamptz := (p_day + 1)::timestamp AT TIME ZONE p_tz;
  v_points    int         := 2; -- JOURNAL_POINTS.entryCompleted
  v_id        text        := 'journal_award_' || to_char(p_day, 'YYYY-MM-DD');
  v_written   timestamptz;
  v_at        timestamptz;
  v_kept      text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('journal_awards:' || p_user::text || ':' || v_key));

  SELECT min(j.created_at) INTO v_written
  FROM public.journal_entries j
  WHERE j.user_id = p_user
    AND j.deleted_at IS NULL
    AND j.entry_date = p_day
    AND btrim(j.content, E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF') <> '';

  IF v_written IS NOT NULL THEN
    SELECT pe.data->>'timestamp' INTO v_kept
    FROM public.point_entries pe
    WHERE pe.user_id = p_user AND pe.id = v_id AND pe.deleted_at IS NULL;
    v_at := least(greatest(v_written, v_day_start), now());
    INSERT INTO public.point_entries AS pe (user_id, id, data, created_at, updated_at)
    VALUES (p_user, v_id, jsonb_build_object(
      'id', v_id,
      'amount', v_points,
      'reason', 'Journal entry completed',
      'source', 'journal',
      'timestamp', coalesce(v_kept, to_char(v_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
      'metadata', jsonb_build_object('date', v_key)
    ), now(), now())
    ON CONFLICT (user_id, id) DO UPDATE
      SET data = EXCLUDED.data, deleted_at = NULL, updated_at = greatest(now(), pe.updated_at)
      WHERE pe.data IS DISTINCT FROM EXCLUDED.data OR pe.deleted_at IS NOT NULL;
  ELSE
    UPDATE public.point_entries pe
    SET deleted_at = now(), updated_at = greatest(now(), pe.updated_at)
    WHERE pe.user_id = p_user AND pe.id = v_id AND pe.deleted_at IS NULL;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.ascend_recompute_journal_awards(uuid, date, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ascend_recompute_journal_awards(uuid, date, text) TO service_role;

CREATE OR REPLACE FUNCTION public.ascend_recompute_focus_awards_day(p_user uuid, p_day date, p_tz text, p_floor boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_key       text        := to_char(p_day, 'YYYY-MM-DD');
  v_day_start timestamptz := p_day::timestamp AT TIME ZONE p_tz;
  v_day_end   timestamptz := (p_day + 1)::timestamp AT TIME ZONE p_tz;
  v_cap       integer     := 10; -- PFC_POINTS.focus.dailyCap
  v_per_point integer     := 12; -- PFC_POINTS.focus.minutesPerPoint
  v_fixed     integer     := 0;
  v_minutes   integer     := 0;
  v_used      integer     := 0;
  v_count     int         := 0;
  v_first     timestamptz;
  v_kept      text;
  v_kept_row  jsonb;
  v_kept_amt  integer;
  v_at        timestamptz;
  v_id        text        := 'focus_award_' || to_char(p_day, 'YYYY-MM-DD');
  v_part      record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('focus_awards:' || p_user::text || ':' || v_key));

  -- Sessions of the day: rows dated that day, and R1 / rule-2 rows of the next day with a part on it.
  SELECT count(*) INTO v_count
  FROM public.focus_logs f
  WHERE f.user_id = p_user
    AND f.deleted_at IS NULL
    AND (f.log_date = p_day
         OR ((f.planned_minutes IS NOT NULL OR f.points_rule = 2) AND f.log_date = p_day + 1
             AND EXISTS (SELECT 1 FROM public.ascend_focus_log_parts(p_tz, f) p WHERE p.part_day = p_day)));

  -- Old-rule rows only ever have parts on their own date (or the day before for R1), so one
  -- window covers every kind.
  FOR v_part IN
    SELECT p.part_points AS points, p.part_minutes AS minutes, p.part_at AS at
    FROM public.focus_logs f
    CROSS JOIN LATERAL public.ascend_focus_log_parts(p_tz, f) p
    WHERE f.user_id = p_user
      AND f.deleted_at IS NULL
      AND f.log_date BETWEEN p_day AND p_day + 1
      AND p.part_day = p_day
    ORDER BY p.part_at, f.id COLLATE "C", p.part_ord
  LOOP
    v_fixed := v_fixed + v_part.points;
    v_minutes := v_minutes + v_part.minutes;
    v_used := least(v_cap, v_fixed + v_minutes / v_per_point);
    IF v_first IS NULL AND v_used > 0 THEN
      v_first := coalesce(v_part.at, now());
    END IF;
  END LOOP;

  SELECT pe.data->>'timestamp', CASE WHEN (pe.data->>'amount') ~ '^-?[0-9]+$' THEN (pe.data->>'amount')::integer END,
         pe.data
  INTO v_kept, v_kept_amt, v_kept_row
  FROM public.point_entries pe
  WHERE pe.user_id = p_user AND pe.id = v_id AND pe.deleted_at IS NULL;

  IF p_floor AND v_used <= coalesce(v_kept_amt, 0) THEN
    RETURN; -- an earlier day never drops
  END IF;

  IF v_used > 0 THEN
    v_at := least(greatest(v_first, v_day_start), now(), v_day_end - interval '1 millisecond');
    INSERT INTO public.point_entries AS pe (user_id, id, data, created_at, updated_at)
    VALUES (p_user, v_id, jsonb_build_object(
      'id', v_id,
      'amount', v_used,
      'reason', 'Focus sessions (' || v_count || ')',
      'source', 'focus',
      'timestamp', coalesce(v_kept, to_char(v_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
      'metadata', jsonb_build_object('date', v_key, 'sessions', v_count)
    ) || jsonb_strip_nulls(jsonb_build_object('gainedAt', public.ascend_award_gained_at(v_kept_row, v_used))), now(), now())
    ON CONFLICT (user_id, id) DO UPDATE
      SET data = EXCLUDED.data, deleted_at = NULL, updated_at = greatest(now(), pe.updated_at)
      WHERE pe.data IS DISTINCT FROM EXCLUDED.data OR pe.deleted_at IS NOT NULL;
  ELSE
    UPDATE public.point_entries pe
    SET deleted_at = now(), updated_at = greatest(now(), pe.updated_at)
    WHERE pe.user_id = p_user AND pe.id = v_id AND pe.deleted_at IS NULL;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.ascend_recompute_focus_awards_day(uuid, date, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ascend_recompute_focus_awards_day(uuid, date, text, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.ascend_recompute_habit_awards(p_user uuid, p_day date, p_tz text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_key       text        := to_char(p_day, 'YYYY-MM-DD');
  v_day_start timestamptz := p_day::timestamp AT TIME ZONE p_tz;
  v_cap       int         := 10; -- PRESET_HABIT_POINTS.dailyCap
  v_used      int         := 0;
  v_alloc     int;
  v_at        timestamptz;
  v_id        text;
  v_kept      text[]      := '{}';
  v_item      record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('habit_awards:' || p_user::text || ':' || v_key));

  -- Checked daily presets of the day, one per preset name (the earliest), in check order.
  FOR v_item IN
    SELECT * FROM (
      SELECT DISTINCT ON (h.data->>'name')
        h.id,
        h.data->>'name' AS name,
        h.data->>'category' AS category,
        public.ascend_preset_habit_points(h.data) AS points,
        coalesce(
          public.ascend_instant(h.data->'completions'->v_key->>'updatedAt'),
          public.ascend_instant(h.data->>'updatedAt'),
          public.ascend_instant(h.data->>'createdAt')
        ) AS checked_at
      FROM public.habits h
      WHERE h.user_id = p_user
        AND h.deleted_at IS NULL
        AND coalesce(h.data->>'frequency', 'daily') = 'daily'
        AND public.ascend_preset_habit_points(h.data) > 0
        AND CASE jsonb_typeof(h.data->'completions')
              WHEN 'object' THEN coalesce(h.data->'completions'->v_key->>'done', '') = 'true'
              WHEN 'array'  THEN (h.data->'completions') ? v_key
              ELSE false END
      ORDER BY h.data->>'name', 5 NULLS LAST, h.id COLLATE "C"
    ) d
    ORDER BY d.checked_at NULLS LAST, d.id COLLATE "C"
  LOOP
    v_alloc := least(v_item.points, greatest(v_cap - v_used, 0));
    v_used := v_used + v_alloc;
    CONTINUE WHEN v_alloc <= 0;

    v_id := 'habit_award_' || v_item.id || '_' || v_key;
    v_kept := array_append(v_kept, v_id);
    v_at := least(greatest(coalesce(v_item.checked_at, now()), v_day_start), now());

    INSERT INTO public.point_entries AS pe (user_id, id, data, created_at, updated_at)
    VALUES (p_user, v_id, jsonb_build_object(
      'id', v_id,
      'amount', v_alloc,
      'reason', 'Habit completed: ' || v_item.name,
      'source', 'habit_completed',
      'timestamp', to_char(v_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'metadata', jsonb_strip_nulls(jsonb_build_object(
        'category', v_item.category,
        'habitId', v_item.id,
        'habitName', v_item.name,
        'periodKey', v_key
      ))
    ), now(), now())
    ON CONFLICT (user_id, id) DO UPDATE
      SET data = EXCLUDED.data, deleted_at = NULL, updated_at = greatest(now(), pe.updated_at)
      WHERE pe.data IS DISTINCT FROM EXCLUDED.data OR pe.deleted_at IS NOT NULL;
  END LOOP;

  -- Awards that no longer hold.
  UPDATE public.point_entries pe
  SET deleted_at = now(), updated_at = greatest(now(), pe.updated_at)
  WHERE pe.user_id = p_user
    AND pe.deleted_at IS NULL
    AND pe.data->'metadata'->>'periodKey' = v_key
    AND pe.id LIKE 'habit\_award\_%'
    AND NOT pe.id = ANY (v_kept);
END;
$function$;

REVOKE ALL ON FUNCTION public.ascend_recompute_habit_awards(uuid, date, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ascend_recompute_habit_awards(uuid, date, text) TO service_role;

CREATE OR REPLACE FUNCTION public.ascend_recompute_bad_habit_awards(p_user uuid, p_day date, p_tz text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_key       text        := to_char(p_day, 'YYYY-MM-DD');
  v_day_start timestamptz := p_day::timestamp AT TIME ZONE p_tz;
  v_used      int         := 0;
  v_alloc     int;
  v_kept      text[]      := '{}';
  v_id        text;
  v_at        timestamptz;
  v_occ       int;
  v_season    int;
  v_charged   int         := 0;
  v_base      jsonb       := '{}'::jsonb;
  v_extra     int;
  v_item      record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('bad_habit_awards:' || p_user::text || ':' || v_key));

  -- a) Resists: one log per habit (the earliest), every active bad habit, its own points in log
  --    order up to the cap; a resist that already earned goes first and keeps at least that much.
  --    Two passes (CR-10-2): first every resist gets back what it earned, then the rest of the cap
  --    goes in the same order, so a resist that earned first can't push out a later one's points.
  FOR v_item IN
    SELECT * FROM (
      SELECT DISTINCT ON (l.data->>'badHabitId')
        l.data->>'badHabitId' AS bh_id,
        coalesce(public.ascend_instant(l.data->>'createdAt'), 'epoch'::timestamptz) AS logged_at,
        l.id,
        coalesce((
          SELECT greatest(round(coalesce((pe.data->>'amount')::numeric, 0))::int, 0)
          FROM public.point_entries pe
          WHERE pe.user_id = p_user AND pe.deleted_at IS NULL
            AND pe.id = 'bad_habit_resist_' || (l.data->>'badHabitId') || '_' || v_key
        ), 0) AS earned
      FROM public.bad_habit_logs l
      JOIN public.bad_habits bh
        ON bh.user_id = l.user_id AND bh.id = l.data->>'badHabitId' AND bh.deleted_at IS NULL
      WHERE l.user_id = p_user AND l.deleted_at IS NULL
        AND l.data->>'date' = v_key AND l.data->>'status' = 'resisted'
      ORDER BY l.data->>'badHabitId', 2, l.id COLLATE "C"
    ) r
    ORDER BY (r.earned > 0) DESC, r.logged_at, r.id COLLATE "C"
  LOOP
    v_alloc := least(v_item.earned, greatest(6 - v_used, 0)); -- dailyCap
    v_used := v_used + v_alloc;
    v_base := v_base || jsonb_build_object(v_item.bh_id, v_alloc);
  END LOOP;

  FOR v_item IN
    SELECT * FROM (
      SELECT DISTINCT ON (l.data->>'badHabitId')
        l.data->>'badHabitId' AS bh_id,
        bh.data->>'name' AS name,
        public.ascend_bad_habit_points(bh.data) AS points,
        coalesce(public.ascend_instant(l.data->>'createdAt'), 'epoch'::timestamptz) AS logged_at,
        l.id,
        coalesce((
          SELECT greatest(round(coalesce((pe.data->>'amount')::numeric, 0))::int, 0)
          FROM public.point_entries pe
          WHERE pe.user_id = p_user AND pe.deleted_at IS NULL
            AND pe.id = 'bad_habit_resist_' || (l.data->>'badHabitId') || '_' || v_key
        ), 0) AS earned
      FROM public.bad_habit_logs l
      JOIN public.bad_habits bh
        ON bh.user_id = l.user_id AND bh.id = l.data->>'badHabitId' AND bh.deleted_at IS NULL
      WHERE l.user_id = p_user AND l.deleted_at IS NULL
        AND l.data->>'date' = v_key AND l.data->>'status' = 'resisted'
      ORDER BY l.data->>'badHabitId', 4, l.id COLLATE "C"
    ) r
    ORDER BY (r.earned > 0) DESC, r.logged_at, r.id COLLATE "C"
  LOOP
    v_alloc := coalesce((v_base->>v_item.bh_id)::int, 0);
    v_extra := least(greatest(greatest(v_item.earned, v_item.points) - v_alloc, 0), greatest(6 - v_used, 0)); -- dailyCap
    v_used := v_used + v_extra;
    v_alloc := v_alloc + v_extra;
    CONTINUE WHEN v_alloc <= 0;

    v_id := 'bad_habit_resist_' || v_item.bh_id || '_' || v_key;
    v_kept := array_append(v_kept, v_id);
    v_at := least(greatest(v_item.logged_at, v_day_start), now());

    INSERT INTO public.point_entries AS pe (user_id, id, data, created_at, updated_at)
    VALUES (p_user, v_id, jsonb_build_object(
      'id', v_id,
      'amount', v_alloc,
      'reason', 'Bad habit resisted: ' || coalesce(v_item.name, ''),
      'source', 'bad_habit_resisted',
      'timestamp', to_char(v_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'metadata', jsonb_build_object('badHabitId', v_item.bh_id, 'date', v_key, 'status', 'resisted')
    ), now(), now())
    ON CONFLICT (user_id, id) DO UPDATE
      SET data = EXCLUDED.data, deleted_at = NULL, updated_at = greatest(now(), pe.updated_at)
      WHERE pe.data IS DISTINCT FROM EXCLUDED.data OR pe.deleted_at IS NOT NULL;
  END LOOP;

  -- b) Occurred: every active bad habit; a new penalty is ascend_miss_penalty of its points, a
  --    live one keeps its amount. At most 4 slips are charged a day (BAD_HABIT_POINTS.dailyPenaltyLimit):
  --    the largest penalties, ties by the earlier log, then log id. A slip outside the 4 gets no row
  --    (its live row, if any, is removed in c) and gets one again if a larger slip is undone. Only the
  --    user's local today is ever recomputed, so earlier days stay frozen.
  IF EXISTS (SELECT 1 FROM public.bad_habit_logs l
             WHERE l.user_id = p_user AND l.deleted_at IS NULL
               AND l.data->>'date' = v_key AND l.data->>'status' = 'occurred') THEN
    -- The season total for the multiplier counts only rows that still hold (CR-09-23): a resist
    -- row whose log is now a slip (or gone), and a slip row whose log is no longer a slip, are
    -- removed first (step c would remove them anyway).
    UPDATE public.point_entries pe
    SET deleted_at = now(), updated_at = greatest(now(), pe.updated_at)
    WHERE pe.user_id = p_user
      AND pe.deleted_at IS NULL
      AND pe.data->'metadata'->>'date' = v_key
      AND ((pe.id LIKE 'bad\_habit\_resist\_%' AND NOT pe.id = ANY (v_kept))
           OR (pe.id LIKE 'bad\_habit\_occurred\_%' AND NOT EXISTS (
                 SELECT 1 FROM public.bad_habit_logs l
                 JOIN public.bad_habits bh
                   ON bh.user_id = l.user_id AND bh.id = l.data->>'badHabitId' AND bh.deleted_at IS NULL
                 WHERE l.user_id = p_user AND l.deleted_at IS NULL
                   AND l.data->>'date' = v_key AND l.data->>'status' = 'occurred'
                   AND pe.id = 'bad_habit_occurred_' || (l.data->>'badHabitId') || '_' || v_key)));
    v_season := public.ascend_season_points(p_user);

    FOR v_item IN
      WITH slip AS (
        SELECT DISTINCT ON (l.data->>'badHabitId')
          l.data->>'badHabitId' AS bh_id,
          bh.data->>'name' AS name,
          bh.data AS bh_data,
          bh.data->>'createdAt' AS habit_created,
          coalesce(public.ascend_instant(l.data->>'createdAt'), 'epoch'::timestamptz) AS logged_at,
          l.id AS log_id
        FROM public.bad_habit_logs l
        JOIN public.bad_habits bh
          ON bh.user_id = l.user_id AND bh.id = l.data->>'badHabitId' AND bh.deleted_at IS NULL
        WHERE l.user_id = p_user AND l.deleted_at IS NULL
          AND l.data->>'date' = v_key AND l.data->>'status' = 'occurred'
        ORDER BY l.data->>'badHabitId', 5, l.id COLLATE "C"
      ), counted AS (
        SELECT s.*,
          (SELECT greatest(round(-coalesce((pe.data->>'amount')::numeric, 0))::int, 0)
           FROM public.point_entries pe
           WHERE pe.user_id = p_user AND pe.deleted_at IS NULL
             AND pe.id = 'bad_habit_occurred_' || s.bh_id || '_' || v_key) AS kept_penalty,
          -- consecutiveOccurrences: 1 + the bad days in a row before the day (slipped or not logged).
          1 + public.ascend_bad_habit_bad_days_before(
            p_user, s.bh_id, p_day, public.ascend_local_date(s.habit_created, p_tz)) AS occ
        FROM slip s
      ), priced AS (
        SELECT c.*, public.ascend_miss_effective_multiplier(public.ascend_bad_habit_points(c.bh_data), c.occ, v_season) AS mult
        FROM counted c
      )
      -- Rank band (2026-11-24): a Beginner slip costs a flat 1; Starter to Trainer half, rounded up;
      -- Achiever+ as before (ascend_miss_penalty).
      SELECT p.bh_id, p.name, p.logged_at, p.mult, p.kept_penalty IS NOT NULL AS kept,
        coalesce(p.kept_penalty,
                 public.ascend_miss_penalty(public.ascend_bad_habit_points(p.bh_data), p.occ, v_season)) AS penalty
      FROM priced p
      ORDER BY 6 DESC, p.logged_at, p.log_id COLLATE "C"
    LOOP
      CONTINUE WHEN v_item.penalty <= 0;
      v_charged := v_charged + 1;
      CONTINUE WHEN v_charged > 4; -- dailyPenaltyLimit

      v_id := 'bad_habit_occurred_' || v_item.bh_id || '_' || v_key;
      v_kept := array_append(v_kept, v_id);
      CONTINUE WHEN v_item.kept;

      v_at := least(greatest(v_item.logged_at, v_day_start), now());
      INSERT INTO public.point_entries AS pe (user_id, id, data, created_at, updated_at)
      VALUES (p_user, v_id, jsonb_build_object(
        'id', v_id,
        'amount', -v_item.penalty,
        'reason', 'Bad habit occurred (' || v_item.mult || 'x penalty): ' || coalesce(v_item.name, ''),
        'source', 'bad_habit_occurred',
        'timestamp', to_char(v_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'metadata', jsonb_build_object('badHabitId', v_item.bh_id, 'date', v_key, 'status', 'occurred')
      ), now(), now())
      ON CONFLICT (user_id, id) DO UPDATE
        SET data = EXCLUDED.data, deleted_at = NULL, updated_at = greatest(now(), pe.updated_at);
    END LOOP;
  END IF;

  -- c) Rows that no longer hold.
  UPDATE public.point_entries pe
  SET deleted_at = now(), updated_at = greatest(now(), pe.updated_at)
  WHERE pe.user_id = p_user
    AND pe.deleted_at IS NULL
    AND pe.data->'metadata'->>'date' = v_key
    AND (pe.id LIKE 'bad\_habit\_resist\_%' OR pe.id LIKE 'bad\_habit\_occurred\_%')
    AND NOT pe.id = ANY (v_kept);
END;
$function$;

REVOKE ALL ON FUNCTION public.ascend_recompute_bad_habit_awards(uuid, date, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ascend_recompute_bad_habit_awards(uuid, date, text) TO service_role;

COMMIT;
