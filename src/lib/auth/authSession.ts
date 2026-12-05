import { User } from '@supabase/supabase-js';
import { AppState, DEFAULT_STATE, UserProfile, Partnership } from '@/types';
import { generateNumericUID, todayKey, weekKey } from '../time/dates';
import { reconcileSharedChallengeLifecycle } from '../partners/pactLifecycle';
import { cachedSyncedCollections } from '../sync/syncedCollections';
import { cachedDeviceLocalState } from '../store/deviceLocalState';
import { applyRemoteChanges, pullSyncedRows, type PullResult } from '../sync/pull';
import { adoptSnapshotTabSyncedHashes, readDeviceCacheSnapshot } from '../sync/tabVersions';
import { readEditTimes } from '../sync/editTimes';
import { applyPresetHabitRemovalMigration } from '../store/loadedState';
import {
  fetchUserDataWithStatusFromSupabase,
  setUserDataWatermark,
  setUserHydrationComplete,
  fetchPartnerInvitesSupabase,
  fetchPartnershipsSupabase,
  fetchSharedChallengesSupabase,
  fetchNotificationsSupabase,
  saveUserDataToSupabase,
  supabase,
  mapRowToImprovementPlan,
  mapRowToUserPlanFollow,
  deleteFollowedPlanFromSupabase,
  cleanupPendingInvitesBetweenUsersSupabase,
  fetchMyPrivateProfile,
} from './supabase';
import { trustedNow } from '../time/clock';
import { usernameFrom } from './usernameRules';
import { markProfileSetupDue, recordGoogleTermsConsent } from './auth';
import { deviceTimeZone, markDeviceTimezoneSent } from '../time/deviceTimezone';

export type SignUpDefaults = {
  username: string;
  avatar: string;
};

/**
 * The private profile columns as this device last held them (its account cache), for a load whose
 * private read failed. Empty when there is no cache: the defaults stand, as before.
 */
function cachedPrivateProfile(userId: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  try {
    const raw = localStorage.getItem(`ascend_user_cache_${userId}`);
    const cachedUser = raw ? (JSON.parse(raw) as Partial<AppState> | null)?.currentUser : null;
    if (!cachedUser || cachedUser.id !== userId) return out;
    if (typeof cachedUser.notifDailyReminder === 'boolean') out.notif_daily_reminder = cachedUser.notifDailyReminder;
    if (typeof cachedUser.notifPartnerActivity === 'boolean') out.notif_partner_activity = cachedUser.notifPartnerActivity;
    if (typeof cachedUser.notifSundayPlanning === 'boolean') out.notif_sunday_planning = cachedUser.notifSundayPlanning;
    if (cachedUser.lastUsernameChangeAt) out.last_username_change_at = cachedUser.lastUsernameChangeAt;
  } catch {
    // Storage blocked or a broken cache: the defaults stand.
  }
  return out;
}

export async function fetchProfileForUser(userId: string): Promise<{ data: Record<string, unknown> | null; error: any | null }> {
  try {
    // Private columns (notification settings, last username change) come from ascend_my_profile.
    const [{ data, error }, privateCols] = await Promise.all([
      supabase
        .from('profiles')
        .select('id, uid, username, avatar, created_at, is_profile_public, accept_partner_invites')
        .eq('id', userId)
        .maybeSingle(),
      fetchMyPrivateProfile(),
    ]);

    if (error) {
      console.warn('Failed to fetch user profile:', error.message);
      return { data: null, error };
    }
    if (!data) return { data: null, error: null };
    // The row exists, so ascend_my_profile has one too: null means that read failed. Then the
    // notification switches keep this device's last known values instead of all showing on.
    const privatePart = privateCols ?? cachedPrivateProfile(userId);
    return { data: { ...privatePart, ...(data as Record<string, unknown>) }, error: null };
  } catch (e) {
    console.error('Error fetching profile from Supabase:', e);
    return { data: null, error: e };
  }
}

