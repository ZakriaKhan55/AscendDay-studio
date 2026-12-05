import { LeagueCompetitor, LeagueTieKeys, LeagueType, SeasonHistoryEntry, NotificationPreferenceKey, UserStats } from '@/types';
import { newPasswordProblem } from './passwordRules';
import { leagueNow, getSeasonNumber, getWeekPeriodId, getMonthPeriodId } from '../time/leagueTime';
import { clearSyncStorage } from '../sync/outbox';
import {
  supabase,
  isSupabaseConfigured,
  clearUserDataWatermark,
  fetchMyPrivateProfile,
  verifyAccountPassword,
  authRedirectError,
} from './supabase';
import { trustedNow, trustedNowMs } from '../time/clock';
import { ilikeExact, isUsernameTakenError, looksLikeUsername, sameUsername, USERNAME_TAKEN, usernameFormatProblem } from './usernameRules';
import { NETWORK_MESSAGE } from '../app/userMessage';
import { clearDrafts } from '../ui/unsavedChanges';
import { dropStoredSession, pauseStoredSessionsForSignOut, readStoredSession } from '../focus/focusSession';
import { flushOps, supabaseFocusTransport } from '../focus/focusServerSession';
import { FunctionRegion, FunctionsHttpError, isAuthRetryableFetchError } from '@supabase/supabase-js';
import { CaptchaRejectedError, isCaptchaRejection } from './captcha';
import { TERMS_VERSION } from '../content/legal';
import { googleDeleteReauthResult, parseGoogleDeleteMark, type GoogleDeleteMark, type GoogleDeleteReauthResult } from './googleDeleteReauth';

/** A member row from ascend_league_boards (the league member list), as auth.ts reads it. */
export interface LeagueMemberRow {
  id: string;
  uid?: string | null;
  username: string;
  avatar?: string | null;
  total_points?: number | null;
  is_profile_public?: boolean | null;
  active?: boolean | null;
  season_points?: number;
  season_history?: SeasonHistoryEntry[] | null;
  first_active?: Partial<Record<LeagueType, number>> | null;
  accept_partner_invites?: boolean | null;
  acceptPartnerInvites?: boolean | null;
}

/** Published member stats (profiles.stats); older rows may lack fields or carry extra ones. */
type PublishedStats = Partial<UserStats> & Record<string, unknown>;

let cachedProfiles: LeagueMemberRow[] = [];

export function setCachedProfiles(profiles: LeagueMemberRow[]) {
  cachedProfiles = profiles;
}

/**
 * A live poll's season points (member id -> points, 0 when absent) onto the cached member list;
 * the list itself (who is a member, their profile fields) only changes on a full fetch.
 */
export function setCachedSeasonPoints(seasonPoints: Record<string, number>) {
  cachedProfiles = cachedProfiles.map((p) => ({ ...p, season_points: seasonPoints[String(p?.id)] ?? 0 }));
}

/** Weekly/monthly league points per period id, then per member id (from ascend_league_boards). */
let cachedLeaguePoints: Record<string, Record<string, number>> = {};

/** null = none yet (signed out): standings read as 0. */
export function setCachedLeaguePoints(points: Record<string, Record<string, number>> | null) {
  cachedLeaguePoints = points ?? {};
}

/** Tie-break keys per period id (weekly, monthly, season 'S:<n>'), then per member id (ascend_league_boards). */
let cachedLeagueTies: Record<string, Record<string, LeagueTieKeys>> = {};

/** null = none (signed out, or a server that sends none): ties fall back to the board's own order. */
export function setCachedLeagueTies(ties: Record<string, Record<string, LeagueTieKeys>> | null) {
  cachedLeagueTies = ties ?? {};
}

/**
 * A member's tie keys on the board for `now`'s period, as competitor fields; none for a closed season
 * (its order comes from season history, which has no keys).
 */
export function getCachedTieKeys(
  memberId: string | undefined,
  type: LeagueType,
  now: Date
): Pick<LeagueCompetitor, 'activeDays' | 'penaltyPoints' | 'lastEarnedAt' | 'serverOrder'> {
  if (!memberId) return {};
  let periodId: string;
  if (type === 'ninetyDay') {
    const season = getSeasonNumber(now);
    if (season !== getSeasonNumber(leagueNow())) return {};
    periodId = `S:${season}`;
  } else {
    periodId = type === 'weekly' ? getWeekPeriodId(now) : getMonthPeriodId(now);
  }
  const keys = cachedLeagueTies[periodId]?.[memberId];
  return keys ? { ...keys } : {};
}

export function computeCompetitorLeaguePoints(
  profile: LeagueMemberRow,
  type: LeagueType,
  now: Date
): number {
  if (type === 'ninetyDay') {
    // The server derives both: season_points for the season running now, season_history for
    // closed ones. The member's own season_id is not trusted (it lags until they open the app).
    const season = getSeasonNumber(now);
    if (season === getSeasonNumber(leagueNow())) {
      return typeof profile.season_points === 'number' ? profile.season_points : 0;
    }
    const seasonHistory: SeasonHistoryEntry[] = profile.season_history || [];
    const closed = seasonHistory.find((e) => e && e.seasonNumber === season);
    return closed && typeof closed.points === 'number' ? closed.points : 0;
  }

  // Weekly / monthly: summed by the server from the full ledger (profiles carry no point entries).
  const periodId = type === 'weekly' ? getWeekPeriodId(now) : getMonthPeriodId(now);
  return cachedLeaguePoints[periodId]?.[profile.id] ?? 0;
}

