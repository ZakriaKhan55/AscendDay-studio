// Hook test (real useAppState + in-process fake Supabase, see harness/): the reconnect/visibility
// sync reads the settings doc (user_data); a sign-out lands while that read is in flight. Audit
// knowledge/full-audit-2026-12-05/lib-core.md M1: the doc carries the account's currentUser, so
// merging it after the sign-out put the signed-out account back on screen.
//   R1 boot signed in, hold GET user_data, go online (forces the sync), sign out, release: the tab
//      stays signed out and no device cache of the account is written again.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { bootHook, story, until, quiet, assert, pass, fake, server, UID, setOnline } from './harness/bootHook';

await story('reconnectSignOut.hook (sign-out while the reconnect sync reads user_data)', async () => {
  const ts = ['2026', '11', '01'].join('-') + 'T00:00:00.000Z';
  server.blob.set(UID, { state: { username: 'hooktester', currentUser: { id: UID, uid: '123456', email: 'hook@test.local', username: 'hooktester', avatar: 'x', createdAt: ts } }, updated_at: ts });
  const h = await bootHook({ as: 'signedIn' });
  await until(() => h.loaded(), 'account loaded');
  await quiet(1500);
  const held = fake.hold((r: any) => r.method === 'GET' && r.table === 'user_data');
  setOnline(true); // forces handleReconnectAndSync
  await until(() => held.hits > 0, 'reconnect sync reading user_data');
  await h.supabase.auth.signOut({ scope: 'local' });
  await until(() => h.s().state.currentUser === null && !h.s().isAuthChecking, 'signed out');
  // SIGNED_OUT keeps this cache by design; removed here so a re-write by the late merge shows.
  h.storage.removeItem(`ascend_user_cache_${UID}`);
  held.release();
  await quiet(2500);
  const cu = h.s().state.currentUser;
  assert(cu === null, 'R1: the signed-out tab must stay signed out after the in-flight reconnect read lands');
  assert(!h.storage.getItem(`ascend_user_cache_${UID}`), 'R1: no device cache of the account re-created');
  pass('R1 a reconnect read that lands after a sign-out does not bring the account back');
});
