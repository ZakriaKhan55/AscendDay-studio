// Two loads of one account in one tab, the first thrown away by the generation check, as on a woken
// laptop on 2026-11-30 (knowledge/mode-a-stale-copy-yahya-book-2026-12-02.md): the thrown-away load moved
// the shared baseline and this tab's row versions to the server rows, so the applied load kept the
// device's old copies (a finished book back at chapter 9, a ticked time tracker day back to its
// template) and its save sent them as fresh edits. Each load here is the sync part of
// hydrateUserSession (device cache snapshot, its versions adopted, a held full pull, the pure merge);
// only the applied load commits (commitLoadedRows), as store.ts does after the generation check.
//   L1 the thrown-away load leaves the shared baseline, the cursors, the full-pull time and this
//      tab's versions exactly as they were.
//   L2 the applied load shows the server rows (finished book, ticked day, completed task, an
//      activity deleted elsewhere is gone) and its save diff queues nothing.
//   L3 a cache whose stored versions do not fit it: an old copy with no edit recorded on this device
//      takes the server row; an unsent edit with its edit time is kept and uploaded with that time.
//   L4 another tab's cache and versions written between the two loads: the applied load runs on them.
//   L5 noteEditTimes stamps no edit time on a load's first state, on content equal to the baseline,
//      or on the same content in a new object; an edit made on screen still gets one.
import { DEFAULT_STATE, type AppState } from '@/types';

const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
};
(globalThis as { window?: unknown }).window = {
  location: { hash: '', search: '', pathname: '/' },
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => true,
};
(globalThis as { CustomEvent?: unknown }).CustomEvent ??= class {
  type: string;
  detail: unknown;
  constructor(type: string, init?: { detail?: unknown }) {
    this.type = type;
    this.detail = init?.detail;
  }
};

const { diffSyncedCollections, hashRow, readBaseline } = await import('../outbox');
const { applyRemoteChanges, commitLoadedRows, pullSyncedRows } = await import('../pull');
const { SYNCED_COLLECTIONS, cachedSyncedCollections, syncKeyOf } = await import('../syncedCollections');
const { adoptSnapshotTabSyncedHashes, cacheFingerprint, clearTabSyncedHashes, readDeviceCacheSnapshot, tabSyncedHashes } =
  await import('../tabVersions');
const { noteEditTimes, readEditTimes } = await import('../editTimes');
const { supabase } = await import('../../auth/supabase');

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
  console.log(`  ok  ${msg}`);
}

const UID = 'u1';
const user = { id: UID, username: 'zakria' } as AppState['currentUser'];
const iso = (day: number, h: number, m = 0) => new Date(Date.UTC(2026, 10, day, h, m, 1, 607)).toISOString();
const NOW = iso(30, 8, 21);
const byTable = (table: string) => SYNCED_COLLECTIONS.find((c) => c.table === table)!;
const keyOf = (table: string) => syncKeyOf(byTable(table));
const hashOf = (table: string, item: unknown) => hashRow(byTable(table).toRow(item as never));

const book9 = {
  id: 'b1', title: 'Power of Now', unit: 'chapters', status: 'reading', isFinished: false, totalAmount: 10, totalPages: 10,
  currentAmount: 9, currentPage: 9, addedAt: iso(16, 7), updatedAt: iso(26, 15, 19), pointsAwarded: 0,
};
const book10 = {
  ...book9, status: 'completed', isFinished: true, currentAmount: 10, currentPage: 10,
  completedAt: iso(27, 16, 25), dateCompleted: iso(27, 16, 25), updatedAt: iso(27, 16, 25), pointsAwarded: 20,
};
const templateBlock = { id: 'auto_b1', activityId: 'act-sleep', startTime: '00:00', endTime: '05:00', createdAt: iso(1, 0) };
const tickedBlock = { ...templateBlock, completed: true, skipped: false, completedAt: iso(27, 16, 26), updatedAt: iso(27, 16, 26) };
const dayTemplate = { date: '2026-11-27', blocks: [templateBlock] };
const dayTicked = { date: '2026-11-27', blocks: [tickedBlock], updatedAt: iso(27, 16, 26) };
const task = (title: string, completed: boolean) => ({ id: 't1', title, priority: 'medium', completed, subtasks: [], createdAt: iso(20, 8) });
const taskOld = task('Essay', false);
const taskDone = task('Essay', true);
const activity = { id: 'a1', name: 'Gym', color: '#000', createdAt: iso(20, 8) };

const cacheOf = (books: unknown[], blocks: unknown[], tasks: unknown[], activities: unknown[]) =>
  ({
    ...DEFAULT_STATE,
    currentUser: user,
    libraryBooks: books,
    tasks,
    timeTracker: { ...DEFAULT_STATE.timeTracker, activities, dailyLogs: { '2026-11-27': blocks }, dayMeta: {} },
  }) as unknown as AppState;
const cached = cacheOf([book9], [templateBlock], [taskOld], [activity]);