export function getProfileSeasonPointsByUsername(
  username: string,
  type: LeagueType,
  now: Date
): number {
  if (!username) return 0;
  const lower = username.toLowerCase();

  // Check cached profiles
  const profile = cachedProfiles.find((p) => p.username?.toLowerCase() === lower);
  if (profile) {
    return computeCompetitorLeaguePoints(profile, type, now);
  }

  return 0;
}

/**
 * Check if a username is available (case-insensitive check against Supabase profiles).
 */
export async function isUsernameAvailable(
  username: string,
  currentUserId?: string
): Promise<{ available: boolean; reason?: string; unknown?: boolean }> {
  const trimmed = username.trim();
  const formatProblem = usernameFormatProblem(trimmed);
  if (formatProblem) {
    return { available: false, reason: formatProblem };
  }

  if (isSupabaseConfigured) {
    try {
      // The server's answer (works signed out; own profile never counts as taken). The RPC is
      // 20261110150100; until it is applied (PGRST202), the old direct read, which anon loses in
      // 20261110150200.
      const { data: free, error: rpcError } = await supabase.rpc('ascend_username_available', { p_username: trimmed });
      if (!rpcError && typeof free === 'boolean') {
        return free ? { available: true } : { available: false, reason: USERNAME_TAKEN };
      }
      if (rpcError && rpcError.code !== 'PGRST202') {
        console.warn('Username check RPC error:', rpcError.message);
        return { available: true, unknown: true };
      }

      const { data, error } = await supabase
        .from('profiles')
        .select('id, username')
        // No wildcards = case-insensitive equality.
        .ilike('username', ilikeExact(trimmed));

      if (error) {
        // Not known: the server still refuses a taken name when it is saved.
        console.warn('Username check query error:', error.message);
        return { available: true, unknown: true };
      } else if (data && data.length > 0) {
        const taken = data.some((p) => p.id !== currentUserId && sameUsername(p.username, trimmed));
        if (taken) {
          return { available: false, reason: USERNAME_TAKEN };
        }
      }
    } catch (e) {
      console.warn('Username check failed:', e);
      return { available: true, unknown: true };
    }
  }

  return { available: true };
}

/** Never confirms that an email already has an account; other Supabase messages pass through. */
function signUpErrorMessage(message?: string): string {
  if (!message) return "Couldn't create your account. Try again.";
  if (/already (been )?registered|already exists|email_exists|user_already_exists/i.test(message)) {
    return "Couldn't create an account with this email. If you already have one, log in instead.";
  }
  return message;
}

/** Where an email-confirmation link lands: the app, which signs the person in from the link. */
function confirmRedirectUrl(): string {
  return `${window.location.origin}/dashboard`;
}

/** Sign-in refused because the account's email is not confirmed yet. */
export const EMAIL_NOT_CONFIRMED_MESSAGE = 'Confirm your email first: open the link we sent you, then sign in.';
export class EmailNotConfirmedError extends Error {
  constructor() {
    super(EMAIL_NOT_CONFIRMED_MESSAGE);
    this.name = 'EmailNotConfirmedError';
  }
}

/**
 * Sends the confirmation email again: 'signup' for a new account, 'email_change' for a guest who
 * added an email. Supabase answers the same whether or not the email has an account.
 */
export async function resendConfirmationEmail(
  email: string,
  kind: 'signup' | 'email_change',
  captchaToken?: string
): Promise<void> {
  const { error } = await supabase.auth.resend({
    type: kind,
    email: email.trim().toLowerCase(),
    options: { emailRedirectTo: confirmRedirectUrl(), captchaToken },
  });
  if (error) {
    if (isCaptchaRejection(error)) throw new CaptchaRejectedError();
    throw error;
  }
}

export type SignUpResult =
  | { type: 'session' }
  | { type: 'email_confirmation'; email: string };

/**
 * Register a new user account with Supabase Auth.
 *
 * IMPORTANT: This function ONLY calls supabase.auth.signUp() and returns.
 * It does NOT hydrate profile/user_data or set any app state.
 * All state setup is handled by onAuthStateChange in store.ts (single source of truth).
 *
 * Also stores signup metadata (username, avatar) in sessionStorage so the
 * onAuthStateChange listener can pick it up and use it when creating the profile.
 *
 * `captchaToken`: from getCaptchaToken (undefined while the bot check is off), here and in the
 * other Auth calls below.
 */
/** Removes a sessionStorage mark; storage that throws (blocked, private mode) must not turn a result into an error. */
function removeSessionItem(key: string): void {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Storage unavailable: nothing was stored there either.
  }
}

