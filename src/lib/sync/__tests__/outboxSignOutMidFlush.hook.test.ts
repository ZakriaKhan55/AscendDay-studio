// Hook test (in-process fake Supabase, see src/lib/__tests__/harness/): a sign-out during a flush
// keeps the ops not yet sent. Audit knowledge/full-audit-2026-12-05/recheck-lib-core.md R1: the
// session was checked once per flush, so later tables went out as anon, the server's 42501 read as
// permanent and the ops were dropped for good.
//   SO1 the table in flight when the session ends is refused with 42501: its op stays queued.
//   SO2 the next table is not sent at all and its op stays queued; nothing is noted as dropped.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { bootHook, story, until, assert, pass, UID, AUTH_KEY, fake } from '../../__tests__/harness/bootHook';

// Like the live database: with no user session a synced table write is refused (anon has no
// grants). The held goals POST is answered after the sign-out, as if it reached the server then.
const realFetch = (globalThis as any).fetch;
let releaseGoals!: () => void;
const goalsGate = new Promise<void>((resolve) => (releaseGoals = resolve));
let goalsHeld = false;
const refusedAsAnon: string[] = [];
let storage: Storage | null = null;
(globalThis as any).fetch = async (input: any, init?: any) => {
  const req = input instanceof Request ? input : new Request(input, init);
  const m = new URL(req.url).pathname.match(/^\/rest\/v1\/(goals|projects)$/);
  if (m && req.method !== 'GET') {
    if (m[1] === 'goals') {
      goalsHeld = true;
      await goalsGate;
    }
    if (storage && !storage.getItem(AUTH_KEY)) {
      refusedAsAnon.push(m[1]);
      return new Response(JSON.stringify({ code: '42501', message: `permission denied for table ${m[1]}` }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      });
    }
  }
  return realFetch(req);
};

await story('outboxSignOutMidFlush.hook (sign-out during a flush keeps the queue)', async () => {
  const h = await bootHook({ as: 'signedIn' });
  await until(h.loaded, 'account loaded');
  storage = h.storage;
  const { flushOutbox, droppedOps, hasPendingSyncOps } = await import('../outbox');
  const at = '2026-12-05T11:00:00.000Z';
  const op = (table: string, id: string) => ({ kind: 'upsert', table, id, row: { id, data: { id, title: id } }, updatedAt: at });
  h.storage.setItem(`ascend_outbox_${UID}`, JSON.stringify({ 'goals:g-so1': op('goals', 'g-so1'), 'projects:p-so2': op('projects', 'p-so2') }));

  const flush = flushOutbox(UID);
  await until(() => goalsHeld, 'goals upsert in flight');
  await h.supabase.auth.signOut({ scope: 'local' });
  assert(!h.storage.getItem(AUTH_KEY), 'session removed');
  releaseGoals();
  await flush;

  const queued = JSON.parse(h.storage.getItem(`ascend_outbox_${UID}`) || '{}');
  assert(refusedAsAnon.includes('goals'), 'SO1: the goals upsert was answered 42501');
  assert(queued['goals:g-so1'], 'SO1: the refused goals op stays queued');
  pass('SO1 op refused after the session ended stays queued');
  assert(!fake.requests({ method: 'POST', table: 'projects' }).length, 'SO2: projects not sent without a session');
  assert(queued['projects:p-so2'], 'SO2: the projects op stays queued');
  assert(droppedOps(UID).length === 0, `SO2: nothing dropped (got ${JSON.stringify(droppedOps(UID))})`);
  assert(hasPendingSyncOps(UID), 'SO2: ops still pending');
  pass('SO2 later tables wait for the next sign-in');
});