/** What this device last synced: the cached copies. */
type Baseline = Record<string, Record<string, string>>;
const syncedHashes = (): Baseline => ({
  [keyOf('reading_books')]: { b1: hashOf('reading_books', book9) },
  [keyOf('time_tracker_days')]: { '2026-11-27': hashOf('time_tracker_days', dayTemplate) },
  [keyOf('tasks')]: { t1: hashOf('tasks', taskOld) },
  [keyOf('time_tracker_activities')]: { a1: hashOf('time_tracker_activities', activity) },
});

/** The server: another device finished the book, ticked the day, completed the task, deleted the activity. */
const server = new Map<string, Record<string, unknown>>();
const putRow = (table: string, item: unknown, at: string, deleted = false) =>
  server.set(`${table}:${(item as { id?: string; date?: string }).id ?? (item as { date: string }).date}`, {
    ...byTable(table).toRow(item as never),
    user_id: UID,
    updated_at: at,
    server_updated_at: at,
    deleted_at: deleted ? at : null,
  });

/** A fake client whose selects answer from `server` (key `table:id`). */
function fakeClient() {
  const client = supabase as unknown as { from: unknown; auth: { getSession: unknown } };
  client.auth.getSession = async () => ({ data: { session: { user: { id: UID } } } });
  client.from = (table: string) => {
    const query = {
      select: () => query,
      eq: () => query,
      in: () => query,
      gt: () => query,
      order: () => query,
      range: () => query,
      then: (resolve: (r: unknown) => void) => {
        const rows = [...server.entries()].filter(([k]) => k.startsWith(`${table}:`)).map(([, r]) => r);
        resolve({ data: rows, error: null });
      },
    };
    return query;
  };
}

/** A fresh page on this device: cache, baseline and the versions stored with the cache. */
function seed(cache: AppState, baseline: Baseline, versions: Baseline | null) {
  store.clear();
  clearTabSyncedHashes(UID);
  const cacheJson = JSON.stringify(cache);
  store.set(`ascend_user_cache_${UID}`, cacheJson);
  store.set(`ascend_sync_baseline_${UID}`, JSON.stringify(baseline));
  store.set(`ascend_outbox_${UID}`, '{}');
  // No versions: a record written with another cache string (it does not fit this cache).
  store.set(`ascend_sync_tab_synced_${UID}`, JSON.stringify({ v: 2, cache: versions ? cacheFingerprint(cacheJson) : 'other', hashes: versions || {} }));
}

/** One account load, reduced to its sync part (hydrateUserSession). */
async function load() {
  const snap = readDeviceCacheSnapshot(UID);
  adoptSnapshotTabSyncedHashes(UID, snap.versions);
  const pull = await pullSyncedRows(UID, true, true);
  const base = { ...DEFAULT_STATE, ...cachedSyncedCollections(UID, snap.cache), currentUser: user } as AppState;
  return { state: applyRemoteChanges(base, pull.changes, undefined, readEditTimes(UID)), pull };
}

const sharedSyncState = () =>
  JSON.stringify([...store.entries()].filter(([k]) => /^ascend_sync_(baseline|cursor|last_full_pull)_/.test(k)).sort());
/** Ops the save diff queues for the tables in this story (DEFAULT_STATE's own template is a new row). */
const STORY_TABLES = new Set(['reading_books', 'time_tracker_days', 'tasks', 'time_tracker_activities']);
const queued = (state: AppState) =>
  Object.values(diffSyncedCollections(state, readBaseline(UID), {}, NOW, tabSyncedHashes(UID), {}, readEditTimes(UID)).outbox).filter((o) =>
    STORY_TABLES.has(o.table)
  );

fakeClient();
putRow('reading_books', book10, iso(27, 16, 25));
putRow('time_tracker_days', dayTicked, iso(27, 16, 26));
putRow('tasks', taskDone, iso(28, 9));
putRow('time_tracker_activities', activity, iso(28, 9), true);

// ---------------------------------------------------------------- L1 + L2: two loads, the first thrown away
{
  seed(cached, syncedHashes(), syncedHashes());
  const sharedBefore = sharedSyncState();
  await load(); // thrown away: never committed
  assert(sharedSyncState() === sharedBefore, 'L1 the thrown-away load leaves the baseline, cursors and full-pull time untouched');
  assert(JSON.stringify(tabSyncedHashes(UID)) === JSON.stringify(syncedHashes()), "L1 the thrown-away load leaves this tab's versions untouched");

  const applied = await load();
  commitLoadedRows(UID, applied.pull, applied.state);
  const s = applied.state;
  assert(s.libraryBooks[0]?.status === 'completed' && s.libraryBooks[0]?.currentAmount === 10, 'L2 the applied load shows the finished book');
  assert(s.timeTracker?.dailyLogs['2026-11-27']?.[0]?.completed === true, 'L2 the applied load shows the ticked day');
  assert(s.tasks[0]?.completed === true, 'L2 the applied load shows the completed task');
  assert(!s.timeTracker?.activities.some((a) => a.id === 'a1'), 'L2 the activity deleted elsewhere is gone');
  const ops = queued(s);
  assert(ops.length === 0, `L2 the save diff queues nothing (got ${JSON.stringify(ops.map((o) => `${o.kind} ${o.table}:${o.id}`))})`);
  assert(readBaseline(UID)[keyOf('reading_books')]?.b1 === hashOf('reading_books', book10), 'L2 the applied load commits the baseline');
  assert(store.has(`ascend_sync_cursor_${UID}_reading_books`) && store.has(`ascend_sync_last_full_pull_${UID}`), 'L2 the applied load commits the cursors and the full-pull time');
}