export async function signUpUser(
  email: string,
  password: string,
  username: string,
  avatar: string,
  captchaToken?: string
): Promise<SignUpResult> {
  const trimmedEmail = email.trim().toLowerCase();
  const trimmedUsername = username.trim();

  const check = await isUsernameAvailable(trimmedUsername);
  if (!check.available) {
    throw new Error(check.reason || 'Username is not available.');
  }

  // Store signup defaults in sessionStorage so the auth listener can access them
  try {
    sessionStorage.setItem(
      'ascend_signup_defaults',
      JSON.stringify({
        username: trimmedUsername,
        avatar,
      })
    );
  } catch {
    // sessionStorage may be unavailable in some environments — not critical
  }

  const { data: authData, error: authError } = await supabase.auth.signUp({
    email: trimmedEmail,
    password,
    options: {
      // terms_version: the Terms the person agreed to; the database stamps it on the profile.
      data: {
        username: trimmedUsername,
        avatar,
        terms_version: TERMS_VERSION,
      },
      captchaToken,
      emailRedirectTo: confirmRedirectUrl(),
    },
  });

  if (authError) {
    removeSessionItem('ascend_signup_defaults');
    if (isCaptchaRejection(authError)) throw new CaptchaRejectedError();
    throw new Error(signUpErrorMessage(authError.message));
  }

  if (!authData.user) {
    removeSessionItem('ascend_signup_defaults');
    throw new Error("Couldn't create your account. Try again.");
  }

  if (!authData.session) {
    // Email confirmation is enabled — no active session yet
    removeSessionItem('ascend_signup_defaults');
    return { type: 'email_confirmation', email: trimmedEmail };
  }

  // Session is active (email confirmation disabled).
  // onAuthStateChange will fire SIGNED_IN and hydrate state.
  return { type: 'session' };
}

/** Shown for a wrong password or an unknown account alike, so it never says which. */
const WRONG_EMAIL_LOGIN = 'Wrong email or password.';
const WRONG_USERNAME_LOGIN = 'Wrong username or password.';

/**
 * Log in an existing user account with Supabase Auth, by email or by username (one field: an
 * entry with "@" is an email; usernames can't contain one).
 *
 * IMPORTANT: This function ONLY signs in with Supabase Auth and returns.
 * It does NOT hydrate profile/user_data or set any app state.
 * All state setup is handled by onAuthStateChange in store.ts (single source of truth).
 */
export async function loginUser(identifier: string, password: string, captchaToken?: string): Promise<void> {
  const trimmed = identifier.trim();
  if (!trimmed.includes('@')) {
    await loginWithUsername(trimmed, password, captchaToken);
    return;
  }

  const { error: authError } = await supabase.auth.signInWithPassword({
    email: trimmed.toLowerCase(),
    password,
    options: { captchaToken },
  });

  if (authError) {
    if (isCaptchaRejection(authError)) throw new CaptchaRejectedError();
    const msg = authError.message || WRONG_EMAIL_LOGIN;
    if (authError.code === 'invalid_credentials' || msg.toLowerCase().includes('invalid login credentials')) {
      throw new Error(WRONG_EMAIL_LOGIN);
    }
    if (authError.code === 'email_not_confirmed') throw new EmailNotConfirmedError();
    throw authError;
  }
  // Success: onAuthStateChange fires SIGNED_IN, hydrates profile+state in store.ts
}

/**
 * Username sign-in: the sign-in-username Edge Function finds the account's email on the server
 * (it is never sent to the app), signs in, and returns the session, which setSession stores. That
 * fires SIGNED_IN like an email sign-in does. It runs in the database's region (Sydney): the function
 * reaches the database and Auth several times, so running next to them saves seconds.
 */
async function loginWithUsername(username: string, password: string, captchaToken?: string): Promise<void> {
  if (!looksLikeUsername(username)) throw new Error(WRONG_USERNAME_LOGIN);

  const { data, error } = await supabase.functions.invoke<{ access_token?: string; refresh_token?: string }>(
    'sign-in-username',
    {
      body: captchaToken ? { username, password, captchaToken } : { username, password },
      region: FunctionRegion.ApSoutheast2,
    }
  );

  if (error) {
    const response = error instanceof FunctionsHttpError ? (error.context as Response | undefined) : undefined;
    const status = response?.status;
    if (status === 401) throw new Error(WRONG_USERNAME_LOGIN);
    if (status === 400) {
      const body = (await response?.json().catch(() => null)) as { error?: string } | null;
      if (body?.error === 'captcha_failed') throw new CaptchaRejectedError();
    }
    if (status === 403) throw new EmailNotConfirmedError();
    if (status === 429) throw new Error('Too many sign-in attempts. Wait a few minutes, or sign in with your email.');
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error(NETWORK_MESSAGE);
    console.error('Username sign-in failed:', error);
    throw new Error('Couldn’t sign in with your username right now. Try your email instead.');
  }
  if (!data?.access_token || !data.refresh_token) {
    throw new Error('Couldn’t sign in with your username right now. Try your email instead.');
  }

  const { error: sessionError } = await supabase.auth.setSession({
    access_token: data.access_token,
    refresh_token: data.refresh_token,
  });
  if (sessionError) throw new Error('Couldn’t finish signing in. Try again.');
  // Success: setSession fires SIGNED_IN, hydrates profile+state in store.ts
}

/**
 * Sign in as an anonymous guest user with Supabase Auth.
 *
 * IMPORTANT: This function ONLY calls supabase.auth.signInWithAnonymous() and returns.
 * State hydration is handled by onAuthStateChange in store.ts (single source of truth).
 */
