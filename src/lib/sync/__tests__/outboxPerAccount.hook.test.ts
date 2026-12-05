// Hook test (in-process fake Supabase, see src/lib/__tests__/harness/): the outbox flush runs per
// account. Audit knowledge/full-audit-2026-12-05/lib-core.md L6: one module-wide flush meant a call
// for account B during account A's flush got A's promise and B's ops waited for the next trigger.
//   OP1 while A's flush runs, a call for B starts B's own flush; a second call for A joins A's.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { bootHook, story, until, assert, pass, UID } from '../../__tests__/harness/bootHook';

await story('outboxPerAccount.hook (one flush per account)', async () => {
  const h = await bootHook({ as: 'signedIn' });
  await until(h.loaded, 'account loaded');
  const { flushOutbox } = await import('../outbox');
  const other = '22222222-2222-4222-8222-222222222222';
  const a1 = flushOutbox(UID);
  const b = flushOutbox(other);
  const a2 = flushOutbox(UID);
  assert(a1 !== b, 'OP1: another account gets its own flush');
  assert(a1 === a2, 'OP1: the same account joins the running flush');
  await Promise.all([a1, b]);
  pass('OP1 flushes are per account');
});
