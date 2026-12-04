-- Price each bad-habit no-report at the season points left after earlier charges (2026-12-04).
-- Plan: knowledge/mode-a-no-report-rank-price-2026-12-04.md.
-- Bug: in ascend_process_penalties the no-report candidates were priced once, at the season the run
-- started with, so when one run charged several no-reports and an earlier charge took the season
-- across a rank line (200, 1400, 2000), the later no-reports still paid the old, higher price.
-- Preset habit misses were already priced per charge.
-- Fix: CREATE OR REPLACE of the LIVE body (pg_get_functiondef, 2026-12-04; equal to
-- 20261124120000_rank_penalties.sql) with one change: a no-report inside the day's slots takes its
-- multiplier and penalty from ascend_miss_effective_multiplier / ascend_miss_penalty at the current
-- v_season. Slot ranking (the day's price when its candidates are selected), slip amounts and slip
-- refunds are unchanged.
-- Same signature, so owner, SECURITY (invoker, as live) and search_path '' stay; ACL repeated below.
-- No backfill: no run so far crossed a line (0 users affected). Past rows stay.
-- Server only; the app has no mirror of the no-report loop.
-- Rollback: re-run the ascend_process_penalties body from 20261124120000_rank_penalties.sql.

BEGIN;

CREATE OR REPLACE FUNCTION public.ascend_process_penalties(p_user uuid, p_tz text, p_from date, p_to date, p_apply boolean)
 RETURNS TABLE(kind text, entity_id text, period text, amount integer, multiplier double precision)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_now_iso    text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_season     int  := public.ascend_season_points(p_user);
  v_username   text;
  v_partner    uuid;
  v_day        date;
  v_habit      record;
  v_bad        record;
  v_key        text;
  v_created    date;
  v_created_key text;
  v_cursor     text;
  v_cursor_day date;
  v_misses     int;
  v_mult       double precision;
  v_penalty    int;
  v_entry_id   text;
  v_done       boolean;
  v_slots      int;
  v_goal       jsonb;
  v_target     int;
  v_logged     int;
  v_avg        int;
  v_inserted   int;
  v_changed    boolean := false;
BEGIN
  SELECT pr.username INTO v_username FROM public.profiles pr WHERE pr.id = p_user;

  v_day := p_from;
  WHILE v_day <= p_to LOOP

    -- a) Preset habits
    FOR v_habit IN
      SELECT h.id, h.data
      FROM public.habits h
      WHERE h.user_id = p_user AND h.deleted_at IS NULL
        AND coalesce(h.data->>'isPreset', '') = 'true'
        AND coalesce((h.data->>'points')::numeric, 0) > 0
      ORDER BY h.created_at, h.id
    LOOP
      v_created := public.ascend_local_date(v_habit.data->>'createdAt', p_tz);
      IF v_created IS NULL OR v_day < v_created THEN
        CONTINUE;
      END IF;

      -- A missing frequency is daily, as in the app (habitPenalties.ts).
      IF coalesce(v_habit.data->>'frequency', 'daily') = 'daily' THEN
        v_key := to_char(v_day, 'YYYY-MM-DD');
        v_created_key := coalesce(v_habit.data->>'createdAtPeriod', to_char(v_created, 'YYYY-MM-DD'));
      ELSE
        IF extract(isodow FROM v_day) <> 7 THEN
          CONTINUE;
        END IF;
        v_key := public.ascend_week_key(v_day, p_tz);
        v_created_key := coalesce(v_habit.data->>'createdAtPeriod', public.ascend_week_key(v_created, p_tz));
      END IF;

      v_done := CASE jsonb_typeof(v_habit.data->'completions')
        WHEN 'object' THEN coalesce(v_habit.data->'completions'->v_key->>'done', '') = 'true'
        WHEN 'array'  THEN (v_habit.data->'completions') ? v_key
        ELSE false END;
      IF v_done THEN
        CONTINUE;
      END IF;

      IF EXISTS (
        SELECT 1 FROM public.point_entries pe
        WHERE pe.user_id = p_user
          AND (pe.id = 'habit_missed_' || v_habit.id || '_' || v_key
               OR (pe.data->>'source' = 'habit_missed'
                   AND pe.data->'metadata'->>'habitId' = v_habit.id
                   AND pe.data->'metadata'->>'period' = v_key))
      ) THEN
        CONTINUE;
      END IF;

      v_misses := 0;
      v_cursor := v_key;
      FOR i IN 1..(CASE WHEN coalesce(v_habit.data->>'frequency', 'daily') = 'daily' THEN 90 ELSE 52 END) LOOP
        EXIT WHEN v_cursor < v_created_key;
        EXIT WHEN CASE jsonb_typeof(v_habit.data->'completions')
          WHEN 'object' THEN coalesce(v_habit.data->'completions'->v_cursor->>'done', '') = 'true'
          WHEN 'array'  THEN (v_habit.data->'completions') ? v_cursor
          ELSE false END;
        v_misses := v_misses + 1;
        IF coalesce(v_habit.data->>'frequency', 'daily') = 'daily' THEN
          v_cursor := to_char(v_cursor::date - 1, 'YYYY-MM-DD');
        ELSE
          v_cursor := public.ascend_add_weeks(v_cursor, -1, p_tz);
        END IF;
      END LOOP;

      -- Rank band (2026-11-24): Beginner a flat 1, Starter to Trainer half rounded up, Achiever+ as before.
      v_mult := public.ascend_miss_effective_multiplier((v_habit.data->>'points')::numeric, v_misses, v_season);
      v_penalty := public.ascend_miss_penalty((v_habit.data->>'points')::numeric, v_misses, v_season);
      v_entry_id := 'habit_missed_' || v_habit.id || '_' || v_key;

      IF p_apply THEN
        INSERT INTO public.point_entries (user_id, id, data, created_at, updated_at)
        VALUES (p_user, v_entry_id, jsonb_build_object(
          'id', v_entry_id,
          'amount', -v_penalty,
          'reason', 'Missed habit (' || v_mult || 'x penalty): ' || (v_habit.data->>'name'),
          'source', 'habit_missed',
          'timestamp', v_now_iso,
          'metadata', jsonb_build_object('habitId', v_habit.id, 'habitName', v_habit.data->>'name', 'period', v_key, 'multiplier', v_mult)
        ), now(), now())
        ON CONFLICT (user_id, id) DO NOTHING;
        GET DIAGNOSTICS v_inserted = ROW_COUNT;
        IF v_inserted = 0 THEN
          CONTINUE;
        END IF;

        PERFORM public.create_notification_atomic(
          p_recipient_id => p_user,
          p_type => 'missed_habit',
          p_title => 'Habit Missed Penalty',
          p_message => 'You missed your habit "' || (v_habit.data->>'name') || '" for period ' || v_key || '. '
                       || CASE WHEN v_penalty > 0 THEN v_penalty || ' points deducted.' ELSE '' END,
          p_payload => jsonb_build_object('habitId', v_habit.id, 'habitName', v_habit.data->>'name', 'period', v_key,
                                          'dedupKey', 'missed_habit_' || v_habit.id || '_' || v_key)
        );
        FOR v_partner IN
          SELECT CASE WHEN ps.user1_id = p_user THEN ps.user2_id ELSE ps.user1_id END
          FROM public.partnerships ps
          WHERE ps.user1_id = p_user OR ps.user2_id = p_user
          ORDER BY ps.paired_at, ps.id
        LOOP
          PERFORM public.create_notification_atomic(
            p_recipient_id => v_partner,
            p_actor_id => p_user,
            p_type => 'partner_missed_habit',
            p_title => 'Streak Risk Warning',
            p_message => 'Your partner ' || coalesce(v_username, 'User') || ' missed their habit "' || (v_habit.data->>'name')
                         || '". Reach out to encourage them!',
            p_payload => jsonb_build_object('habitId', v_habit.id, 'habitName', v_habit.data->>'name', 'period', v_key,
                                            'dedupKey', 'partner_missed_habit_' || p_user || '_' || v_habit.id || '_' || v_key)
          );
        END LOOP;
        v_changed := true;
      END IF;

      v_season := greatest(v_season - v_penalty, 0);
      kind := 'habit_missed'; entity_id := v_habit.id; period := v_key; amount := -v_penalty; multiplier := v_mult;
      RETURN NEXT;
    END LOOP;

    -- b) Bad-habit no-reports: every active bad habit; ascend_miss_penalty of its points, the same
    --    as a slip. At most 4 bad habits lose points a day, slips and no-reports together
    --    (BAD_HABIT_POINTS.dailyPenaltyLimit): the day's live slip penalties and the new no-report
    --    candidates are ranked by amount (ties: slip first, then time, then id) and the top ones
    --    are charged; a no-report outside them gets a 0-point log, a slip outside them loses its
    --    penalty. A no-report already charged on the day keeps its slot. Settled once: the run that
    --    writes the day's no-report logs; later runs find no candidates and change nothing.
    --    Slots are ranked by the price when the day's candidates are selected (after the day's
    --    preset misses and earlier days); each charged no-report is then repriced at the season
    --    left after the earlier charges (like the preset misses above), so a
    --    charge that crosses a rank line lowers the next price. Accepted edge: a slip refunded
    --    outside the slots can be larger than a re-priced no-report inside them.
    v_key := to_char(v_day, 'YYYY-MM-DD');
    SELECT 4 - count(*) INTO v_slots -- dailyPenaltyLimit
    FROM public.point_entries pe
    WHERE pe.user_id = p_user AND pe.deleted_at IS NULL
      AND pe.id LIKE 'bad\_habit\_no\_report\_%' AND pe.data->'metadata'->>'date' = v_key;

    FOR v_bad IN
      WITH habit AS (
        SELECT bh.id, bh.data,
          public.ascend_local_date(bh.data->>'createdAt', p_tz) AS created,
          public.ascend_instant(bh.data->>'createdAt') AS at
        FROM public.bad_habits bh
        WHERE bh.user_id = p_user AND bh.deleted_at IS NULL
          AND coalesce(bh.data->>'isCompleted', '') <> 'true'
      ), missed AS (
        SELECT h.*,
          -- Bad days in a row before this one (slipped or not logged), the same walk as the app.
          1 + public.ascend_bad_habit_bad_days_before(p_user, h.id, v_day, h.created) AS occ
        FROM habit h
        WHERE h.created IS NOT NULL AND v_day >= h.created
          AND NOT EXISTS (
            SELECT 1 FROM public.bad_habit_logs l
            WHERE l.user_id = p_user
              AND ((l.deleted_at IS NULL AND l.data->>'badHabitId' = h.id AND l.data->>'date' = v_key)
                   OR l.id = 'no_report_' || h.id || '_' || v_key))
      ), candidate AS (
        SELECT 'no_report'::text AS what, 1 AS what_order, m.id AS bh_id, m.data, m.at, m.id AS tie_id, m.occ,
          public.ascend_miss_effective_multiplier(public.ascend_bad_habit_points(m.data), m.occ, v_season) AS mult,
          -- Rank band: a Beginner no-report costs a flat 1.
          public.ascend_miss_penalty(public.ascend_bad_habit_points(m.data), m.occ, v_season) AS penalty,
          NULL::text AS entry_id
        FROM missed m
        UNION ALL
        SELECT 'slip', 0, pe.data->'metadata'->>'badHabitId', NULL::jsonb, public.ascend_instant(pe.data->>'timestamp'),
          pe.id, NULL::int, NULL::double precision,
          greatest(round(-coalesce((pe.data->>'amount')::numeric, 0))::int, 0), pe.id
        FROM public.point_entries pe
        WHERE pe.user_id = p_user AND pe.deleted_at IS NULL
          AND pe.id LIKE 'bad\_habit\_occurred\_%' AND pe.data->'metadata'->>'date' = v_key
          AND EXISTS (SELECT 1 FROM missed)
      )
      SELECT c.*, row_number() OVER (ORDER BY c.penalty DESC, c.what_order, c.at NULLS LAST, c.tie_id COLLATE "C") AS rank
      FROM candidate c
      WHERE c.penalty > 0
      ORDER BY rank
    LOOP
      IF v_bad.what = 'slip' THEN
        CONTINUE WHEN v_bad.rank <= v_slots;
        -- Outside the day's top: this slip costs nothing after all.
        IF p_apply THEN
          UPDATE public.point_entries pe
          SET deleted_at = now(), updated_at = greatest(now(), pe.updated_at)
          WHERE pe.user_id = p_user AND pe.id = v_bad.entry_id AND pe.deleted_at IS NULL;
          v_changed := true;
        END IF;
        v_season := v_season + v_bad.penalty;
        kind := 'bad_habit_occurred_refunded'; entity_id := v_bad.bh_id; period := v_key; amount := v_bad.penalty; multiplier := NULL;
        RETURN NEXT;
        CONTINUE;
      END IF;

      IF v_bad.rank <= v_slots THEN
        v_mult := public.ascend_miss_effective_multiplier(public.ascend_bad_habit_points(v_bad.data), v_bad.occ, v_season);
        v_penalty := public.ascend_miss_penalty(public.ascend_bad_habit_points(v_bad.data), v_bad.occ, v_season);
      ELSE
        v_mult := 1;
        v_penalty := 0;
      END IF;

      IF p_apply THEN
        INSERT INTO public.bad_habit_logs (user_id, id, data, created_at, updated_at)
        VALUES (p_user, 'no_report_' || v_bad.bh_id || '_' || v_key, jsonb_build_object(
          'id', 'no_report_' || v_bad.bh_id || '_' || v_key,
          'badHabitId', v_bad.bh_id,
          'date', v_key,
          'status', 'no_report',
          'consecutiveOccurrences', v_bad.occ,
          'pointsAwardedOrDeducted', -v_penalty,
          'createdAt', v_now_iso
        ), now(), now())
        ON CONFLICT (user_id, id) DO NOTHING;
        GET DIAGNOSTICS v_inserted = ROW_COUNT;
        IF v_inserted = 0 THEN
          CONTINUE;
        END IF;
        v_changed := true;

        IF v_penalty > 0 THEN
          v_entry_id := 'bad_habit_no_report_' || v_bad.bh_id || '_' || v_key;
          INSERT INTO public.point_entries (user_id, id, data, created_at, updated_at)
          VALUES (p_user, v_entry_id, jsonb_build_object(
            'id', v_entry_id,
            'amount', -v_penalty,
            'reason', 'No-report bad habit penalty (' || v_mult || 'x penalty): ' || (v_bad.data->>'name'),
            'source', 'bad_habit_no_report',
            'timestamp', v_now_iso,
            'metadata', jsonb_build_object('badHabitId', v_bad.bh_id, 'badHabitName', v_bad.data->>'name', 'date', v_key, 'multiplier', v_mult)
          ), now(), now())
          ON CONFLICT (user_id, id) DO NOTHING;

          PERFORM public.create_notification_atomic(
            p_recipient_id => p_user,
            p_type => 'bad_habit_no_report',
            p_title => 'Bad Habit No-Report Penalty',
            p_message => 'No status reported for "' || (v_bad.data->>'name') || '" on ' || v_key || '. '
                         || v_penalty || ' points deducted.',
            p_payload => jsonb_build_object('badHabitId', v_bad.bh_id, 'badHabitName', v_bad.data->>'name', 'date', v_key,
                                            'dedupKey', 'bad_habit_' || v_bad.bh_id || '_' || v_key)
          );
        END IF;
      END IF;

      v_season := greatest(v_season - v_penalty, 0);
      kind := 'bad_habit_no_report'; entity_id := v_bad.bh_id; period := v_key; amount := -v_penalty; multiplier := v_mult;
      RETURN NEXT;
    END LOOP;

    -- c) Weekly exercise target removed 2026-10-17; earlier exercise_missed rows stay.

    v_day := v_day + 1;
  END LOOP;

  IF p_apply AND v_changed THEN
    v_season := public.ascend_season_points(p_user);
    UPDATE public.profiles SET season_points = v_season, total_points = v_season WHERE id = p_user;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.ascend_process_penalties(uuid, text, date, date, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ascend_process_penalties(uuid, text, date, date, boolean) TO service_role;

COMMIT;