export async function signInAsGuest(captchaToken?: string): Promise<void> {
  // Continuing as a guest agrees to the Terms (the line under the button); stamped like a sign-up.
  const { error } = await supabase.auth.signInAnonymously({ options: { data: { terms_version: TERMS_VERSION }, captchaToken } });
  if (error) {
    if (isCaptchaRejection(error)) throw new CaptchaRejectedError();
    // AuthError keeps status/code so the caller can tell a rate limit apart.
    throw error;
  }
}

/**
 * Set when "Continue with Google" is pressed, next to its line agreeing to the Terms; it holds the
 * Terms version agreed to. sessionStorage survives the trip to Google and back in this tab.
 */
const GOOGLE_TERMS_KEY = 'ascend_google_terms';

/**
 * "Continue with Google": leaves for Google's sign-in and comes back to the sign-in page the user
 * was on (`returnPath` keeps its `?next=`). The session in the returned address fires SIGNED_IN, and
 * onAuthStateChange in store.ts loads the account as for any sign-in. A Google email that already
 * has an Ascend account signs in to that account (Supabase links them by email).
 */
export async function signInWithGoogle(returnPath: string): Promise<void> {
  try {
    sessionStorage.setItem(GOOGLE_TERMS_KEY, TERMS_VERSION);
  } catch {
    // sessionStorage unavailable: the sign-in still works; the profile's terms_version stays empty.
  }
  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: `${window.location.origin}${returnPath}` },
  });
  if (error) {
    removeSessionItem(GOOGLE_TERMS_KEY);
    console.error('Google sign-in failed to start:', error);
    throw new Error('Couldn’t open Google sign-in. Try again.');
  }
}

/**
 * The page came back from Google with an error (the person cancelled, or Google refused): the
 * message to show on the sign-in page, once. Null for any other visit.
 */
export function takeGoogleSignInError(): string | null {
  let pending: string | null = null;
  try {
    pending = sessionStorage.getItem(GOOGLE_TERMS_KEY);
  } catch {
    return null;
  }
  if (!pending || !authRedirectError()) return null;
  sessionStorage.removeItem(GOOGLE_TERMS_KEY);
  return 'Google sign-in didn’t finish. Try again, or sign in with your email.';
}

/**
 * A new account made with "Continue with Google" carries no terms_version in its metadata (Google
 * fills it). Before its profile row is created, writes the version agreed next to the button, so
 * the database stamps it like an email sign-up (profiles_terms_from_auth). Clears the mark for
 * every account; a failure only leaves terms_version empty and never stops the sign-in.
 */
export async function recordGoogleTermsConsent(authUser: { user_metadata?: Record<string, unknown> } | null | undefined, newProfile: boolean): Promise<void> {
  let version: string | null = null;
  try {
    version = sessionStorage.getItem(GOOGLE_TERMS_KEY);
    sessionStorage.removeItem(GOOGLE_TERMS_KEY);
  } catch {
    return;
  }
  if (!version || !newProfile || authUser?.user_metadata?.terms_version) return;
  const { error } = await supabase.auth.updateUser({ data: { terms_version: version } });
  if (error) console.warn('Could not record the Terms version for a Google sign-up:', error.message);
}

/**
 * A new "Continue with Google" account gets its name from the email and the default avatar, so
 * the app offers once to choose both (ProfileSetupDialog). The mark lives on this device until the
 * person saves or skips.
 */
const profileSetupKey = (userId: string) => `ascend_profile_setup_${userId}`;

export function markProfileSetupDue(userId: string): void {
  try {
    localStorage.setItem(profileSetupKey(userId), '1');
  } catch {
    /* storage unavailable: the choice stays in Settings */
  }
}

export function isProfileSetupDue(userId: string): boolean {
  try {
    return localStorage.getItem(profileSetupKey(userId)) === '1';
  } catch {
    return false;
  }
}

export function clearProfileSetupDue(userId: string): void {
  try {
    localStorage.removeItem(profileSetupKey(userId));
  } catch {
    /* storage unavailable */
  }
}

/**
 * Upgrade an anonymous guest user account to a permanent email/password account.
 *
 * Uses supabase.auth.updateUser({ email, password }) to preserve the user's UUID and data.
 * With email confirmation on, Supabase keeps the email pending and the account a guest until the
 * link in the email is opened; only then is the email this account's. Returns 'pending' then.
 * An email that already has an account is refused, so a guest can never take over another account.
 */
