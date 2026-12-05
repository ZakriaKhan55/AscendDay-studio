// Hook test (real useAppState + in-process fake Supabase, see harness/): a second auth event for the
// same account while its first load is still reading (SIGNED_IN, as when a woken laptop's tab turns
// visible) waits for that load instead of starting a second one beside it. Incident:
// knowledge/mode-a-stale-copy-yahya-book-2026-12-02.md (two full pulls in one page; the thrown-away load
// moved this tab's row versions, and the applied one kept the device's old copy of a finished book
// and a ticked time tracker day and uploaded them as fresh edits).
//   Device cache = the old copies (book at chapter 9, the day's template, an open task), baseline and
//   stored versions = those copies. Server = another device's newer rows (book finished, day ticked,
//   task completed).
//   D1 one account load (one settings read, one full read of each story table); the first loaded state shows the server rows; no write to
//      reading_books, time_tracker_days or tasks within 4 s; the server rows keep their updated_at.
//   D2 hydrateUserSession twice with only the second applied (commitLoadedRows, as store.ts after the
//      generation check): the first leaves the baseline, cursors and this tab's versions as they
//      were, and also the watermark, the "account loaded" flag and the device's guest state (audit
//      2026-12-05 lib-core L2); the second shows the server rows and its save diff queues nothing for
//      them; its commit() then sets the flag and removes the guest state.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { bootHook, story, until, quiet, rows, assert, pass, server, fake, UID } from './harness/bootHook';
import { EMAIL } from './harness/fakeSupabase';
import { ACCOUNT_TZ } from './harness/fakeServer';
import { win } from './harness/dom';

const STORY_TABLES = ['reading_books', 'time_tracker_days', 'tasks'];
// One reference time, so every copy of an item is built with the same timestamps.
const T = server.nowMs();
const dayKeyAgo = (days: number) => new Intl.DateTimeFormat('en-CA', { timeZone: ACCOUNT_TZ }).format(new Date(T - days * 86_400_000));
const isoAgo = (days: number) => new Date(T - days * 86_400_000).toISOString();

