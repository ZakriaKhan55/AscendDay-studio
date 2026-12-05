// Hook test (real useAppState + in-process fake Supabase, see harness/): an inbox refresh reads the
// account's notifications; a sign-out lands while that read is in flight. Audit
// knowledge/full-audit-2026-12-05/lib-core.md L1: the late answer was merged into the signed-out
// state (another account's notices on screen and in the guest copy).
//   N1 boot signed in, hold GET notifications, Retry the inbox, sign out, release: the signed-out
//      state shows no notices.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { bootHook, story, until, quiet, eq, pass, fake, server, UID } from './harness/bootHook';

await story('inboxSignOut.hook (sign-out while the inbox refresh reads)', async () => {
  const ts = ['2026', '11', '01'].join('-') + 'T00:00:00.000Z';
  server.blob.set(UID, { state: { username: 'hooktester' }, updated_at: ts });
  const h = await bootHook({ as: 'signedIn' });
  await until(() => h.loaded(), 'account loaded');
  await quiet(1500);
  // eslint-disable-next-line no-restricted-syntax -- a notice from a minute ago, inside the 30-day window
  const created = new Date(Date.now() - 60_000).toISOString();
  (server.g('notifications') as any[]).push({
    id: 'c1000000-0000-4000-8000-000000000001', recipient_id: UID, actor_id: null, type: 'partner_nudge',
    title: 'T', message: 'M', payload: {}, read: false, created_at: created,
  });
  const held = fake.hold((r: any) => r.method === 'GET' && r.table === 'notifications');
  void h.s().refreshNotifications();
  await until(() => held.hits > 0, 'inbox refresh reading notifications');
  await h.supabase.auth.signOut({ scope: 'local' });
  await until(() => h.s().state.currentUser === null && !h.s().isAuthChecking, 'signed out');
  held.release();
  await quiet(2000);
  eq(h.s().state.currentUser, null, 'N1: still signed out');
  eq(h.s().state.notifications ?? [], [], 'N1: no notices of the signed-out account on screen');
  pass('N1 an inbox read that lands after a sign-out is dropped');
});