export async function upgradeAnonymousUser(
  email: string,
  password: string,
  newUsername?: string,
  newAvatar?: string
): Promise<'saved' | 'pending'> {
  const trimmedEmail = email.trim().toLowerCase();
  const trimmedUsername = newUsername?.trim();

  // 1. Retrieve current user to obtain their ID
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    throw new Error("You're not signed in. Sign in and try again.");
  }

  // 2. Validate username availability if provided
  if (trimmedUsername) {
    const check = await isUsernameAvailable(trimmedUsername, user.id);
    if (!check.available) {
      throw new Error(check.reason || 'Username is not available.');
    }
  }

  // 3. Update profiles table FIRST so DB row is authoritative before auth events fire
  // profiles.email is copied from the auth user by the database, never written here.
  const updates: Record<string, string> = {};
  if (trimmedUsername) updates.username = trimmedUsername;
  if (newAvatar) updates.avatar = newAvatar;

  // What the profile holds now, put back if the email step below is refused: the guest then keeps
  // the name and avatar they had, not ones from a save that did not finish.
  let previous: Record<string, string | null> | null = null;
  if (Object.keys(updates).length > 0) {
    const { data: current, error: readError } = await supabase
      .from('profiles')
      .select('username, avatar')
      .eq('id', user.id)
      .maybeSingle();
    if (readError) throw new Error("Couldn't save your profile. Try again.");
    if (current) {
      previous = {};
      for (const key of Object.keys(updates)) {
        const value = (current as Record<string, unknown>)[key];
        if (typeof value === 'string' || value === null) previous[key] = value;
      }
    }
  }

  // Stop here if the profile refuses the name (the database keeps usernames unique in any case),
  // so the account is never created under a username the profile does not have.
  if (Object.keys(updates).length > 0) {
    const { error: profileError } = await supabase.from('profiles').update(updates).eq('id', user.id);
    if (profileError) {
      if (isUsernameTakenError(profileError)) throw new Error(USERNAME_TAKEN);
      throw new Error("Couldn't save your profile. Try again.");
    }
  }
  const restoreProfile = async () => {
    if (!previous || Object.keys(previous).length === 0) return;
    try {
      // Only while the row still holds what this save wrote, so a newer change is never undone.
      const { error: restoreError } = await supabase.from('profiles').update(previous).eq('id', user.id).match(updates);
      if (restoreError) console.warn('[UPGRADE] Could not put the guest profile back:', restoreError.message);
    } catch (e) {
      console.warn('[UPGRADE] Could not put the guest profile back:', e);
    }
  };
  // A network failure (a throw, or a retryable fetch error) does not prove the server refused: it
  // may have taken the email, and once confirmed the name only changes through a rename. Put the
  // old profile back only when the account shows no email; when that cannot be read, keep the new
  // name (a guest can still rename freely).
  const restoreUnlessEmailTaken = async () => {
    try {
      const { data: { user: now }, error: readError } = await supabase.auth.getUser();
      if (readError || !now || now.email || now.new_email) return;
    } catch {
      return;
    }
    await restoreProfile();
  };

  // 4. FINALLY, update auth user. USER_UPDATED re-loads the account in store.ts.
  const userMetadata: Record<string, string> = {};
  if (trimmedUsername) userMetadata.username = trimmedUsername;
  if (newAvatar) userMetadata.avatar = newAvatar;

  let result: Awaited<ReturnType<typeof supabase.auth.updateUser>>;
  try {
    result = await supabase.auth.updateUser(
      { email: trimmedEmail, password, data: userMetadata },
      { emailRedirectTo: confirmRedirectUrl() }
    );
  } catch (e) {
    await restoreUnlessEmailTaken();
    throw e;
  }
  const { data, error } = result;

  if (error) {
    await (isAuthRetryableFetchError(error) ? restoreUnlessEmailTaken() : restoreProfile());
    throw new Error(signUpErrorMessage(error.message));
  }

  // 5. Accepted: clear the stale device cache. Only now, so a refused email (already used, network)
  // leaves the guest with its cache. Synchronous, so it runs before the deferred USER_UPDATED load.
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem("ascend_user_cache_" + user.id);
      localStorage.removeItem('ascend_guest_state_v2');
    } catch {
      /* ignore */
    }
  }
  // new_email = the email waits for its link; without confirmation Supabase sets it at once.
  return data.user?.new_email ? 'pending' : 'saved';
}

// Set when the user signs out on purpose (logout, account deletion), so the sign-in gate can tell
// that apart from a session that expired on its own (which returns to its page after sign-in).
let signOutByUser = false;

/** True once after a sign-out the user asked for; reading it clears it. */
export function consumeSignOutByUser(): boolean {
  const value = signOutByUser;
  signOutByUser = false;
  return value;
}

/** Realtime channels scoped to the signed-in account (named in store.ts). */
const ACCOUNT_CHANNEL_TOPIC = /^realtime:(synced_tables|social_realtime)_/;

