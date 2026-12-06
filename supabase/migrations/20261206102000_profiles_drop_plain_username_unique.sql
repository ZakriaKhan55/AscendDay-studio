-- Drop the plain unique constraint on profiles.username (final audit 2026-12-06, I2). The unique index
-- profiles_username_lower_key (lower(username), 20261016235000) already refuses every exact duplicate, so
-- profiles_username_key only adds write cost. Checked live 2026-12-06: no foreign key or other object
-- depends on it (pg_depend: only its own index); no SQL function looks a profile up by `username =`
-- (lookups use ilike / lower()); ON CONFLICT (username) appears nowhere. The app's "username taken"
-- check (src/lib/auth/usernameRules.ts) already matches username_lower_key in the error text.
-- Rollback: ALTER TABLE public.profiles ADD CONSTRAINT profiles_username_key UNIQUE (username);

ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_username_key;
