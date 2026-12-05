-- Time Tracker: a grace-window award for yesterday is stamped inside yesterday (2026-12-05, full audit
-- SQL L2).
-- time_tracker_days_award_points recomputes yesterday too before 02:00 local. When yesterday's routine
-- first reached 50 % in that window, the new time_tracker_<yesterday> row was stamped now (today), so
-- it counted in today's points, today's league period and, on a Monday or season start, the new
-- week/season. Skill, reading and focus already clamp an earlier day's new row to that day's last
-- millisecond.
-- Change: CREATE OR REPLACE of the LIVE body (pg_get_functiondef 2026-12-05; equal to
-- 20261118133000_award_gained_at.sql) with one change: a NEW row's timestamp is
-- least(now(), end of p_day in the user's time zone - 1 ms). For today that is still now. An existing
-- row keeps its own timestamp as before; amount, reason, metadata and gainedAt are unchanged.
-- The day end uses ascend_user_timezone(p_user), the same zone the trigger used to pick p_day.
-- Client mirror changed in the same commit: src/lib/points/timeTrackerAwards.ts (dayLastMs clamp).
-- Same signature, so owner, SECURITY DEFINER and search_path '' stay; ACL repeated as live.
-- No backfill: live check 2026-12-05, 0 of 89 live time tracker rows are stamped outside their day.
-- Order: any time; safe before or after the app update (the app only previews the row).
-- Rollback: re-run the body from 20261118133000_award_gained_at.sql.

BEGIN;

CREATE OR REPLACE FUNCTION public.ascend_recompute_time_tracker_award(p_user uuid, p_day date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_key       text := to_char(p_day, 'YYYY-MM-DD');
  v_id        text := 'time_tracker_' || to_char(p_day, 'YYYY-MM-DD');
  v_blocks    jsonb;
  v_total     integer := 0;
  v_skipped   integer := 0;
  v_completed integer := 0;
  v_excluded  integer := 0;
  v_denom     integer;
  v_points    integer := 0;
  v_percent   integer := 0;
  v_metadata  jsonb;
  v_current   jsonb;
  -- A new row is never stamped after the day's last millisecond (grace-window award for yesterday).
  v_day_end   timestamptz := (p_day + 1)::timestamp AT TIME ZONE public.ascend_user_timezone(p_user);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('time_tracker_awards:' || p_user::text || ':' || v_key));

  SELECT d.data->'blocks' INTO v_blocks
  FROM public.time_tracker_days d
  WHERE d.user_id = p_user AND d.id = v_key AND d.deleted_at IS NULL;

  IF jsonb_typeof(v_blocks) = 'array' THEN
    SELECT count(*),
           count(*) FILTER (WHERE b->'skipped' = 'true'::jsonb),
           count(*) FILTER (WHERE b->'completed' = 'true'::jsonb)
    INTO v_total, v_skipped, v_completed
    FROM jsonb_array_elements(v_blocks) AS b;
  END IF;

  IF v_total > 0 THEN
    IF v_total > 3 THEN
      v_excluded := least(v_skipped, least((3 * v_total) / 10, 3));
    END IF;
    v_denom := v_total - v_excluded;
    IF v_denom > 0 THEN
      v_points := CASE WHEN v_completed * 100 >= 80 * v_denom THEN 5
                       WHEN v_completed * 100 >= 50 * v_denom THEN 3
                       ELSE 0 END;
      v_percent := (200 * v_completed + v_denom) / (2 * v_denom);
    END IF;
  END IF;

  IF v_points > 0 THEN
    v_metadata := jsonb_build_object('date', v_key, 'percentage', v_percent, 'pointsAwarded', v_points);
    SELECT pe.data INTO v_current
    FROM public.point_entries pe
    WHERE pe.user_id = p_user AND pe.id = v_id AND pe.deleted_at IS NULL;
    IF v_current IS NOT NULL
       AND v_current->'amount' = to_jsonb(v_points)
       AND v_current->'metadata' = v_metadata THEN
      RETURN;
    END IF;
    INSERT INTO public.point_entries AS pe (user_id, id, data, created_at, updated_at)
    VALUES (p_user, v_id, jsonb_build_object(
      'id', v_id,
      'amount', v_points,
      'reason', 'Time Tracker daily routine completed (' || v_percent || '%): ' || v_points || ' pts',
      'source', 'time_tracker',
      'timestamp', coalesce(v_current->>'timestamp', to_char(least(now(), v_day_end - interval '1 millisecond') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
      'metadata', v_metadata
    ) || jsonb_strip_nulls(jsonb_build_object('gainedAt', public.ascend_award_gained_at(v_current, v_points))), now(), now())
    ON CONFLICT (user_id, id) DO UPDATE
      SET data = EXCLUDED.data, deleted_at = NULL, updated_at = greatest(now(), pe.updated_at);
  ELSE
    UPDATE public.point_entries pe
    SET deleted_at = now(), updated_at = greatest(now(), pe.updated_at)
    WHERE pe.user_id = p_user AND pe.id = v_id AND pe.deleted_at IS NULL;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.ascend_recompute_time_tracker_award(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ascend_recompute_time_tracker_award(uuid, date) TO service_role;

COMMIT;
