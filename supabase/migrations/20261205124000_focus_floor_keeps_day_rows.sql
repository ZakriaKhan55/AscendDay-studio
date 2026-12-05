-- Focus: floor mode (an earlier day) no longer removes that day's other focus rows (2026-12-05, full
-- audit SQL note).
-- ascend_recompute_focus_awards_day(p_floor = true) runs for yesterday and must never take anything away
-- from it. It already returns early when the award would drop, but when it raised or kept the award it
-- still ran its last UPDATE, which soft-deletes every other (non focus_award_) focus row stamped in
-- that day. Skill and reading return before the same UPDATE in floor mode.
-- Change: CREATE OR REPLACE of the LIVE body (pg_get_functiondef 2026-12-05; equal to
-- 20261118133000_award_gained_at.sql) with one change: IF p_floor THEN RETURN before that UPDATE,
-- exactly as ascend_recompute_skill_awards does. Today (p_floor = false) is unchanged.
-- Zero effect today: live check 2026-12-05, all live focus rows are focus_award_* (app writes to
-- point_entries are dropped by point_entries_guard_server_owned), so the UPDATE never matched.
-- Server only; src/lib/points/focusAwards.ts has no mirror of this clean-up.
-- Same signature, so owner, SECURITY DEFINER and search_path '' stay; ACL repeated as live.
-- Order: any time; safe before or after the app update.
-- Rollback: re-run the body from 20261118133000_award_gained_at.sql.

BEGIN;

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

  IF p_floor THEN
    RETURN; -- never takes anything away from an earlier day
  END IF;

  UPDATE public.point_entries pe
  SET deleted_at = now(), updated_at = greatest(now(), pe.updated_at)
  WHERE pe.user_id = p_user
    AND pe.deleted_at IS NULL
    AND pe.id NOT LIKE 'focus\_award\_%'
    AND pe.data->>'source' = 'focus'
    AND public.ascend_instant(pe.data->>'timestamp') >= v_day_start
    AND public.ascend_instant(pe.data->>'timestamp') < v_day_end;
END;
$function$;

REVOKE ALL ON FUNCTION public.ascend_recompute_focus_awards_day(uuid, date, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ascend_recompute_focus_awards_day(uuid, date, text, boolean) TO service_role;

COMMIT;
