-- Push endpoints only on the browser push services (2026-12-05, full audit SQL L1).
-- save_push_subscription stored any https:// URL, and send-push then POSTs a signed web push to every
-- endpoint of the recipient, so a member could make the Edge Function send requests to a host of
-- their choice whenever they get a notice.
-- Change: push_subscriptions_endpoint_check now also requires the host to be one of the web push
-- services: fcm.googleapis.com (Chrome, Edge on Android, Samsung, Opera, Brave),
-- *.push.services.mozilla.com (Firefox), web.push.apple.com (Safari, iOS home-screen app),
-- *.notify.windows.com (Edge on Windows / WNS). The host must be followed by '/', so a userinfo
-- trick (https://fcm.googleapis.com@evil/...) or another port does not pass. Length cap kept.
-- A refused endpoint makes save_push_subscription fail with 23514; the app's saveSubscription
-- (src/lib/app/push.ts) throws on any RPC error, so turning push on just fails there. Every real
-- browser endpoint is on one of these hosts.
-- Live check 2026-12-05: 6 of 6 rows are fcm.googleapis.com, so the ADD validates. If a row with
-- another host appears before this runs, the ADD fails and nothing changes (safe failure).
-- Order: any time; safe before or after the app update.
-- Rollback: put back CHECK ((endpoint ~ '^https://') AND (length(endpoint) <= 1000)).

BEGIN;

ALTER TABLE public.push_subscriptions DROP CONSTRAINT push_subscriptions_endpoint_check;
ALTER TABLE public.push_subscriptions ADD CONSTRAINT push_subscriptions_endpoint_check CHECK (
  endpoint ~ '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|web\.push\.apple\.com|([a-z0-9-]+\.)+notify\.windows\.com)/'
  AND length(endpoint) <= 1000
);

COMMIT;
