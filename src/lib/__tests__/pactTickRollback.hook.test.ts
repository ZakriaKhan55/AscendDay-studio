// Hook test (real useAppState + in-process fake Supabase, see harness/): a pact tick whose save fails.
// Audit knowledge/final-audit-2026-12-06/lib-features.md LOW-1: the rollback put back the whole pact
// as it was before the tap, so a change made while the save ran was undone on screen too.
//   PR1 tick, relink my goal while the tick's save hangs, the save fails: only my tick for today goes
//       back; the new goal stays.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { bootHook, story, until, quiet, eq, assert, pass, server, fake, UID } from './harness/bootHook';

const blobAt = 'Sun 2026-11-01 5:00 AM PKT (UTC+05:00)';
const PARTNER = '22222222-2222-4222-8222-222222222222';
const PS1 = '88888888-8888-4888-8888-888888888888';
const PACT = '55555555-5555-4555-8555-555555555555';

const tbl = (t: string) => server.g(t) as any[];
const base = globalThis.fetch;
const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
// The fake has no partner RPCs and ignores PostgREST `or` filters: answered here (as partners.hook does).
(globalThis as any).fetch = async (input: any, init?: any) => {
  const req = input instanceof Request ? input : new Request(input, init);
  const url = new URL(req.url);
  if (url.pathname === '/rest/v1/rpc/get_profile_by_uid') return answer(tbl('profiles'));
  if (url.pathname === '/rest/v1/rpc/ascend_pact_link_side') return answer({ success: true });
  if (req.method === 'GET' && url.searchParams.has('or')) {
    if (url.pathname === '/rest/v1/partnerships') return answer(tbl('partnerships').filter((r) => r.user1_id === UID || r.user2_id === UID));
    if (url.pathname === '/rest/v1/partner_invites') return answer([]);
  }
  return base(req);
};

await story('pactTickRollback.hook (a failed pact tick rolls back only my tick)', async () => {
  const { todayKey } = await import('../time/dates');
  const today = todayKey();
  server.blob.set(UID, { state: { username: 'hooktester', lastSeenRelease: 100 }, updated_at: blobAt });
  tbl('profiles').push({ id: PARTNER, uid: '222222', username: 'hookpartner', avatar: '🦊', stats: {}, is_profile_public: true, accept_partner_invites: true });
  tbl('partnerships').push({ id: PS1, user1_id: UID, user1_username: 'hooktester', user2_id: PARTNER, user2_username: 'hookpartner', paired_at: blobAt });
  // eslint-disable-next-line no-restricted-syntax -- the pact starts now, so it is running today
  const startedAt = new Date().toISOString();
  tbl('shared_challenges').push({
    id: PACT, partnership_id: PS1, title: 'Walk daily', target_habit_name: 'Other', duration_days: 7, joint_streak: 0,
    total_joint_days_completed: 0, user1_category: 'habit', user1_target: 'Other', user2_category: 'habit', user2_target: 'Other',
    user1_done_dates: [], user2_done_dates: [], status: 'active', created_at: startedAt,
  });

  const h = await bootHook({ as: 'signedIn' });
  await until(h.loaded, 'signed-in boot loaded');
  await until(() => h.s().state.sharedChallenges.some((c) => c.id === PACT), 'pact on screen');
  await quiet(1000);
  const pact = () => h.s().state.sharedChallenges.find((c) => c.id === PACT)!;
  const myTick = () => (pact().user1DoneDates || []).includes(today);
  assert(!myTick(), 'PR1: the pact starts unticked');

  const held = fake.hold((r: any) => r.table === 'rpc/save_shared_challenge_atomic');
  fake.fail('rpc/save_shared_challenge_atomic', 500, ['POST']);
  let failed = false;
  const tick = h.s().logSharedChallengeHabit(PACT).catch(() => (failed = true));
  await until(() => held.hits > 0, 'PR1: the tick save is hanging');
  assert(myTick(), 'PR1: the tick shows while it saves');

  const linked = await h.s().linkSharedChallengeSide(PACT, 'Evening walk');
  assert(linked.changed, 'PR1: the relink saved');
  await until(() => pact().user1Target === 'Evening walk', 'PR1: new goal on screen');

  held.release();
  await tick;
  assert(failed, 'PR1: the tick save failed');
  await until(() => !myTick(), 'PR1: my tick for today went back');
  await quiet(300);
  eq(pact().user1Target, 'Evening walk', 'PR1: the goal relinked during the save stays');
  pass('PR1 a failed tick rolls back only my tick, on the pact as it is now');
});