const PROFILE_INSERT_ATTEMPTS = 3;

/**
 * Creates the account's profile row. The username was checked before sign-up, but someone can take
 * it in between (unique index on lower(username)), and the random uid can collide: either one gets a
 * fresh value and another try, so the account never stays without a profile. Throws when it still fails.
 */
async function insertInitialProfile(userId: string, user: UserProfile): Promise<UserProfile> {
  let candidate = user;
  // The server starts the account on this timezone (an unknown name falls back to Asia/Karachi), so
  // a sign-up west of Karachi doesn't begin in a timezone wait.
  const timeZone = deviceTimeZone();
  for (let attempt = 1; attempt <= PROFILE_INSERT_ATTEMPTS; attempt++) {
    // profiles.email is copied from the auth user by the database.
    const { error } = await supabase.from('profiles').insert({
      id: userId,
      uid: candidate.uid,
      username: candidate.username,
      avatar: candidate.avatar,
      is_profile_public: candidate.isProfilePublic ?? true,
      device_timezone: timeZone,
    });
    if (!error) {
      markDeviceTimezoneSent(userId, timeZone);
      if (candidate.username !== user.username && typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('app-toast-error', {
            detail: {
              title: `@${user.username} was just taken`,
              message: `You're @${candidate.username} for now. You can change it in Settings.`,
            },
          })
        );
      }
      return candidate;
    }
    // Another tab or an earlier boot created it already: use the row as it is (its uid and name,
    // which can differ from this candidate's), so the app shows what other members see.
    if (error.code === '23505' && /profiles_pkey/.test(error.message)) return storedProfileOr(userId, candidate);
    if (error.code !== '23505' || attempt === PROFILE_INSERT_ATTEMPTS) {
      throw new Error(`Failed to create profile for ${userId}: ${error.message}`);
    }
    if (/uid/.test(error.message)) {
      const uid = generateNumericUID();
      try {
        localStorage.setItem(`ascend_uid_${userId}`, uid);
      } catch {
        /* ignore */
      }
      candidate = { ...candidate, uid };
    } else {
      const suffix = String(Math.floor(1000 + Math.random() * 9000));
      candidate = { ...candidate, username: `${user.username.slice(0, 16)}${suffix}` };
    }
  }
  return candidate;
}

/** The profile row as stored, over `candidate`; `candidate` as it is when the read fails. */
async function storedProfileOr(userId: string, candidate: UserProfile): Promise<UserProfile> {
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('uid, username, avatar, created_at, is_profile_public')
      .eq('id', userId)
      .maybeSingle();
    if (error || !data) return candidate;
    const row = data as Record<string, unknown>;
    const uid = typeof row.uid === 'string' && row.uid ? row.uid : candidate.uid;
    if (uid !== candidate.uid) {
      try {
        localStorage.setItem(`ascend_uid_${userId}`, uid);
      } catch {
        /* ignore */
      }
    }
    return {
      ...candidate,
      uid,
      username: (row.username as string | undefined) || candidate.username,
      avatar: (row.avatar as string | undefined) || candidate.avatar,
      createdAt: (row.created_at as string | undefined) || candidate.createdAt,
      isProfilePublic: (row.is_profile_public as boolean | undefined) ?? candidate.isProfilePublic,
    };
  } catch {
    return candidate;
  }
}