/** Sends the queued focus actions (the sign-out pause) of the signed-in account; never throws. */
async function pauseFocusOnServer(): Promise<void> {
  try {
    const { data } = await supabase.auth.getSession();
    const uid = data.session?.user?.id;
    if (!uid) return;
    await Promise.race([
      flushOps(supabaseFocusTransport, uid, readStoredSession(uid)?.revision),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
  } catch {
    /* kept in the queue for the next sign-in */
  }
}

/**
 * Logout current user session from Supabase.
 * `scope: 'local'` only clears this device's session: the app's normal logout (Zakria
 * 2026-11-04) and account deletion. `'global'` (every device) stays available for an explicit
 * "sign out everywhere".
 * A running focus session is paused and kept for this account (resumable within 30 minutes of
 * the next sign-in); `dropFocusFor` removes it instead (account deletion).
 */
export async function logoutUser({
  scope = 'global',
  dropFocusFor,
}: { scope?: 'global' | 'local'; dropFocusFor?: string } = {}): Promise<void> {
  signOutByUser = true;
  if (typeof window !== 'undefined') {
    if (dropFocusFor) dropStoredSession(dropFocusFor);
    pauseStoredSessionsForSignOut();
  }
  if (isSupabaseConfigured) {
    // The pause reaches the account's other devices before the session ends (at most 3 s; when
    // offline it is sent at the next sign-in on this device).
    if (typeof window !== 'undefined' && !dropFocusFor) await pauseFocusOnServer();
    // Close this account's live channels first. Left open, they rejoin without a user once the
    // session ends and the server refuses their user filters (a harmless but noisy Realtime error).
    // The app's cleanup removes them again afterwards, which is a no-op.
    await Promise.all(
      supabase
        .getChannels()
        .filter((channel) => ACCOUNT_CHANNEL_TOPIC.test(channel.topic))
        .map((channel) => supabase.removeChannel(channel))
    );
    const { error } = await supabase.auth.signOut({ scope });
    if (error) {
      // auth-js still ends the local session on most server errors (SIGNED_OUT fires, the flag is
      // read). Only when the session survived did no sign-out happen: clear the flag then, or the
      // next unrelated sign-out (an expired session) would read as one the user asked for.
      if ((await supabase.auth.getSession()).data.session) signOutByUser = false;
      console.error('Error signing out from Supabase:', error);
      throw new Error(error.message || "Couldn't log out. Try again.");
    }
  }
  if (typeof window !== 'undefined') {
    try {
      sessionStorage.removeItem('ascend_focus_tab_alive');
      clearDrafts();
    } catch (e) {
      /* ignore */
    }
  }
}

/**
 * Update username with strict 24-hour rolling cooldown enforcement.
 */
export async function updateUsernameWithCooldown(
  userId: string,
  newUsername: string
): Promise<string> {
  const trimmed = newUsername.trim();
  if (!trimmed) {
    throw new Error('Username cannot be empty.');
  }

  // 1. Check username availability (case-insensitive)
  const check = await isUsernameAvailable(trimmed, userId);
  if (!check.available) {
    throw new Error(check.reason || 'Username is not available.');
  }

  if (isSupabaseConfigured) {
    // 2. Fetch current user profile to check last_username_change_at timestamp
    const prof = (await fetchMyPrivateProfile()) as { last_username_change_at?: string } | null;

    if (!prof) {
      console.warn('Failed to check last username change timestamp.');
    }

    if (prof?.last_username_change_at) {
      const lastChanged = new Date(prof.last_username_change_at).getTime();
      const now = trustedNowMs();
      const msElapsed = now - lastChanged;
      const cooldownMs = 24 * 60 * 60 * 1000;

      if (msElapsed < cooldownMs) {
        const totalMinsLeft = Math.ceil((cooldownMs - msElapsed) / (1000 * 60));
        const hoursLeft = Math.floor(totalMinsLeft / 60);
        const minsLeft = totalMinsLeft % 60;
        throw new Error(
          `Username can only be changed once per 24 hours. Next change available in ${hoursLeft}h ${minsLeft}m.`
        );
      }
    }

    // 3. Rename on the server, which enforces the format, uniqueness and the 24-hour cooldown
    // (ascend_change_username) and stamps the change on its own clock.
    const { data: changedAt, error: updateErr } = await supabase.rpc('ascend_change_username', {
      p_username: trimmed,
    });

    if (updateErr) {
      if (isUsernameTakenError(updateErr)) throw new Error(USERNAME_TAKEN);
      throw new Error(updateErr.message || "Couldn't change your username. Try again.");
    }
    const nowIso = typeof changedAt === 'string' ? changedAt : trustedNow().toISOString();

    // Propagate metadata to Auth
    await supabase.auth.updateUser({
      data: { username: trimmed },
    });

    return nowIso;
  }

  return trustedNow().toISOString();
}

/**
 * Update user avatar instantly (no cooldown).
 */
export async function updateUserAvatar(userId: string, newAvatar: string): Promise<void> {
  if (!isSupabaseConfigured) return;

  const { error } = await supabase
    .from('profiles')
    .update({ avatar: newAvatar })
    .eq('id', userId);

  if (error) {
    throw new Error(error.message || "Couldn't change your avatar. Try again.");
  }

  await supabase.auth.updateUser({
    data: { avatar: newAvatar },
  });
}

/** The current password typed to confirm a change is not the account's. */
export class WrongCurrentPasswordError extends Error {
  constructor() {
    super("That password isn't right.");
    this.name = 'WrongCurrentPasswordError';
  }
}

/**
 * Change current user password in Supabase Auth. With `current`, the current password is checked
 * first (D-S3).
 */
export async function changeUserPassword(newPassword: string, current?: { email: string; password: string }): Promise<void> {
  const problem = newPasswordProblem(newPassword);
  if (problem) {
    throw new Error(`Password: ${problem.toLowerCase()}.`);
  }
  if (current) {
    if ((await verifyAccountPassword(current.email, current.password)) === 'wrong') {
      throw new WrongCurrentPasswordError();
    }
  }

  // Supabase Auth signs every other session of the account out with the password change itself
  // (UpdatePassword → LogoutAllExceptMe); this device stays signed in.
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) {
    throw new Error(error.message || "Couldn't change your password. Try again.");
  }
}

/**
 * Sends a password-reset email. The link opens `/reset-password` on this site (the address must be
 * on the Supabase redirect allow-list). Supabase answers the same whether or not the email has an
 * account, so the screen never says which. Throws Supabase's error as is (429 = too many emails).
 */
export async function requestPasswordReset(email: string, captchaToken?: string): Promise<void> {
  const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
    redirectTo: `${window.location.origin}/reset-password`,
    captchaToken,
  });
  if (error) {
    if (isCaptchaRejection(error)) throw new CaptchaRejectedError();
    throw error;
  }
}

