-- Flood caps no longer depend on notification rows (final audit 2026-12-06, N1). The recipient may delete
-- their own notices (bell Clear, policy "Users can delete their own notifications") and edit them (the
-- UPDATE policy has no column limit), and until now the caps counted those rows:
--   send_partner_invite_atomic   3 invites per sender -> recipient and 10 per sender in 24 h
--   create_notification_atomic   3 partner_nudge / 3 challenge_created per sender -> recipient in 24 h
--   notifications_send_push      at most 10 pushes per recipient in 10 minutes
-- Now each one writes a row to public.notification_send_log (server only: RLS on, no policies, no
-- grants to anon/authenticated) when a send really happens and counts that log instead. Rows of the
-- last 24 hours of invite / nudge / challenge notices are copied in, and the pushes the old 10-minute
-- cap let through (first 10 non-midnight notices per subscribed recipient in the last 10 minutes), so
-- the caps carry over unchanged. The push cap takes a per-recipient advisory lock before its count and
-- writes its log row only after net.http_post queued the request. A member's nudge reserves its daily
-- key in the log (unique on recipient, kind, dedup_key), so clearing the notice does not reopen the day.
-- ascend_purge_old_logs deletes log rows older than 2 days (the caps read 24 h at most).
-- Also: the nudge dedup key day is the sender's local today on the server (ascend_user_timezone), not
-- the client's payload.date. create_notification_atomic takes a per-sender advisory lock before its cap
-- count. send_partner_invite_atomic and create_notification_atomic move from search_path 'public' to ''
-- (every name in them is already schema-qualified). Signatures, SECURITY DEFINER and ACLs are unchanged.
-- Client: nothing changes. The app reads, marks read and clears notices as before; the nudge button
-- keeps its own once-a-day guard; a capped or deduped call still returns NULL or the existing id.
-- Rollback: re-create the four functions from their bodies before this file (live 2026-12-06: see the
-- Mode B report), then DROP TABLE public.notification_send_log.

BEGIN;

CREATE TABLE IF NOT EXISTS public.notification_send_log (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id     uuid REFERENCES auth.users (id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('partner_invite', 'partner_nudge', 'challenge_created', 'push')),
  sent_at      timestamptz NOT NULL DEFAULT now(),
  dedup_key    text
);

CREATE INDEX IF NOT EXISTS notification_send_log_actor_idx ON public.notification_send_log (actor_id, kind, sent_at);
CREATE INDEX IF NOT EXISTS notification_send_log_recipient_idx ON public.notification_send_log (recipient_id, kind, sent_at);
CREATE INDEX IF NOT EXISTS notification_send_log_sent_at_idx ON public.notification_send_log (sent_at);
-- One reservation per daily key (partner_nudge_<sender>_<local day>), whatever happens to the notice.
CREATE UNIQUE INDEX IF NOT EXISTS notification_send_log_dedup_key_idx
  ON public.notification_send_log (recipient_id, kind, dedup_key) WHERE dedup_key IS NOT NULL;

ALTER TABLE public.notification_send_log ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.notification_send_log FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.notification_send_log_id_seq FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.notification_send_log TO service_role;

-- Carry the last 24 hours over so no cap restarts at zero. A nudge brings its daily key along.
INSERT INTO public.notification_send_log (actor_id, recipient_id, kind, sent_at, dedup_key)
SELECT n.actor_id, n.recipient_id, n.type::text, n.created_at,
       CASE WHEN n.type = 'partner_nudge' THEN n.payload->>'dedupKey' END
FROM public.notifications n
WHERE n.type IN ('partner_invite', 'partner_nudge', 'challenge_created')
  AND n.actor_id IS NOT NULL
  AND n.created_at > now() - interval '24 hours'
  AND NOT EXISTS (SELECT 1 FROM public.notification_send_log l WHERE l.kind = n.type::text AND l.sent_at = n.created_at
                  AND l.recipient_id = n.recipient_id AND l.actor_id = n.actor_id)
ON CONFLICT DO NOTHING;

