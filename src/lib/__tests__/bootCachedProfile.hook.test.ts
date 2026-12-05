// Hook test (real useAppState + in-process fake Supabase, see harness/): the account's first load
// cannot read the profile on a device that holds a copy of the account. Audit
// knowledge/full-audit-2026-12-05/lib-core.md M2: the copy's profile was replaced by a thin one built
// from the session (no notification switches, no last name change, metadata or email name).
//   CP1 boot signed in with a device copy whose profile has its own name, switches off and a last
//       name change; the profile read fails (the load goes on from the copy): the profile shown is
//       the copy's, with the session's email and guest flag.
//   CP2 same copy; the next sign-in's load hangs past the 15 s timeout (the app opens from the copy
//       in the store's fallback): the same profile.
import { bootHook, story, until, eq, pass, fake, UID } from './harness/bootHook';

await story('bootCachedProfile.hook (first load failed, the device copy keeps its profile)', async () => {
  const ts = ['2026', '11', '20'].join('-') + 'T10:00:00.000Z';
  const cachedUser = {
    id: UID,
    uid: '654321',
    email: 'old@test.local',
    username: 'copyname',
    avatar: 'x',
    createdAt: ts,
    isProfilePublic: false,
    acceptPartnerInvites: false,
    notifDailyReminder: false,
    notifPartnerActivity: false,
    notifSundayPlanning: false,
    isAnonymous: true,
    lastUsernameChangeAt: ts,
  };
  const h = await bootHook({
    as: 'signedIn',
    storage: { [`ascend_user_cache_${UID}`]: { currentUser: cachedUser, username: 'copyname', habits: [] } },
    beforeRender: () => fake.fail('profiles', 500, ['GET']),
  });
  await until(() => h.s().state.currentUser?.id === UID && !h.s().isSessionLoading, 'CP1: opened from the device copy');
  const checkProfile = async (label: string) => {
    const user = h.s().state.currentUser;
    if (!user) throw new Error(`${label}: no current user`);
    const sessionEmail = (await h.supabase.auth.getSession()).data.session?.user?.email;
    eq(
      {
        uid: user.uid,
        username: user.username,
        isProfilePublic: user.isProfilePublic,
        acceptPartnerInvites: user.acceptPartnerInvites,
        notifDailyReminder: user.notifDailyReminder,
        notifPartnerActivity: user.notifPartnerActivity,
        notifSundayPlanning: user.notifSundayPlanning,
        lastUsernameChangeAt: user.lastUsernameChangeAt,
      },
      {
        uid: '654321',
        username: 'copyname',
        isProfilePublic: false,
        acceptPartnerInvites: false,
        notifDailyReminder: false,
        notifPartnerActivity: false,
        notifSundayPlanning: false,
        lastUsernameChangeAt: ts,
      },
      `${label}: the copy keeps its own profile`
    );
    eq(user.email, sessionEmail, `${label}: the email is the session one`);
    eq(user.isAnonymous, false, `${label}: guest or not comes from the session`);
  };
  await checkProfile('CP1');
  pass('CP1 a load that cannot read the profile keeps the copy\'s profile, not a thin one from the session');

  // CP2
  await h.supabase.auth.signOut();
  await until(() => h.s().state.currentUser === null, 'signed out');
  h.storage.setItem(`ascend_user_cache_${UID}`, JSON.stringify({ currentUser: cachedUser, username: 'copyname', habits: [] }));
  fake.unfail('profiles');
  const slow = fake.hold((r) => r.method === 'GET' && r.table === 'user_data');
  await h.signIn();
  await until(() => h.s().state.currentUser?.id === UID && !h.s().isSessionLoading, 'CP2: opened from the device copy', 20_000);
  await checkProfile('CP2');
  slow.release();
  pass('CP2 a timed-out first load opens with the copy\'s profile');
});