/** Sets a new password for the session a reset link opened (no current password: the email proved it). */
export async function setRecoveredPassword(newPassword: string): Promise<void> {
  const problem = newPasswordProblem(newPassword);
  if (problem) throw new Error(`${problem}.`);
  // As in changeUserPassword: Supabase Auth signs the account's other sessions out with it.
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) throw error;
}

/**
 * Permanently delete the signed-in user's account. The `delete_own_account` RPC removes the
 * auth user; every user row (profile, user_data, partnerships, plans, notifications...)
 * cascades from it. Throws when the server refuses, so the caller can keep the user signed in.
 */
export async function deleteOwnAccount(userId: string): Promise<void> {
  if (isSupabaseConfigured) {
    const { error } = await supabase.rpc('delete_own_account');
    if (error) {
      throw new Error(error.message || "Couldn't delete your account. Try again.");
    }
  }

  clearLocalUserData(userId);
}

/**
 * Whether the signed-in account can sign in with a password. An account made with "Continue with
 * Google" has none, so Change password is hidden and Delete account confirms through Google.
 * Unknown (no session yet) counts as yes, the long-standing path.
 */
export async function accountHasPassword(): Promise<boolean> {
  const { data } = await supabase.auth.getSession();
  const providers = data.session?.user.app_metadata?.providers as string[] | undefined;
  return !providers || providers.includes('email');
}

// delete_own_account accepts a member only within 5 minutes of a fresh sign-in; a Google sign-in
// stamps it like a password check. The mark says this device went to Google to delete `userId`
// (googleDeleteReauth.ts decides what it means on the way back).
const DELETE_REAUTH_KEY = 'ascend_delete_reauth';

/** Sends a Google account to Google to confirm it is them, then back to Settings → Account. */
export async function startGoogleDeleteReauth(userId: string, returnPath: string): Promise<void> {
  const { data } = await supabase.auth.getSession();
  const mark: GoogleDeleteMark = { userId, at: trustedNowMs(), signedInAt: data.session?.user?.last_sign_in_at ?? null };
  try {
    sessionStorage.setItem(DELETE_REAUTH_KEY, JSON.stringify(mark));
  } catch {
    throw new Error("Couldn't start the Google check. Try again.");
  }
  try {
    await signInWithGoogle(returnPath);
  } catch (err) {
    sessionStorage.removeItem(DELETE_REAUTH_KEY);
    throw err;
  }
}

/**
 * Once, on the return from Google (or the next open of Settings › Account): whether the Google
 * check of this device finished for `userId`. Confirmed only after a new sign-in of that same
 * account with no error from Google, within the server's 5 minutes.
 */
export async function takeGoogleDeleteReauth(userId: string): Promise<GoogleDeleteReauthResult> {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(DELETE_REAUTH_KEY);
    sessionStorage.removeItem(DELETE_REAUTH_KEY);
  } catch {
    return null;
  }
  const mark = parseGoogleDeleteMark(raw);
  if (!mark) return null;
  const { data } = await supabase.auth.getSession();
  return googleDeleteReauthResult(mark, {
    userId,
    lastSignInAt: data.session?.user?.id === userId ? data.session.user.last_sign_in_at : null,
    redirectError: Boolean(authRedirectError()),
    nowMs: trustedNowMs(),
  });
}

/** Removes everything this device keeps for one account (cache, sync queue, ids). */
export function clearLocalUserData(userId: string): void {
  clearUserDataWatermark(userId);
  clearSyncStorage(userId);
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem(`ascend_user_cache_${userId}`);
      localStorage.removeItem(`ascend_dirty_${userId}`);
      localStorage.removeItem(`ascend_uid_${userId}`);
      localStorage.removeItem(`ascend_app_open_${userId}`);
    } catch {
      /* ignore */
    }
  }
}

/** Writes whether the profile is public. Throws when the write fails, so the caller can put the switch back. */
export async function updateProfilePrivacy(userId: string, isProfilePublic: boolean): Promise<void> {
  if (!isSupabaseConfigured) return;
  const { error } = await supabase.from('profiles').update({ is_profile_public: isProfilePublic }).eq('id', userId);
  if (error) throw error;
}

/** Writes whether new partner invites are accepted. Throws when the write fails, so the caller can put the switch back. */
export async function updateProfileAcceptPartnerInvites(userId: string, accept: boolean): Promise<void> {
  if (!isSupabaseConfigured) return;
  const { error } = await supabase.from('profiles').update({ accept_partner_invites: accept }).eq('id', userId);
  if (error) throw error;
}

/**
 * Writes notification preferences to the user's profile. Throws when the write fails,
 * so the caller can put the switch back.
 */
export async function updateProfileNotificationPreferences(
  userId: string,
  prefs: Partial<Record<NotificationPreferenceKey, boolean>>
): Promise<void> {
  if (!isSupabaseConfigured) return;
  const payload: Record<string, boolean> = {};
  if (prefs.notifDailyReminder !== undefined) payload.notif_daily_reminder = prefs.notifDailyReminder;
  if (prefs.notifPartnerActivity !== undefined) payload.notif_partner_activity = prefs.notifPartnerActivity;
  if (prefs.notifSundayPlanning !== undefined) payload.notif_sunday_planning = prefs.notifSundayPlanning;

  const { error } = await supabase.from('profiles').update(payload).eq('id', userId);
  if (error) throw error;
}