-- Pushes at cutover, from the old cap's inputs: it pushed a notice while at most 10 non-midnight
-- notices (that one included) reached the subscribed recipient in 10 minutes, so the first 10 of the
-- last 10 minutes per recipient count as sent pushes.
INSERT INTO public.notification_send_log (actor_id, recipient_id, kind, sent_at)
SELECT NULL, r.recipient_id, 'push', r.created_at
FROM (
  SELECT n.recipient_id, n.created_at,
         row_number() OVER (PARTITION BY n.recipient_id ORDER BY n.created_at, n.id) AS rn
  FROM public.notifications n
  WHERE n.created_at > now() - interval '10 minutes'
    AND n.type::text <> ALL (ARRAY['missed_habit', 'bad_habit_no_report', 'partner_missed_habit', 'missed_exercise_target'])
    AND EXISTS (SELECT 1 FROM public.push_subscriptions ps WHERE ps.user_id = n.recipient_id)
) r
WHERE r.rn <= 10
  AND NOT EXISTS (SELECT 1 FROM public.notification_send_log l WHERE l.kind = 'push'
                  AND l.recipient_id = r.recipient_id AND l.sent_at = r.created_at);

CREATE OR REPLACE FUNCTION public.send_partner_invite_atomic(p_invite_id uuid, p_from_user_id uuid, p_from_username text, p_from_avatar text, p_to_user_id uuid, p_to_username text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_count INT;
  v_existing_partner UUID;
  v_invite public.partner_invites;
  v_from_username TEXT;
  v_from_avatar TEXT;
  v_to_username TEXT;
  v_pending_id UUID;
  v_pair_sent INT;
  v_total_sent INT;
BEGIN
  -- 0. Authorization check: caller must be p_from_user_id
  IF auth.uid() IS NULL OR auth.uid() != p_from_user_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'Unauthorized');
  END IF;

  -- 1. Validate inputs
  IF p_from_user_id IS NULL OR p_to_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Sender and recipient IDs must be provided.');
  END IF;

  IF p_from_user_id = p_to_user_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'You cannot send an invite to yourself.');
  END IF;

  -- Lock both users (fixed order, same as accept_partner_invite_atomic) so the cap holds
  PERFORM pg_advisory_xact_lock(hashtext('partner_cap:' || LEAST(p_from_user_id, p_to_user_id)::text));
  PERFORM pg_advisory_xact_lock(hashtext('partner_cap:' || GREATEST(p_from_user_id, p_to_user_id)::text));

  -- 2. Check if already active partners (UUIDs only, no ILIKE)
  SELECT id INTO v_existing_partner
  FROM public.partnerships
  WHERE (user1_id = p_from_user_id AND user2_id = p_to_user_id)
     OR (user1_id = p_to_user_id AND user2_id = p_from_user_id)
  LIMIT 1;

  IF v_existing_partner IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'You are already accountability partners.');
  END IF;

  -- 3. Check if sender or recipient already has 5 partners
  SELECT COUNT(*) INTO v_count
  FROM public.partnerships
  WHERE user1_id = p_from_user_id OR user2_id = p_from_user_id;

  IF v_count >= 5 THEN
    RETURN jsonb_build_object('success', false, 'error', 'You have reached the maximum limit of 5 accountability partners.');
  END IF;

  SELECT COUNT(*) INTO v_count
  FROM public.partnerships
  WHERE user1_id = p_to_user_id OR user2_id = p_to_user_id;

  IF v_count >= 5 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Target user has reached the maximum limit of 5 accountability partners.');
  END IF;

  -- Usernames and the sender's avatar come from profiles, not from the caller
  SELECT username, avatar INTO v_from_username, v_from_avatar FROM public.profiles WHERE id = p_from_user_id;
  SELECT username INTO v_to_username FROM public.profiles WHERE id = p_to_user_id;

  -- 3b. Sending again while the caller's invite still waits keeps that invite: same id, no new
  -- notice or push (Security B1).
  SELECT id INTO v_pending_id
  FROM public.partner_invites
  WHERE from_user_id = p_from_user_id AND to_user_id = p_to_user_id AND status = 'pending'
  LIMIT 1;

  IF v_pending_id IS NOT NULL THEN
    RETURN jsonb_build_object('success', true, 'invite_id', v_pending_id);
  END IF;

  -- 3c. Flood caps (Security B1), counted from the server-only send log (the recipient can delete
  -- the invite notices, so they no longer count): at most 3 to the same person and 10 in total per
  -- sender in the last 24 hours.
  SELECT count(*) FILTER (WHERE l.recipient_id = p_to_user_id), count(*)
  INTO v_pair_sent, v_total_sent
  FROM public.notification_send_log l
  WHERE l.actor_id = p_from_user_id
    AND l.kind = 'partner_invite'
    AND l.sent_at > now() - interval '24 hours';

  IF v_pair_sent >= 3 THEN
    RETURN jsonb_build_object('success', false, 'error', 'You can invite the same person 3 times a day. Try again tomorrow.');
  END IF;

  IF v_total_sent >= 10 THEN
    RETURN jsonb_build_object('success', false, 'error', 'You can send 10 partner invites a day. Try again tomorrow.');
  END IF;

  -- 4. Clean up any stale or existing invites between these two users (UUIDs only, no ILIKE)
  DELETE FROM public.partner_invites
  WHERE (from_user_id = p_from_user_id AND to_user_id = p_to_user_id)
     OR (from_user_id = p_to_user_id AND to_user_id = p_from_user_id);

  -- 5. Insert new pending invite (runs with SECURITY DEFINER privileges)
  INSERT INTO public.partner_invites (
    id,
    from_user_id,
    from_username,
    from_avatar,
    to_user_id,
    to_username,
    status,
    created_at
  )
  VALUES (
    p_invite_id,
    p_from_user_id,
    COALESCE(v_from_username, p_from_username),
    COALESCE(v_from_avatar, '🧑'),
    p_to_user_id,
    COALESCE(v_to_username, p_to_username),
    'pending',
    NOW()
  )
  RETURNING * INTO v_invite;

  -- 5b. Every new invite counts for the caps above, whatever happens to its notice later.
  INSERT INTO public.notification_send_log (actor_id, recipient_id, kind)
  VALUES (p_from_user_id, p_to_user_id, 'partner_invite');

  RETURN jsonb_build_object(
    'success', true,
    'invite_id', v_invite.id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.send_partner_invite_atomic(uuid, uuid, text, text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_partner_invite_atomic(uuid, uuid, text, text, uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.create_notification_atomic(p_recipient_id uuid, p_actor_id uuid DEFAULT NULL::uuid, p_actor_username text DEFAULT NULL::text, p_actor_avatar text DEFAULT NULL::text, p_type character varying DEFAULT 'system'::character varying, p_title text DEFAULT NULL::text, p_message text DEFAULT ''::text, p_payload jsonb DEFAULT '{}'::jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_actor_id UUID;
  v_actor_username TEXT;
  v_actor_avatar TEXT;
  v_notif_id UUID;
  v_dedup_key TEXT;
  v_inserted BOOLEAN := FALSE;
  v_reserved BIGINT;
  v_notif_partner_activity BOOLEAN := TRUE;
  v_notif_daily_reminder BOOLEAN := TRUE;
  v_notif_sunday_planning BOOLEAN := TRUE;
BEGIN
  -- Server-issued only (Security B1): the invite trigger sends partner_invite, the midnight penalty
  -- job sends the missed-habit notices. A member's own call is dropped, so no member can push free
  -- text or repeat these. The shared_challenges triggers send the pact ones. addiction_milestone
  -- (recovery milestones, retired 2026-11-09) has no sender left; it stays listed until its last
  -- row is purged.
  IF p_type IN ('partner_invite', 'addiction_milestone', 'partner_missed_habit',
                'missed_habit', 'bad_habit_no_report')
     AND auth.uid() IS NOT NULL AND pg_catalog.pg_trigger_depth() = 0 THEN
    RETURN NULL;
  END IF;

  IF p_type IN ('partner_pledge_done', 'challenge_completed', 'challenge_created')
     AND auth.uid() IS NOT NULL AND pg_catalog.pg_trigger_depth() = 0 THEN
    RETURN NULL;
  END IF;

  IF p_type IN ('partner_invite_accepted', 'partner_invite_declined', 'partner_removed', 'challenge_deleted')
     AND auth.uid() IS NOT NULL
     AND coalesce(current_setting('ascend.server_notice', true), '') <> '1' THEN
    RETURN NULL;
  END IF;

  IF auth.uid() IS NOT NULL THEN
    v_actor_id := auth.uid();
  ELSIF p_type IN ('partner_pledge_done', 'challenge_completed', 'challenge_created', 'partner_missed_habit', 'partner_nudge') THEN
    v_actor_id := p_actor_id;
  ELSE
    v_actor_id := NULL;
  END IF;

  IF v_actor_id IS NOT NULL THEN
    SELECT username, avatar INTO v_actor_username, v_actor_avatar
    FROM public.profiles
    WHERE id = v_actor_id;

    IF v_actor_username IS NULL THEN
      v_actor_username := COALESCE(p_actor_username, 'User');
    END IF;
    IF v_actor_avatar IS NULL THEN
      v_actor_avatar := COALESCE(p_actor_avatar, '🧑');
    END IF;
  ELSE
    v_actor_username := NULL;
    v_actor_avatar := NULL;
  END IF;

  IF p_type IN ('addiction_milestone', 'missed_habit', 'bad_habit_no_report') THEN
    IF auth.uid() IS NOT NULL AND p_recipient_id != auth.uid() THEN
      RAISE EXCEPTION 'Unauthorized: recipient must equal authenticated user for self notifications';
    END IF;

  ELSIF p_type IN ('partner_pledge_done', 'challenge_completed', 'challenge_created', 'partner_missed_habit', 'partner_nudge') THEN
    IF v_actor_id IS NULL THEN
      RAISE EXCEPTION 'Unauthorized: authenticated session required for partner activity notifications';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.partnerships
      WHERE (user1_id = v_actor_id AND user2_id = p_recipient_id)
         OR (user2_id = v_actor_id AND user1_id = p_recipient_id)
    ) THEN
      RAISE EXCEPTION 'Unauthorized: active partnership required between sender and recipient';
    END IF;

  ELSIF p_type IN ('partner_invite', 'partner_invite_declined', 'partner_invite_accepted', 'partner_removed', 'challenge_deleted') THEN
    IF auth.uid() IS NULL THEN
      RAISE EXCEPTION 'Unauthorized: authenticated session required for invite notifications';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.partner_invites
      WHERE (from_user_id = auth.uid() AND to_user_id = p_recipient_id)
         OR (to_user_id = auth.uid() AND from_user_id = p_recipient_id)
    ) AND NOT EXISTS (
      SELECT 1 FROM public.partnerships
      WHERE (user1_id = auth.uid() AND user2_id = p_recipient_id)
         OR (user2_id = auth.uid() AND user1_id = p_recipient_id)
    ) THEN
      RAISE EXCEPTION 'Unauthorized: caller must be a party to the invite or partnership';
    END IF;

  ELSIF p_type IN ('daily_reminder', 'sunday_planning') OR p_type LIKE 'league_%' THEN
    IF auth.uid() IS NOT NULL THEN
      RAISE EXCEPTION 'Unauthorized: system notifications cannot be triggered by authenticated clients';
    END IF;

  ELSE
    RAISE EXCEPTION 'Unauthorized or invalid notification type: %', p_type;
  END IF;

  IF auth.uid() IS NOT NULL THEN
    p_title := left(p_title, 120);
    p_message := left(coalesce(p_message, ''), 500);
    IF length(coalesce(p_payload, '{}'::jsonb)::text) > 2000 THEN
      RAISE EXCEPTION 'Notification payload too large';
    END IF;
    -- At most 3 nudges / 3 new-challenge notices per sender -> recipient pair in 24 hours, counted
    -- from the server-only send log (the recipient can delete or edit the notices themselves). The
    -- sender lock makes two calls at once count each other.
    IF p_type IN ('partner_nudge', 'challenge_created') THEN
      PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('notification_cap:' || v_actor_id::text));
      IF (
        SELECT count(*) FROM public.notification_send_log l
        WHERE l.recipient_id = p_recipient_id
          AND l.actor_id = v_actor_id
          AND l.kind = p_type
          AND l.sent_at > now() - interval '24 hours'
      ) >= 3 THEN
        RETURN NULL;
      END IF;
    END IF;
  END IF;

  SELECT 
    COALESCE(notif_partner_activity, TRUE),
    COALESCE(notif_daily_reminder, TRUE),
    COALESCE(notif_sunday_planning, TRUE)
  INTO 
    v_notif_partner_activity,
    v_notif_daily_reminder,
    v_notif_sunday_planning
  FROM public.profiles
  WHERE id = p_recipient_id;

  IF p_type IN ('partner_nudge', 'challenge_completed', 'challenge_created', 'partner_pledge_done', 'partner_missed_habit') AND v_notif_partner_activity IS FALSE THEN
    RETURN NULL;
  END IF;

  IF p_type IN ('daily_reminder') AND v_notif_daily_reminder IS FALSE THEN
    RETURN NULL;
  END IF;

  IF p_type IN ('sunday_planning') AND v_notif_sunday_planning IS FALSE THEN
    RETURN NULL;
  END IF;

  -- SEC-01 (2026-11-21): a member's nudge never takes a client-chosen dedup key. The server builds it
  -- in the sender's own namespace, partner_nudge_<auth uid>_<YYYY-MM-DD>, the same shape the app sends,
  -- so one nudge per sender -> recipient per day stays deduped while a key like daily_reminder_<date>,
  -- sunday_planning_<week> or challenge_completed_<pact> can no longer be pre-claimed. The day is the
  -- sender's local today on the server (profile time zone, ascend_user_timezone), never payload.date,
  -- so a hand-made call can't pick another day to get past the dedup.
  IF p_type = 'partner_nudge' AND auth.uid() IS NOT NULL THEN
    p_payload := jsonb_set(
      CASE WHEN jsonb_typeof(p_payload) = 'object' THEN p_payload ELSE '{}'::jsonb END,
      '{dedupKey}',
      to_jsonb('partner_nudge_' || auth.uid()::text || '_' ||
        to_char(now() AT TIME ZONE public.ascend_user_timezone(auth.uid()), 'YYYY-MM-DD'))
    );
    -- Reserve the day in the server-only log, not in the notice the recipient can clear. A second
    -- call that day returns the notice if it is still there, else NULL, and writes nothing.
    -- This row is also the nudge's entry for the 3-in-24-hours cap above.
    INSERT INTO public.notification_send_log (actor_id, recipient_id, kind, dedup_key)
    VALUES (v_actor_id, p_recipient_id, 'partner_nudge', p_payload->>'dedupKey')
    ON CONFLICT (recipient_id, kind, dedup_key) WHERE dedup_key IS NOT NULL DO NOTHING
    RETURNING id INTO v_reserved;
    IF v_reserved IS NULL THEN
      SELECT id INTO v_notif_id
      FROM public.notifications
      WHERE recipient_id = p_recipient_id AND payload->>'dedupKey' = p_payload->>'dedupKey'
      LIMIT 1;
      RETURN v_notif_id;
    END IF;
  END IF;

  v_dedup_key := p_payload->>'dedupKey';

  IF v_dedup_key IS NOT NULL THEN
    INSERT INTO public.notifications (
      recipient_id, actor_id, actor_username, actor_avatar, type, title, message, payload, read
    )
    VALUES (
      p_recipient_id, v_actor_id, v_actor_username, v_actor_avatar, p_type, p_title, p_message, p_payload, FALSE
    )
    ON CONFLICT (recipient_id, ((payload->>'dedupKey'))) WHERE (payload->>'dedupKey') IS NOT NULL
    DO NOTHING
    RETURNING id INTO v_notif_id;
    v_inserted := v_notif_id IS NOT NULL;

    IF v_notif_id IS NULL THEN
      SELECT id INTO v_notif_id
      FROM public.notifications
      WHERE recipient_id = p_recipient_id AND payload->>'dedupKey' = v_dedup_key
      LIMIT 1;
    END IF;
  ELSE
    INSERT INTO public.notifications (
      recipient_id, actor_id, actor_username, actor_avatar, type, title, message, payload, read
    )
    VALUES (
      p_recipient_id, v_actor_id, v_actor_username, v_actor_avatar, p_type, p_title, p_message, p_payload, FALSE
    )
    RETURNING id INTO v_notif_id;
    v_inserted := TRUE;
  END IF;

  -- A new-challenge notice counts once a new row is written (a dedup match or a switched-off recipient
  -- writes none, as before). A member's nudge already counted with its day reservation above.
  IF v_inserted AND auth.uid() IS NOT NULL AND p_type = 'challenge_created' THEN
    INSERT INTO public.notification_send_log (actor_id, recipient_id, kind)
    VALUES (v_actor_id, p_recipient_id, p_type);
  END IF;

  RETURN v_notif_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.create_notification_atomic(uuid, uuid, text, text, character varying, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_notification_atomic(uuid, uuid, text, text, character varying, text, text, jsonb) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.notifications_send_push()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_url    text;
  v_secret text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.push_subscriptions ps WHERE ps.user_id = NEW.recipient_id) THEN
    RETURN NULL;
  END IF;

  BEGIN
    -- Flood backstop (Security B1): once a recipient got 10 pushes in the last 10 minutes, further
    -- notices stay in the app only. Counted from the server-only send log, so deleting or editing
    -- notices does not reset it. The midnight types never reach this trigger (its WHEN clause).
    -- The per-recipient lock makes notices from different senders at once count each other. It is
    -- taken inside this block, so a lock error (a deadlock between two multi-recipient inserts)
    -- drops only this push, never the notice.
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('push_cap:' || NEW.recipient_id::text));
    IF (SELECT count(*) FROM (
          SELECT 1 FROM public.notification_send_log l
          WHERE l.recipient_id = NEW.recipient_id
            AND l.kind = 'push'
            AND l.sent_at > now() - interval '10 minutes'
          LIMIT 10) recent) >= 10 THEN
      RETURN NULL;
    END IF;

    SELECT max(ds.decrypted_secret) FILTER (WHERE ds.name = 'ascend_push_url'),
           max(ds.decrypted_secret) FILTER (WHERE ds.name = 'ascend_push_secret')
      INTO v_url, v_secret
    FROM vault.decrypted_secrets ds
    WHERE ds.name IN ('ascend_push_url', 'ascend_push_secret');

    IF v_url IS NULL OR v_secret IS NULL THEN
      RETURN NULL;
    END IF;

    PERFORM net.http_post(
      url := v_url,
      body := jsonb_build_object('notification_id', NEW.id),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-ascend-push-secret', v_secret),
      timeout_milliseconds := 10000
    );
    -- Counted only once the request is queued: missing secrets or an enqueue error use no slot, and
    -- the queue entry and this row roll back together.
    INSERT INTO public.notification_send_log (actor_id, recipient_id, kind)
    VALUES (NULL, NEW.recipient_id, 'push');
  EXCEPTION WHEN OTHERS THEN
    -- A push is best effort: the in-app notification stands either way.
    RAISE WARNING 'notifications_send_push: %', SQLERRM;
  END;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.notifications_send_push() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notifications_send_push() TO service_role;

CREATE OR REPLACE FUNCTION public.ascend_purge_old_logs()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_cutoff timestamptz := now() - interval '30 days';
BEGIN
  DELETE FROM public.notifications WHERE created_at < v_cutoff;
  -- The caps read at most the last 24 hours; 2 days keeps a margin.
  DELETE FROM public.notification_send_log WHERE sent_at < now() - interval '2 days';
  DELETE FROM public.ascend_guest_cleanup_log WHERE run_at < v_cutoff;
  DELETE FROM public.sign_in_failures WHERE failed_at < v_cutoff;
  DELETE FROM cron.job_run_details WHERE end_time < v_cutoff;
END;
$function$;

REVOKE ALL ON FUNCTION public.ascend_purge_old_logs() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ascend_purge_old_logs() TO service_role;

COMMIT;
