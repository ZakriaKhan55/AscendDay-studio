// Hook test (real useAppState + in-process fake Supabase, see harness/): an auth event that waits on a
// running load of the same account must not load that account again once the tab signed out during
// the wait. Mode A: knowledge/mode-a-auth-wait-race-2026-12-04.md (CodeRabbit, major).
//   W1 boot load reading; a second SIGNED_IN of the same account waits on it; SIGNED_OUT arrives.
//      After the first load ends (thrown away by the generation check): still signed out, the
//      account never re-appeared on screen, no second full read of user_data, no device cache of
//      the account re-created. A SIGNED_OUT keeps the account's device cache (unsaved changes wait
//      there for its next sign-in), so the test removes it itself to see whether a load writes it again.
//   W2 same account, no sign-out: the first load fails; a SIGNED_IN and a USER_UPDATED both wait on
//      it. SIGNED_IN starts the next load (moving the generation); USER_UPDATED must still wait for
//      that one and then load again (a check on the generation alone would drop it).
/* eslint-disable @typescript-eslint/no-explicit-any */
import { bootHook, story, until, quiet, eq, assert, pass, fake, server, UID } from './harness/bootHook';

await story('authWaitSignOut.hook (a waiting auth event after sign-out or a later load)', async () => {
  server.blob.set(UID, { state: { username: 'hooktester' }, updated_at: 'Sun 2026-11-01 5:00 AM PKT (UTC+05:00)' });
  let held: ReturnType<typeof fake.hold> | null = null;
  const h = await bootHook({
    as: 'signedIn',
    beforeRender: () => {
      held = fake.hold((r) => r.method === 'GET' && r.table === 'habits');
      fake.resetCounts();
    },
  });

  // W1
  await until(() => (held?.hits ?? 0) > 0, 'boot load (INITIAL_SESSION) is reading');
  await h.signIn(); // SIGNED_IN of the same account: waits on the running load
  await quiet(300);
  await h.supabase.auth.signOut(); // SIGNED_OUT during the wait
  await until(() => h.s().state.currentUser === null && !h.s().isAuthChecking, 'signed out during the load');
  const shownBefore = h.shownUsers.length;
  const settingsReadsBefore = fake.requests({ method: 'GET', table: 'user_data' }).length;
  // SIGNED_OUT keeps this cache by design; removed here so a re-write by a late load shows.
  h.storage.removeItem(`ascend_user_cache_${UID}`);
  held!.release();
  await quiet(3000);
  const settingsReadsAfter = fake.requests({ method: 'GET', table: 'user_data' }).length;
  eq(h.shownUsers.slice(shownBefore), [], 'W1: the account never re-appeared after the sign-out');
  eq(h.s().state.currentUser, null, 'W1: still signed out');
  assert(settingsReadsAfter === settingsReadsBefore, `W1: no new account load after the sign-out (user_data GETs ${settingsReadsBefore} -> ${settingsReadsAfter})`);
  assert(!h.storage.getItem(`ascend_user_cache_${UID}`), 'W1: no device cache of the account re-created');
  pass('W1 a same-account waiter does not revive a signed-out account');

  // W2
  fake.fail('user_data', 500, ['GET']);
  const heldSettings = fake.hold((r) => r.method === 'GET' && r.table === 'user_data');
  fake.resetCounts();
  await h.signIn(); // SIGNED_IN: first load of the account (fails when released)
  await until(() => heldSettings.hits > 0, 'first load is reading user_data');
  await h.signIn(); // SIGNED_IN of the same account: waits
  await quiet(300);
  await h.supabase.auth.updateUser({ data: { marker: 'w2' } }); // USER_UPDATED: waits too
  await quiet(300);
  eq(fake.requests({ method: 'GET', table: 'user_data' }).length, 1, 'W2: both events wait (one load reading)');
  heldSettings.release();
  await quiet(3000);
  const loads = fake.requests({ method: 'GET', table: 'user_data' }).length;
  console.log('  info W2 user_data GETs after release:', loads);
  // Load 1 (failed), then SIGNED_IN's load, then USER_UPDATED's load after it.
  eq(loads, 3, 'W2: USER_UPDATED still loads after the SIGNED_IN load it waited on');
  eq(fake.maxInFlight('user_data'), 1, 'W2: the loads ran one after another, never beside each other');
  pass('W2 a same-account load does not drop a waiting USER_UPDATED');
});