export function buildUserProfile(
  userId: string,
  email: string,
  profileData: Record<string, unknown> | null,
  authUser?: User | null,
  signupDefaults?: SignUpDefaults
): UserProfile {
  const isAnonymous = authUser?.is_anonymous ?? false;

  // Retrieve stable UID: 1. DB profile, 2. Cached localStorage key, 3. Generate once & cache
  let userUid = profileData?.uid as string | undefined;
  if (!userUid) {
    try {
      const cached = localStorage.getItem(`ascend_uid_${userId}`);
      if (cached) userUid = cached;
    } catch {
      /* ignore */
    }
  }
  if (!userUid) {
    userUid = generateNumericUID();
    try {
      localStorage.setItem(`ascend_uid_${userId}`, userUid);
    } catch {
      /* ignore */
    }
  }

  if (signupDefaults && !profileData) {
    return {
      id: userId,
      uid: userUid,
      email,
      username: signupDefaults.username,
      avatar: signupDefaults.avatar || '🧑',
      createdAt: trustedNow().toISOString(),
      isProfilePublic: true,
      isAnonymous,
    };
  }

  const metadata = authUser?.user_metadata ?? {};

  // A stored profile name is used as it is; a name about to be inserted must have the rule's shape
  // (the database refuses any other), so a metadata name or the email fallback is cleaned first.
  const metadataUsername = metadata.username as string | undefined;
  let username =
    (profileData?.username as string | undefined) ||
    (metadataUsername ? usernameFrom(metadataUsername.trim()) : undefined);

  if (!username) {
    if (isAnonymous || !email) {
      const suffix = userId.replace(/-/g, '').slice(-4).toUpperCase();
      username = `Guest_${suffix}`;
    } else {
      username = usernameFrom(email.split('@')[0]);
    }
  }

  return {
    id: userId,
    uid: userUid,
    email,
    username,
    avatar: (profileData?.avatar as string | undefined) || (metadata.avatar as string | undefined) || '🧑',
    createdAt:
      (profileData?.created_at as string | undefined) ||
      authUser?.created_at ||
      trustedNow().toISOString(),
    isProfilePublic: (profileData?.is_profile_public as boolean | undefined) ?? true,
    acceptPartnerInvites: (profileData?.accept_partner_invites as boolean | undefined) ?? true,
    notifDailyReminder: (profileData?.notif_daily_reminder as boolean | undefined) ?? true,
    notifPartnerActivity: (profileData?.notif_partner_activity as boolean | undefined) ?? true,
    notifSundayPlanning: (profileData?.notif_sunday_planning as boolean | undefined) ?? true,
    isAnonymous,
    lastUsernameChangeAt: (profileData?.last_username_change_at as string | undefined) || undefined,
  };
}

/**
 * The profile for a load that could not read the account's profile: this device's copy of it (its
 * name, notification switches, last name change) when the copy is this account's, else the one
 * built from the session. The session still gives the sign-in facts: email and guest or not.
 */
export function withCachedProfile(sessionUser: UserProfile, cachedUser: UserProfile | null | undefined): UserProfile {
  if (!cachedUser || cachedUser.id !== sessionUser.id) return sessionUser;
  return {
    ...sessionUser,
    ...cachedUser,
    email: sessionUser.email || cachedUser.email,
    isAnonymous: sessionUser.isAnonymous,
  };
}

/**
 * Load or create the user's profile + app state from Supabase.
 * Gracefully handles missing profiles/user_data rows.
 *
 * Called exclusively from onAuthStateChange in store.ts — never from auth.ts. The caller applies the
 * state it returns with commitLoadedRows(userId, tablePull, appliedState) and `commit()`, or drops all.
 */
