-- profiles.created_at is set by the server only (2026-12-05, full audit SQL L3).
-- Members have UPDATE (and INSERT) on every profiles column, and nothing pinned created_at.
-- ascend_member_card counts "active X of Y days" from it, so a member could move their own join date
-- forward and shrink the Y other members see on their card.
-- Change: new BEFORE INSERT OR UPDATE trigger profiles_guard_created_at. For the app roles (anon,
-- authenticated) an UPDATE keeps OLD.created_at and an INSERT takes now() (the column default).
-- Silent, like profiles_guard_timezone: a write that sends created_at still succeeds, the value is just
-- ignored. Server code (SECURITY DEFINER functions, cron, service_role, the dashboard) is not touched.
-- The app never sends created_at (src/lib/auth: insertInitialProfile, writeOwnProfile, the plan
-- creator fallback insert and the column updates all leave it out), so nothing in the app changes.
-- Live check 2026-12-05: 14 profiles, none with a future or null created_at; no row is rewritten.
-- Trigger function: SECURITY INVOKER, search_path ''; EXECUTE only for service_role (a trigger fires
-- without the caller holding EXECUTE, same as profiles_guard_timezone).
-- Order: any time; safe before or after the app update.
-- Rollback: DROP TRIGGER profiles_guard_created_at ON public.profiles;
--           DROP FUNCTION public.profiles_guard_created_at();

BEGIN;

CREATE OR REPLACE FUNCTION public.profiles_guard_created_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := now();
  ELSE
    NEW.created_at := OLD.created_at;
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.profiles_guard_created_at() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.profiles_guard_created_at() TO service_role;

DROP TRIGGER IF EXISTS profiles_guard_created_at ON public.profiles;
CREATE TRIGGER profiles_guard_created_at
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.profiles_guard_created_at();

COMMIT;
