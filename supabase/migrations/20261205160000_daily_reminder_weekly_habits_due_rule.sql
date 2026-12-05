-- Evening check-in: a weekly habit counts as open only on the day the Dashboard and Habits rings count
-- it as due (2026-12-05). Keep in sync with src/lib/ui/navStatus.ts (getNavStatuses), which calls
-- habitsDueToday (src/lib/time/weeklyActivity.ts): a page is listed here when the nav shows it pending
-- or risk for the user's day. Change all three together.
--
-- Before (20261205140000): every habit not done for its period was counted, so an open weekly habit was
-- listed every evening of its week ("Still open today: 1 habit") while the rings showed today all done.
-- After: a habit is counted when it is not done for its period (unchanged: daily = the day key, any other
-- frequency = the week key, done as the app reads it after load) AND it is due today:
--   frequency is not exactly 'weekly' (daily, missing, empty or any other value: due every day, like
--   the app's `h.frequency !== 'weekly'`), or the user's local day (p_today, the profile zone's day) is a
--   Sunday, the last day of the app week (Monday to Sunday, ascend_week_key). A weekly habit done this
--   week is never open, so "due because done" adds nothing to the count.
-- Every other page rule, the labels, the payload (date, missing, views, dedupKey daily_reminder_<day>),
-- the signature, SECURITY DEFINER, search_path '' and the ACL (service_role only) are unchanged from
-- 20261205140000. ascend_run_local_reminders is not touched. No points: the function only calls
-- create_notification_atomic.
-- Rollback: re-run ascend_send_daily_reminder from 20261205140000_daily_reminder_follows_nav_status.sql
-- (its BEGIN ... COMMIT block, function body and REVOKE/GRANT).

BEGIN;

CREATE OR REPLACE FUNCTION public.ascend_send_daily_reminder(p_user uuid, p_today date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  -- Keep in sync with src/lib/ui/navStatus.ts (getNavStatuses) and habitsDueToday (src/lib/time/weeklyActivity.ts).
  v_today   text := to_char(p_today, 'YYYY-MM-DD');
  v_tz      text := public.ascend_user_timezone(p_user);
  v_week    text;
  v_weekday text := lower(btrim(to_char(p_today, 'Day')));
  -- JavaScript falsy values a jsonb field can hold (a missing field is SQL NULL).
  v_falsy   jsonb[] := ARRAY['false', '0', '""', 'null']::jsonb[];
  v_count   int;
  v_day     jsonb;
  v_open    boolean;
  v_tracker jsonb;
  v_start   timestamptz;
  v_created timestamptz;
  v_missing text[] := ARRAY[]::text[];
  v_views   text[] := ARRAY[]::text[];
BEGIN
  v_week := public.ascend_week_key(p_today, v_tz);

  -- 1. Habits: due today and not done for the current period (app: habitsDueToday, then
  -- completions[periodKey].done === true after load). A weekly habit is due only on Sunday (isodow 7)
  -- of the user's local day; earlier in the week an open one is not counted.
  SELECT count(*) INTO v_count
  FROM public.habits h
  CROSS JOIN LATERAL (
    SELECT h.data->'completions' AS c,
           CASE WHEN coalesce(nullif(h.data->>'frequency', ''), 'daily') = 'daily' THEN v_today ELSE v_week END AS k
  ) p
  WHERE h.user_id = p_user
    AND h.deleted_at IS NULL
    AND ((h.data->>'frequency') IS DISTINCT FROM 'weekly' OR extract(isodow FROM p_today) = 7)
    AND NOT coalesce(
      (jsonb_typeof(p.c) = 'array' AND p.c ? p.k)
      OR (jsonb_typeof(p.c) = 'object' AND jsonb_typeof(p.c->p.k) = 'object'
          AND (p.c->p.k->'done' IS NULL OR p.c->p.k->'done' = 'null'::jsonb OR NOT (p.c->p.k->'done' = ANY (v_falsy))))
      OR (jsonb_typeof(p.c) = 'object' AND p.c->p.k = 'true'::jsonb),
      false);
  IF v_count > 0 THEN
    v_missing := array_append(v_missing, v_count || ' habit' || CASE WHEN v_count > 1 THEN 's' ELSE '' END);
    v_views := array_append(v_views, 'habits');
  END IF;

  -- 2. Bad habits: active ones without a report today ('no_report' is not a report).
  SELECT count(*) INTO v_count
  FROM public.bad_habits b
  WHERE b.user_id = p_user
    AND b.deleted_at IS NULL
    AND NOT coalesce(NOT (b.data->'isCompleted' = ANY (v_falsy)), false)
    AND NOT EXISTS (
      SELECT 1 FROM public.bad_habit_logs l
      WHERE l.user_id = p_user
        AND l.deleted_at IS NULL
        AND l.data->>'badHabitId' = b.data->>'id'
        AND l.data->>'date' = v_today
        AND l.data->>'status' IS DISTINCT FROM 'no_report'
    );
  IF v_count > 0 THEN
    v_missing := array_append(v_missing, v_count || ' bad habit' || CASE WHEN v_count > 1 THEN 's' ELSE '' END || ' to report');
    v_views := array_append(v_views, 'bad-habits');
  END IF;

  -- 3. Exercise: open only once a workout exists.
  IF EXISTS (SELECT 1 FROM public.workouts w WHERE w.user_id = p_user AND w.deleted_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM public.workouts w WHERE w.user_id = p_user AND w.deleted_at IS NULL AND w.data->>'date' = v_today) THEN
    v_missing := array_append(v_missing, 'workout');
    v_views := array_append(v_views, 'exercise');
  END IF;

  -- 4. Reading: open only while a book is being read; done = pages read today.
  IF NOT EXISTS (
       SELECT 1 FROM public.reading_logs r
       WHERE r.user_id = p_user AND r.deleted_at IS NULL AND r.data->>'date' = v_today
         AND CASE jsonb_typeof(r.data->'pagesRead')
               WHEN 'number' THEN (r.data->>'pagesRead')::numeric > 0
               WHEN 'boolean' THEN r.data->'pagesRead' = 'true'::jsonb
               -- A number written as text, as JavaScript reads it; never a cast that can fail.
               WHEN 'string' THEN CASE WHEN btrim(r.data->>'pagesRead') ~ '^[+-]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][+-]?[0-9]+)?$'
                                            AND pg_input_is_valid(btrim(r.data->>'pagesRead'), 'numeric')
                                       THEN btrim(r.data->>'pagesRead')::numeric > 0 ELSE false END
               ELSE false
             END)
     AND EXISTS (SELECT 1 FROM public.reading_books bk WHERE bk.user_id = p_user AND bk.deleted_at IS NULL AND bk.data->>'status' = 'reading') THEN
    v_missing := array_append(v_missing, 'reading log');
    v_views := array_append(v_views, 'reading');
  END IF;

  -- 5. Skills: open once a skill exists.
  IF EXISTS (SELECT 1 FROM public.skills s WHERE s.user_id = p_user AND s.deleted_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM public.skill_logs s WHERE s.user_id = p_user AND s.deleted_at IS NULL AND s.data->>'date' = v_today) THEN
    v_missing := array_append(v_missing, 'skill practice');
    v_views := array_append(v_views, 'skills');
  END IF;

  -- 6. Time tracker: today's saved blocks, else the weekday template the app fills an untouched day with.
  SELECT d.data INTO v_day
  FROM public.time_tracker_days d
  WHERE d.user_id = p_user AND d.deleted_at IS NULL AND d.data->>'date' = v_today
  ORDER BY (d.id = v_today) DESC, d.updated_at DESC NULLS LAST
  LIMIT 1;
  v_open := CASE
       WHEN v_day ? 'blocks' THEN
         jsonb_typeof(v_day->'blocks') = 'array' AND EXISTS (
           SELECT 1 FROM jsonb_array_elements(v_day->'blocks') bl
           WHERE NOT coalesce(NOT (bl->'completed' = ANY (v_falsy)), false)
             AND NOT coalesce(NOT (bl->'skipped' = ANY (v_falsy)), false))
       WHEN coalesce(NOT (v_day->'cleared' = ANY (v_falsy)), false) THEN false
       ELSE EXISTS (
         SELECT 1 FROM public.time_tracker_templates t
         CROSS JOIN LATERAL (
           SELECT CASE
                    WHEN jsonb_typeof(t.data->'activeDays') = 'array' AND jsonb_array_length(t.data->'activeDays') > 0 THEN t.data->'activeDays'
                    WHEN jsonb_typeof(t.data->'autoApplyDays') = 'array' AND jsonb_array_length(t.data->'autoApplyDays') > 0 THEN t.data->'autoApplyDays'
                    ELSE '[]'::jsonb
                  END AS days
         ) td
         WHERE t.user_id = p_user AND t.deleted_at IS NULL
           AND jsonb_typeof(t.data->'blocks') = 'array' AND jsonb_array_length(t.data->'blocks') > 0
           AND EXISTS (SELECT 1 FROM jsonb_array_elements(td.days) dn WHERE jsonb_typeof(dn) = 'string' AND lower(dn #>> '{}') = v_weekday))
     END;
  IF v_open THEN
    v_missing := array_append(v_missing, 'time blocks');
    v_views := array_append(v_views, 'time-tracker');
  END IF;

  -- 7. Focus / PFC: open once a focus session exists (decision and emotion logs do not count).
  IF EXISTS (SELECT 1 FROM public.focus_logs f WHERE f.user_id = p_user AND f.deleted_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM public.focus_logs f WHERE f.user_id = p_user AND f.deleted_at IS NULL AND f.log_date = p_today) THEN
    v_missing := array_append(v_missing, 'focus session');
    v_views := array_append(v_views, 'prefrontal');
  END IF;

  -- 8. Journal: open once an entry exists.
  IF EXISTS (SELECT 1 FROM public.journal_entries j WHERE j.user_id = p_user AND j.deleted_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM public.journal_entries j WHERE j.user_id = p_user AND j.deleted_at IS NULL AND j.entry_date = p_today) THEN
    v_missing := array_append(v_missing, 'journal entry');
    v_views := array_append(v_views, 'journal');
  END IF;

  -- 9. Recovery: the tracker the app shows is the newest live one (createdAt, else startDate).
  SELECT t.data INTO v_tracker
  FROM public.addiction_trackers t
  WHERE t.user_id = p_user AND t.deleted_at IS NULL
  ORDER BY coalesce(public.ascend_instant(t.data->>'createdAt'), public.ascend_instant(t.data->>'startDate'), 'epoch'::timestamptz) DESC, t.id
  LIMIT 1;
  IF v_tracker IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.recovery_checkins c WHERE c.user_id = p_user AND c.deleted_at IS NULL AND c.id = v_today) THEN
    v_start := public.ascend_instant(v_tracker->>'startDate');
    v_created := coalesce(public.ascend_instant(v_tracker->>'createdAt'), v_start);
    -- No status on the first day or on the day the streak restarted (recoveryCheckinBlock).
    IF nullif(v_tracker->>'id', '') IS NOT NULL
       AND v_start IS NOT NULL
       AND (v_created AT TIME ZONE v_tz)::date < p_today
       AND (v_start AT TIME ZONE v_tz)::date <> p_today THEN
      v_missing := array_append(v_missing, 'daily tracker');
      v_views := array_append(v_views, 'recovery');
    END IF;
  END IF;

  IF coalesce(array_length(v_missing, 1), 0) > 0 THEN
    PERFORM public.create_notification_atomic(
      p_recipient_id => p_user,
      p_actor_id => NULL,
      p_actor_username => 'Ascend System',
      p_actor_avatar => '⚡',
      p_type => 'daily_reminder',
      p_title => 'Evening check-in',
      p_message => 'Still open today: ' || array_to_string(v_missing, ', ') || '.',
      p_payload => jsonb_build_object('date', v_today, 'missing', v_missing, 'views', v_views, 'dedupKey', 'daily_reminder_' || v_today)
    );
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.ascend_send_daily_reminder(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ascend_send_daily_reminder(uuid, date) TO service_role;

COMMIT;