// ---------------------------------------------------------------- L3: no versions fit the cache
{
  const edited = task('Essay (edited offline)', false);
  const editedAt = iso(30, 8, 0);
  // The baseline already holds the server rows (another tab pulled them); the cache is older.
  const baseline: Baseline = {
    [keyOf('reading_books')]: { b1: hashOf('reading_books', book10) },
    [keyOf('time_tracker_days')]: { '2026-11-27': hashOf('time_tracker_days', dayTicked) },
    [keyOf('tasks')]: { t1: hashOf('tasks', taskDone) },
  };
  seed(cacheOf([book9], [templateBlock], [taskOld], []), baseline, null);
  const old = await load();
  commitLoadedRows(UID, old.pull, old.state);
  assert(old.state.libraryBooks[0]?.status === 'completed', 'L3 an old cached book with no edit recorded takes the server row');
  assert(old.state.timeTracker?.dailyLogs['2026-11-27']?.[0]?.completed === true, 'L3 an old cached day with no edit stamp takes the server row');
  assert(old.state.tasks[0]?.completed === true, 'L3 an old cached task with no edit recorded takes the server row');
  assert(queued(old.state).length === 0, 'L3 nothing is queued');

  seed(cacheOf([book10], [tickedBlock], [edited], []), baseline, null);
  store.set(`ascend_sync_edit_times_${UID}`, JSON.stringify({ tasks: { t1: [hashOf('tasks', edited), editedAt] } }));
  const unsent = await load();
  commitLoadedRows(UID, unsent.pull, unsent.state);
  assert(unsent.state.tasks[0]?.title === edited.title, 'L3 an unsent edit with its edit time is kept');
  const ops = queued(unsent.state);
  const op = ops.find((o) => o.table === 'tasks' && o.id === 't1') as { kind: string; updatedAt?: string } | undefined;
  assert(op?.kind === 'upsert' && op.updatedAt === editedAt, `L3 the unsent edit is uploaded with its edit time (got ${JSON.stringify(op)})`);
}

// ---------------------------------------------------------------- L4: another tab writes between the loads
{
  seed(cached, syncedHashes(), syncedHashes());
  await load(); // thrown away
  const otherCache = cacheOf([book10], [tickedBlock], [taskDone], []);
  const otherJson = JSON.stringify(otherCache);
  const otherVersions = { ...syncedHashes(), [keyOf('journal_entries')]: { j1: 'other-tab-version' } };
  store.set(`ascend_user_cache_${UID}`, otherJson);
  store.set(`ascend_sync_tab_synced_${UID}`, JSON.stringify({ v: 2, cache: cacheFingerprint(otherJson), hashes: otherVersions }));
  const applied = await load();
  commitLoadedRows(UID, applied.pull, applied.state);
  assert(tabSyncedHashes(UID)[keyOf('journal_entries')]?.j1 === 'other-tab-version', "L4 the applied load runs on its own cache's versions, not the thrown-away load's");
}

// ---------------------------------------------------------------- L5: noteEditTimes
{
  seed(cached, syncedHashes(), syncedHashes());
  tabSyncedHashes(UID);
  const t2 = { ...taskOld, id: 't2', title: 'Only in the cache' };
  const first = cacheOf([book9], [], [taskOld, t2], []);
  noteEditTimes(UID, null, first, NOW, () => readBaseline(UID));
  assert(readEditTimes(UID).tasks?.t2 === undefined, "L5 the account's first state gets no edit time");

  const sameAgain = cacheOf([{ ...book9 }], [], [{ ...taskOld }, { ...t2 }], []);
  noteEditTimes(UID, first, sameAgain, NOW, () => readBaseline(UID));
  assert(Object.keys(readEditTimes(UID)).length === 0, 'L5 the same content in new objects gets no edit time');

  store.set(`ascend_sync_baseline_${UID}`, JSON.stringify({ ...syncedHashes(), [keyOf('tasks')]: { t1: hashOf('tasks', taskDone) } }));
  const pulled = cacheOf([book9], [], [taskDone, t2], []);
  noteEditTimes(UID, sameAgain, pulled, NOW, () => readBaseline(UID));
  assert(readEditTimes(UID).tasks?.t1 === undefined, 'L5 content equal to the baseline gets no edit time');

  const edited = cacheOf([book9], [], [task('Essay edited', true), t2], []);
  noteEditTimes(UID, pulled, edited, NOW, () => readBaseline(UID));
  const entry = readEditTimes(UID).tasks?.t1;
  assert(entry?.[0] === hashOf('tasks', task('Essay edited', true)) && entry?.[1] === NOW, 'L5 an edit made on screen gets its edit time');
}

console.log('doubleLoad: all passed');