/**
 * A member's published stats as the profile dialog shows them (from ascend_member_profiles(p_username)).
 * The server sends stats = null when this viewer may not see them: then undefined, never zeros that
 * would read as real numbers (C4). Streak fields missing from older stats fall back to what an empty
 * history gives (0 days, no category, active).
 */
export function toCompetitorStats(raw: PublishedStats | null | undefined): LeagueCompetitor['stats'] {
  if (!raw) return undefined;
  const currentDays = raw.currentStreakDays ?? 0;
  const currentCategory = raw.currentStreakCategory ?? '';
  return {
    streakDays: currentDays,
    streakSource: currentDays > 0 ? currentCategory : undefined,
    currentStreakDays: currentDays,
    currentStreakCategory: currentCategory,
    currentStreakIsActive: raw.currentStreakIsActive !== undefined ? raw.currentStreakIsActive : true,
    habitsCompletedCount: raw.habitsCompletedCount || 0,
    journalEntriesCount: raw.journalEntriesCount || 0,
    exerciseMinutes: raw.exerciseMinutes || 0,
    booksRead: raw.booksRead || 0,
    skillsPracticedCount: raw.skillsPracticedCount || 0,
  };
}

/** A member's first activity in the board's current period (epoch ms), as ascend_league_boards sends it. */
function firstActiveAtOf(profile: LeagueMemberRow | undefined, type: LeagueType): number | undefined {
  const at = profile?.first_active?.[type];
  return typeof at === 'number' ? at : undefined;
}

/** The signed-in member's own first activity in the board's period, from the member list. */
export function getCachedFirstActiveAt(userId: string | undefined, type: LeagueType): number | undefined {
  if (!userId) return undefined;
  return firstActiveAtOf(cachedProfiles.find((p) => p.id === userId), type);
}

/**
 * Get all registered real users as LeagueCompetitors for a specific league period.
 */
export function getRegisteredCompetitors(
  type: LeagueType,
  currentUserId: string | undefined,
  now: Date,
  profilesOverride?: LeagueMemberRow[]
): LeagueCompetitor[] {
  const profiles = profilesOverride || cachedProfiles;
  const competitors: LeagueCompetitor[] = [];

  for (const p of profiles) {
    if (p.id === currentUserId) continue;

    const periodPoints = computeCompetitorLeaguePoints(p, type, now);

    competitors.push({
      id: p.id,
      uid: p.uid ?? undefined,
      name: p.username || 'Member',
      avatar: p.avatar || '🧑',
      points: periodPoints,
      totalPoints: p.total_points || 0,
      isRealUser: true,
      isProfilePublic: p.is_profile_public ?? true,
      isActive: p.active === true,
      firstActiveAt: firstActiveAtOf(p, type),
      ...getCachedTieKeys(p.id, type, now),
      // The member list carries no stats or past seasons: the profile dialog fetches them on tap.
    });
  }

  return competitors;
}

/**
 * Fetch profile by 6-digit numeric UID from Supabase profiles or SEED_ACCOUNTS.
 */
export async function fetchProfileByUidFromSupabase(
  targetUid: string
): Promise<{ id: string; username: string; avatar: string; uid: string; accept_partner_invites?: boolean; acceptPartnerInvites?: boolean } | null> {
  const trimmed = targetUid.trim();
  if (!trimmed) return null;

  if (isSupabaseConfigured) {
    try {
      // 1. Try RPC get_profile_by_uid (bypasses client RLS restrictions safely)
      const { data: rpcData, error: rpcErr } = await supabase
        .rpc('get_profile_by_uid', { target_uid: trimmed });

      if (!rpcErr && rpcData && rpcData.length > 0) {
        const item = rpcData[0];
        return {
          ...item,
          accept_partner_invites: item.accept_partner_invites ?? true,
          acceptPartnerInvites: item.accept_partner_invites ?? item.acceptPartnerInvites ?? true,
        };
      }

      // 2. Direct table SELECT fallback
      const { data, error } = await supabase
        .from('profiles')
        .select('id, username, avatar, uid, accept_partner_invites')
        .eq('uid', trimmed)
        .maybeSingle();

      if (error) {
        console.warn('Supabase UID lookup warning:', error.message);
      } else if (data) {
        return {
          ...data,
          accept_partner_invites: data.accept_partner_invites ?? true,
          acceptPartnerInvites: data.accept_partner_invites ?? true,
        };
      }
    } catch (e) {
      console.warn('Error executing UID lookup query:', e);
    }
  }

  // Fallback 1: Search in cached public profiles memory array
  const cachedMatch = cachedProfiles.find((p) => p.uid === trimmed);
  if (cachedMatch) {
    return {
      id: cachedMatch.id,
      username: cachedMatch.username,
      avatar: cachedMatch.avatar || '🧑',
      uid: cachedMatch.uid ?? trimmed,
      accept_partner_invites: cachedMatch.accept_partner_invites ?? cachedMatch.acceptPartnerInvites ?? true,
      acceptPartnerInvites: cachedMatch.accept_partner_invites ?? cachedMatch.acceptPartnerInvites ?? true,
    };
  }

  return null;
}
