// Hook test (real useAppState + in-process fake Supabase, see harness/): a log-out whose save hangs.
// Audit knowledge/full-audit-2026-12-05/lib-core.md L5: one 15 s timer was shared by the save, the
// table flush, the push removal and the sign-out, so a slow save left the sign-out no time: it was
// reported failed ("Logged out on this device") while it still ran.
//   LB1 the log-out save hangs past 15 s: the sign-out still runs to its end, no "couldn't reach the
//       server" toast, the tab ends signed out.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { bootHook, story, until, assert, pass, fake, server, UID } from './harness/bootHook';

await story('logoutBudget.hook (log-out with a save that hangs)', async () => {
  const ts = ['2026', '11', '01'].join('-') + 'T00:00:00.000Z';
  server.blob.set(UID, { state: { username: 'hooktester' }, updated_at: ts });
  const h = await bootHook({ as: 'signedIn' });
  await until(h.loaded, 'account loaded');
  await until(() => (fake.inFlight.get('user_data') ?? 0) === 0, 'boot saves settled');
  const held = fake.hold((r: any) => r.method === 'POST' && r.table === 'user_data');
  h.s().setUsername('Pending');
  await until(() => h.s().state.username === 'Pending', 'edit on screen');
  const done = h.s().logout();
  await until(() => held.hits > 0, 'log-out save is hanging');
  await done;
  held.release();
  await until(() => h.s().state.currentUser === null, 'LB1: signed out', 5000);
  assert(fake.requests({ table: 'auth/logout' }).length === 1, 'LB1: the sign-out request was sent');
  assert(
    !h.toasts.some((t) => t.title === 'Logged out on this device'),
    `LB1: the sign-out is not reported failed (toasts: ${JSON.stringify(h.toasts.map((t) => t.title))})`
  );
  pass('LB1 a hanging save does not use up the sign-out\'s time');
}, 90_000);