await story('doubleLoad.hook (a second auth event joins the running account load)', async () => {
  const day = dayKeyAgo(3);
  const book9 = {
    id: 'b1', title: 'Power of Now', unit: 'chapters', status: 'reading', isFinished: false, totalAmount: 10, totalPages: 10,
    currentAmount: 9, currentPage: 9, addedAt: isoAgo(14), updatedAt: isoAgo(4), pointsAwarded: 0,
    // As a loaded book holds them (sanitizeLoadedState fills them in), so loading adds no change of its own.
    isCurated: true, isCustom: true, pointsReward: 0,
  };
  const book10 = {
    ...book9, status: 'completed', isFinished: true, currentAmount: 10, currentPage: 10,
    completedAt: isoAgo(3), dateCompleted: isoAgo(3), updatedAt: isoAgo(3), pointsAwarded: 20,
  };
  const templateBlock = { id: 'auto_b1', activityId: 'act-sleep', startTime: '00:00', endTime: '05:00', createdAt: isoAgo(30) };
  const tickedBlock = { ...templateBlock, completed: true, skipped: false, completedAt: isoAgo(3), updatedAt: isoAgo(3) };
  const task = (completed: boolean) => ({ id: 't1', title: 'Essay', priority: 'medium', completed, subtasks: [], createdAt: isoAgo(10) });

  const cacheJson = JSON.stringify({
    currentUser: { id: UID, username: 'hooktester', email: EMAIL, avatar: '🧑', createdAt: 'Thu 2026-10-01 5:00 AM PKT (UTC+05:00)' },
    username: 'hooktester',
    lastSeenRelease: 100,
    libraryBooks: [book9],
    tasks: [task(false)],
    timeTracker: { activities: [], templates: [], dailyLogs: { [day]: [templateBlock] }, dayMeta: {} },
  });
  server.blob.set(UID, { state: { username: 'hooktester', lastSeenRelease: 100 }, updated_at: isoAgo(5) });

  let staleHashes: Record<string, Record<string, string>> = {};
  /** The device as the laptop left it: old copies in the cache, baseline and versions at them. */
  async function seedDevice() {
    const { SYNCED_COLLECTIONS, syncKeyOf } = await import('../sync/syncedCollections');
    const { hashRow } = await import('../sync/rowHash');
    const { cacheFingerprint } = await import('../sync/tabVersions');
    const col = (table: string) => SYNCED_COLLECTIONS.find((c) => c.table === table)!;
    const hash = (table: string, item: unknown) => hashRow(col(table).toRow(item as never));
    staleHashes = {
      [syncKeyOf(col('reading_books'))]: { b1: hash('reading_books', book9) },
      [syncKeyOf(col('time_tracker_days'))]: { [day]: hash('time_tracker_days', { date: day, blocks: [templateBlock] }) },
      [syncKeyOf(col('tasks'))]: { t1: hash('tasks', task(false)) },
    };
    const ls = win.localStorage as Storage;
    for (const key of Object.keys(ls)) if (key.startsWith('ascend_sync_') || key.startsWith('ascend_outbox_')) ls.removeItem(key);
    ls.setItem(`ascend_user_cache_${UID}`, cacheJson);
    ls.setItem(`ascend_sync_baseline_${UID}`, JSON.stringify(staleHashes));
    ls.setItem(`ascend_sync_tab_synced_${UID}`, JSON.stringify({ v: 2, cache: cacheFingerprint(cacheJson), hashes: staleHashes }));
    ls.setItem(`ascend_sync_last_full_pull_${UID}`, isoAgo(3));
    ls.setItem(`ascend_outbox_${UID}`, '{}');
  }

  const shownAfterLoad: { book?: string; ticked?: boolean; task?: boolean }[] = [];
  let held: ReturnType<typeof fake.hold> | null = null;
  const h = await bootHook({
    as: 'signedIn',
    beforeRender: async () => {
      const { SYNCED_COLLECTIONS } = await import('../sync/syncedCollections');
      const col = (table: string) => SYNCED_COLLECTIONS.find((c) => c.table === table)!;
      const serverRow = (table: string, item: any) => ({ ...col(table).toRow(item as never), user_id: UID, updated_at: isoAgo(3) });
      server.upsert('reading_books', [serverRow('reading_books', book10)], 'other-device');
      server.upsert('time_tracker_days', [serverRow('time_tracker_days', { date: day, blocks: [tickedBlock], updatedAt: isoAgo(3) })], 'other-device');
      server.upsert('tasks', [serverRow('tasks', task(true))], 'other-device');
      await seedDevice();
      // The first load waits after its table pull (on a read hydration makes next), so the second
      // auth event arrives once that pull is merged, as on the laptop (the second pull started 1.5 s
      // after the first).
      held = fake.hold((r) => r.method === 'GET' && r.table === 'improvement_plans');
      fake.resetCounts();
    },
    use: (store: any) => {
      const loaded = store.state.currentUser?.id === UID && !store.isAuthChecking && !store.isSessionLoading && store.isServerDataApplied;
      if (loaded) {
        shownAfterLoad.push({
          book: store.state.libraryBooks.find((b: any) => b.id === 'b1')?.status,
          ticked: store.state.timeTracker.dailyLogs[day]?.[0]?.completed === true,
          task: store.state.tasks.find((t: any) => t.id === 't1')?.completed,
        });
      }
      return null;
    },
  });

  await until(() => (held?.hits ?? 0) > 0, 'the first load has pulled the tables');
  // The tab comes back into view: auth-js signs the same account in again (SIGNED_IN).
  await h.signIn();
  await quiet(500);
  held!.release();
  await until(h.loaded, 'signed-in boot loaded');
  const serverBefore = Object.fromEntries(STORY_TABLES.map((t) => [t, rows(t).map((r: any) => r.updated_at).join()]));

  // One load reads the settings row once and every table in full once. (A table with no rows keeps no
  // cursor, so the delta pull after the load reads it whole again; the story's tables have rows.)
  const settingsReads = fake.log.filter((r) => r.method === 'GET' && r.table === 'user_data').length;
  assert(settingsReads === 1, `D1 one account load: user_data read once (got ${settingsReads})`);
  for (const t of STORY_TABLES) {
    const full = fake.log.filter((r) => r.method === 'GET' && r.table === t && !r.search.includes('server_updated_at') && !r.search.includes('id=in.')).length;
    assert(full === 1, `D1 ${t} read in full once (got ${full})`);
  }
  pass('D1 one account load: one full pull');

  assert(shownAfterLoad.length > 0, 'a loaded state was rendered');
  const first = shownAfterLoad[0];
  assert(first.book === 'completed' && first.ticked && first.task === true, `D1 first loaded state = server rows (got ${JSON.stringify(first)})`);
  await quiet(4000);
  for (const s of shownAfterLoad) {
    assert(s.book === 'completed' && s.ticked && s.task === true, `D1 no loaded state showed an old copy (${JSON.stringify(s)})`);
  }
  const writes = fake.log.filter((r) => r.method !== 'GET' && r.method !== 'HEAD' && STORY_TABLES.includes(r.table));
  assert(writes.length === 0, `D1 no write to books, days or tasks (got ${JSON.stringify(writes.map((w) => `${w.method} ${w.table}`))})`);
  for (const t of STORY_TABLES) assert(rows(t).map((r: any) => r.updated_at).join() === serverBefore[t], `D1 ${t}: server updated_at unchanged`);
  assert(rows('reading_books')[0]?.data?.status === 'completed', 'D1 the server keeps the finished book');
  pass('D1 finished book, ticked day and completed task stay; 0 upserts');

  // D2: the second guard, without the first: two loads, the first thrown away.
  h.unmount();
  await quiet(300);
  const { hydrateUserSession } = await import('../auth/authSession');
  const { commitLoadedRows } = await import('../sync/pull');
  const { clearTabSyncedHashes, tabSyncedHashes } = await import('../sync/tabVersions');
  const { diffSyncedCollections, readBaseline } = await import('../sync/outbox');
  const { readEditTimes } = await import('../sync/editTimes');
  clearTabSyncedHashes(UID); // a fresh page
  await seedDevice();
  const ls = win.localStorage as Storage;
  const shared = () =>
    JSON.stringify(
      Object.keys(ls)
        .filter((k) => /^ascend_sync_(baseline|cursor|last_full_pull)_/.test(k))
        .sort()
        .map((k) => [k, ls.getItem(k)])
    );
  const { clearUserDataWatermark, getUserDataWatermark, isUserHydrationComplete } = await import('../auth/supabase');
  clearUserDataWatermark(UID);
  ls.setItem('ascend_guest_state_v2', '{}');
  const sharedBefore = shared();
  await hydrateUserSession(UID, EMAIL, null); // thrown away by the generation check
  assert(shared() === sharedBefore, 'D2 the thrown-away load leaves the baseline, cursors and full-pull time');
  assert(
    getUserDataWatermark(UID) === undefined && !isUserHydrationComplete(UID) && ls.getItem('ascend_guest_state_v2') === '{}',
    'D2 the thrown-away load leaves the watermark, the loaded flag and the guest state'
  );
  assert(JSON.stringify(tabSyncedHashes(UID)) === JSON.stringify(staleHashes), "D2 the thrown-away load leaves this tab's versions");
  const applied = await hydrateUserSession(UID, EMAIL, null);
  commitLoadedRows(UID, applied.tablePull, applied.state);
  applied.commit();
  assert(isUserHydrationComplete(UID) && ls.getItem('ascend_guest_state_v2') === null, 'D2 commit() marks the account loaded and removes the guest state');
  const st = applied.state;
  assert(
    st.libraryBooks.find((b) => b.id === 'b1')?.status === 'completed' &&
      st.timeTracker?.dailyLogs[day]?.[0]?.completed === true &&
      st.tasks.find((t) => t.id === 't1')?.completed === true,
    'D2 the applied load shows the server rows'
  );
  const ops = Object.values(diffSyncedCollections(st, readBaseline(UID), {}, server.nowIso(), tabSyncedHashes(UID), {}, readEditTimes(UID)).outbox).filter(
    (o) => STORY_TABLES.includes(o.table)
  );
  assert(ops.length === 0, `D2 the save diff queues nothing for them (got ${JSON.stringify(ops.map((o) => `${o.kind} ${o.table}:${o.id}`))})`);
  pass('D2 a thrown-away load changes nothing; the applied one converges');
});