export async function hydrateUserSession(
  userId: string,
  email: string,
  authUser?: User | null,
  signupDefaults?: SignUpDefaults
): Promise<{ user: UserProfile; state: AppState; tablesRead: boolean; tablePull: PullResult; commit: () => void }> {
  // The device cache and its row versions, read once, before the table pull uses the versions: the
  // cached state below and this tab's versions then come from the same cache write (a later read
  // could see another tab's newer cache). A tab already running keeps its own versions.
  const deviceCache = readDeviceCacheSnapshot(userId);
  adoptSnapshotTabSyncedHashes(userId, deviceCache.versions);

  // Fetch profile and saved user_data in parallel
  const [profileRes, userDataRes, tablePull] = await Promise.all([
    fetchProfileForUser(userId),
    fetchUserDataWithStatusFromSupabase(userId),
    // Table-backed modules are read before boot finishes, so points and streak
    // reconciliation never runs on a state that is missing them. Held: the baseline, cursors and
    // this tab's versions are written only when the caller applies this load (commitLoadedRows), so
    // a load thrown away changes none of them.
    pullSyncedRows(userId, true, true).catch((err): PullResult => {
      console.error('[HYDRATION] Table read failed, using device cache:', err);
      return { changes: [], everyTableRead: false };
    }),
  ]);
  const profileData = profileRes.data;

  // If user_data fetch encountered a network/query error, try recovering from local cache
  let savedState = userDataRes.state;
  if ((userDataRes.error || profileRes.error) && !savedState) {
    console.warn('Network error fetching user_data, attempting to restore from local cache:', userDataRes.error || profileRes.error);
    // The cache read with this tab's versions at the start (deviceCache).
    if (typeof window !== 'undefined' && deviceCache.cache) savedState = deviceCache.cache as AppState;
  }

  // If there is still no savedState AND either fetch had a network error on an existing account,
  // THROW hydration error so we do NOT initialize an empty state and mark as hydrated!
  const hadFetchError = Boolean(profileRes.error) || Boolean(userDataRes.error);
  if (!savedState && hadFetchError) {
    throw new Error(
      `Failed to fetch user data for established user ${userId}: ${
        userDataRes.error?.message || profileRes.error?.message || 'Network error'
      }`
    );
  }

  let user = buildUserProfile(userId, email, profileData, authUser, signupDefaults);
  if (profileRes.error) user = withCachedProfile(user, (deviceCache.cache as Partial<AppState> | null)?.currentUser);

  // If DB profile row does not exist yet, insert it ONCE with permanent uid
  const newProfile = !profileData && !profileRes.error;
  // Before the insert: the database copies terms_version from the auth user only then.
  await recordGoogleTermsConsent(authUser, newProfile);
  if (newProfile) {
    user = await insertInitialProfile(userId, user);
    if (authUser?.app_metadata?.provider === 'google') markProfileSetupDue(userId);
  } else if (profileData && !profileData.uid) {
    // DB profile exists but lacks uid (created prior to migration) — backfill it once
    // supabase-js returns a database error in { error } rather than throwing it.
    try {
      const { error } = await supabase.from('profiles').update({ uid: user.uid }).eq('id', userId);
      if (error) console.warn('Profile UID backfill skipped:', error);
    } catch (e) {
      console.warn('Profile UID backfill skipped:', e);
    }
  }

  let state: AppState;
  if (savedState) {
    state = {
      ...DEFAULT_STATE,
      // Collections that live in their own tables are not in the blob (DB normalization S4).
      ...cachedSyncedCollections(userId, deviceCache.cache),
      ...savedState,
      // Tombstones and pending ids stay on this device (batch H); the blob no longer has them.
      ...cachedDeviceLocalState(userId, deviceCache.cache),
      currentUser: user,
      username: user.username,
    };
    state = applyRemoteChanges(state, tablePull.changes, undefined, readEditTimes(userId));
    const now = trustedNow();
    state = applyPresetHabitRemovalMigration(state, weekKey(now), todayKey(now));
  } else {
    // A new account starts empty. A guest keeps their data by upgrading their anonymous
    // account (same id), so nothing local is carried over here. Rows already in the synced tables
    // (and this account's own device copy of them) still apply when the settings row is missing,
    // so a lost user_data row never hides saved activity.
    state = {
      ...DEFAULT_STATE,
      ...cachedSyncedCollections(userId, deviceCache.cache),
      ...cachedDeviceLocalState(userId, deviceCache.cache),
      currentUser: user,
      username: user.username,
    };
    state = applyRemoteChanges(state, tablePull.changes, undefined, readEditTimes(userId));
  }

  // Authoritative real-time fetch in parallel for partner invites, active partnerships, notifications, improvement plans, and followed plans
  try {
    const [
      fetchedInvites,
      activePartnerships,
      fetchedNotifs,
      dbPlansResult,
      dbFollowsResult,
    ] = await Promise.all([
      fetchPartnerInvitesSupabase(userId, user.username),
      fetchPartnershipsSupabase(userId),
      fetchNotificationsSupabase(userId),
      supabase.from('improvement_plans').select('*').eq('creator_id', userId),
      supabase.from('user_plan_follows').select('*').eq('user_id', userId),
    ]);

    const tombstoneSet = new Set(state.deletedEntityIds || []);

    // A fetch that failed gives null: that part keeps what the state already holds (the device
    // cache), instead of showing an empty inbox or no partners until the next good fetch.
    if (activePartnerships) {
      const dedupPartnershipsMap = new Map<string, Partnership>();
      for (const p of activePartnerships) {
        if (!p || tombstoneSet.has(p.id)) continue;
        const u1 = (p.user1Username || '').toLowerCase();
        const u2 = (p.user2Username || '').toLowerCase();
        const key = [u1, u2].sort().join(':::');
        if (!dedupPartnershipsMap.has(key)) {
          dedupPartnershipsMap.set(key, p);
        }
      }

      state.partnerships = Array.from(dedupPartnershipsMap.values());
      state.partnership = state.partnerships[0] || null;
    }

    const partnershipsNow = state.partnerships || [];
    if (!fetchedInvites) {
      // Keep the invites already held.
    } else if (partnershipsNow.length > 0) {
      const activePartnerUsernames = new Set(
        partnershipsNow.flatMap((p) => [p.user1Username.toLowerCase(), p.user2Username.toLowerCase()])
      );
      const activePartnerUserIds = new Set(
        partnershipsNow.flatMap((p) => [p.user1Id, p.user2Id])
      );

      state.partnerInvites = fetchedInvites.filter((inv) => {
        if (inv.status !== 'pending' || tombstoneSet.has(inv.id)) return false;
        const otherUserId = inv.fromUserId === userId ? inv.toUserId : inv.fromUserId;
        const otherUsername = (
          inv.fromUsername.toLowerCase() === user.username.toLowerCase() ? inv.toUsername : inv.fromUsername
        ).toLowerCase();

        const isAlreadyPartner =
          (otherUserId && activePartnerUserIds.has(otherUserId)) ||
          (otherUsername && activePartnerUsernames.has(otherUsername));

        return !isAlreadyPartner;
      });

      if (activePartnerships) {
        for (const p of partnershipsNow) {
          cleanupPendingInvitesBetweenUsersSupabase(p.user1Id, p.user1Username, p.user2Id, p.user2Username).catch(() => {});
        }
      }
    } else {
      state.partnerInvites = fetchedInvites.filter((inv) => !tombstoneSet.has(inv.id));
    }

    if (activePartnerships) {
      if (partnershipsNow.length > 0) {
        const pIds = partnershipsNow.map((p) => p.id);
        const fetchedChallenges = await fetchSharedChallengesSupabase(pIds);
        if (fetchedChallenges) {
          state.sharedChallenges = fetchedChallenges
            .filter((c) => !tombstoneSet.has(c.id) && !tombstoneSet.has(c.partnershipId))
            .map((c) => reconcileSharedChallengeLifecycle(c));
        }
      } else {
        state.sharedChallenges = [];
      }
    }

    if (fetchedNotifs) {
      state.notifications = fetchedNotifs.filter((n) => !tombstoneSet.has(n.id));
    }

    const { data: dbPlans, error: dbPlansErr } = dbPlansResult;
    // This device's copies (the blob no longer stores plans). A copy marked pending or failed holds
    // an edit the table has not confirmed, so it wins over the row and the store's retry saves it;
    // every other copy takes the row, so an Undo or an unchecked step made on another device sticks.
    const localPlans = state.improvementPlans || [];
    const localFollows = state.followedPlans || [];
    const isUnconfirmed = (item: { syncStatus?: string } | undefined) =>
      item?.syncStatus === 'pending' || item?.syncStatus === 'failed';

    if (dbPlans && !dbPlansErr) {
      const dbPlanIds = new Set(dbPlans.map((r) => r.id));
      const savedPlansMap = new Map(localPlans.map((p) => [p.id, p]));

      state.improvementPlans = dbPlans.map((row) => {
        const mapped = mapRowToImprovementPlan(row);
        const savedPlan = savedPlansMap.get(mapped.id);
        if (!isUnconfirmed(savedPlan)) return mapped;
        // Server-owned fields always come from the row.
        return {
          ...savedPlan!,
          copyCount: mapped.copyCount,
          creatorUsername: mapped.creatorUsername,
          creatorAvatar: mapped.creatorAvatar,
        };
      });

      // Plans created on this device that never reached the table.
      const unconfirmedPlans = localPlans.filter((p) => !dbPlanIds.has(p.id) && isUnconfirmed(p));
      if (unconfirmedPlans.length > 0) {
        state.improvementPlans = [...state.improvementPlans, ...unconfirmedPlans];
      }
    } else {
      state.improvementPlans = localPlans;
    }

    const { data: dbFollows, error: dbFollowsErr } = dbFollowsResult;

    if (dbFollows && !dbFollowsErr) {
      const dbFollowIds = new Set(dbFollows.map((r) => r.id));
      const savedFollowsMap = new Map(localFollows.map((f) => [f.id, f]));

      state.followedPlans = dbFollows
        .filter((row) => {
          // A copy deleted on this device whose table delete did not go through: finish it.
          if (!tombstoneSet.has(row.id)) return true;
          void deleteFollowedPlanFromSupabase(row.id);
          return false;
        })
        .map((row) => {
          const mapped = mapRowToUserPlanFollow(row);
          const savedFollow = savedFollowsMap.get(mapped.id);
          return isUnconfirmed(savedFollow) ? savedFollow! : { ...mapped, syncStatus: 'synced' as const };
        });

      const unconfirmedFollows = localFollows.filter(
        (f) => !dbFollowIds.has(f.id) && !tombstoneSet.has(f.id) && isUnconfirmed(f)
      );
      if (unconfirmedFollows.length > 0) {
        state.followedPlans = [...state.followedPlans, ...unconfirmedFollows];
      }
    } else {
      state.followedPlans = localFollows.filter((f) => !tombstoneSet.has(f.id));
    }
  } catch (e) {
    console.warn('Skipped loading partner social data or plans during hydration:', e);
  }

  // Only push an immediate save during hydration if this is explicitly a fresh signup with initial defaults
  if (signupDefaults) {
    try {
      await saveUserDataToSupabase(userId, state);
    } catch (saveErr) {
      console.error('[HYDRATION SIGNUP SAVE] Failed to save initial signup defaults to Supabase:', saveErr);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('app-toast-error', {
            detail: {
              title: "Some account details didn't save",
              message: "They'll save the next time you make a change.",
            },
          })
        );
      }
    }
  }

  // `tablesRead` also means the settings doc came from the server, not the device cache
  // (the rank-up memory lives there; a cached copy could be older and replay a celebration).
  const settingsFromServer = !userDataRes.error && !profileRes.error;
  const hadSettings = Boolean(savedState);
  // Run by the caller only when it applies this load (next to commitLoadedRows): a load thrown away
  // (signed out, switched, a newer load) must not move the watermark, mark the account loaded (the
  // guard's floor exemption trusts it) or delete this device's guest state.
  const commit = () => {
    if (hadSettings) setUserDataWatermark(userId, state);
    // Hydration fully complete (including relational-table enrichment): floor exemption eligibility.
    setUserHydrationComplete(userId, true);
    // An account is on screen now: the guest copy of this device is stale.
    if (typeof window !== 'undefined') {
      try {
        localStorage.removeItem('ascend_guest_state_v2');
      } catch {
        // Storage blocked (private mode): nothing to clear.
      }
    }
  };
  return { user, state, tablesRead: tablePull.everyTableRead && settingsFromServer, tablePull, commit };
}