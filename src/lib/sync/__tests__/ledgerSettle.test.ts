// Fast toggle left a stale +2 on the device (knowledge/mode-a-habit-toggle-ledger-2026-12-01.md).
// 1. The outbox sends a table's deletes before its upserts, so an undo and a re-log in one flush
//    reach the server in the order they were made; a flush that sent rows which earn points fires
//    LEDGER_SETTLE_EVENT, other tables do not.
// 2. Today's ledger settle (pullTodayLedger + applyTodayLedger): a local point row of today the server
//    does not hold live is dropped, a server row this device lacks is added, and nothing else moves:
//    earlier days, weekly, lesson and book bonus rows, a preview made during the read, or anything
//    while a change is waiting. A failed read changes nothing.
// 3. ledgerSettleBlocked: waiting ops, an unsaved change or offline hold the settle.
// The store wiring (timer, retries) is not run here.
import { DEFAULT_STATE, type AppState, type PointsEntry } from '@/types';

const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
};
const events: Array<{ type: string; detail?: unknown }> = [];
(globalThis as { window?: unknown }).window = {
  location: { hash: '', search: '', pathname: '/' },
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: (e: { type: string; detail?: unknown }) => {
    events.push(e);
    return true;
  },
};
(globalThis as { CustomEvent?: unknown }).CustomEvent ??= class {
  type: string;
  detail: unknown;
  constructor(type: string, init?: { detail?: unknown }) {
    this.type = type;
    this.detail = init?.detail;
  }
};

const { LEDGER_SETTLE_EVENT, flushOutbox } = await import('../outbox');
const { pullTodayLedger } = await import('../pull');
const { applyTodayLedger, dayLedgerIds, ledgerSettleBlocked } = await import('../ledgerSettle');
const { todayKey } = await import('../../time/dates');
const { supabase } = await import('../../auth/supabase');
const { markDirty } = await import('../dirtyFlag');

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}

const UID = 'u1';
const TODAY = todayKey();
const EARLIER = '2000-01-03';
const user = { id: UID, username: 'zakria' } as AppState['currentUser'];
const client = supabase as unknown as { from: unknown; auth: { getSession: unknown } };
const signedIn = () => (client.auth.getSession = async () => ({ data: { session: { user: { id: UID } } } }));
const signedOut = () => (client.auth.getSession = async () => ({ data: { session: null } }));
signedOut();

function reset() {
  store.clear();
  events.length = 0;
}

const entry = (id: string, amount: number, day = TODAY): PointsEntry => ({
  id,
  amount,
  reason: 'test',
  source: 'test',
  timestamp: `${day}T10:00:00.000Z`,
});
const state = (pointsHistory: PointsEntry[]) => ({ ...DEFAULT_STATE, currentUser: user, pointsHistory }) as AppState;
const row = (e: PointsEntry, deleted = false) => ({ id: e.id, data: e, created_at: e.timestamp, deleted_at: deleted ? '2026-12-01T00:00:00Z' : null });
const ids = (s: AppState) => (s.pointsHistory || []).map((e) => e.id).sort();

// ---------------------------------------------------------------- 1. deletes before upserts
{
  reset();
  const calls: string[] = [];
  store.set(
    `ascend_outbox_${UID}`,
    JSON.stringify({
      // Queued in the order a resist (B) then an undo (A) would land in the map: upsert first.
      'bad_habit_logs:B': { kind: 'upsert', table: 'bad_habit_logs', id: 'B', row: { id: 'B', data: {} }, updatedAt: '2026-11-30T18:50:49Z' },
      'bad_habit_logs:A': { kind: 'delete', table: 'bad_habit_logs', id: 'A' },
      'bad_habit_logs:P': { kind: 'upsert', table: 'bad_habit_logs', id: 'P', row: { id: 'P', data: {} }, updatedAt: '2026-11-30T18:50:49Z' },
    })
  );
  signedIn();
  client.from = (table: string) => {
    let upserted: Array<Record<string, unknown>> = [];
    const query = {
      select: () => query,
      eq: () => query,
      in: (_col: string, values: string[]) => (calls.push(`${table}:delete:${values.join(',')}`), query),
      upsert: (rows: Array<Record<string, unknown>>) => {
        upserted = rows;
        calls.push(`${table}:upsert:${rows.map((r) => r.id).join(',')}`);
        return query;
      },
      update: () => query,
      then: (resolve: (r: unknown) => void) => resolve({ data: upserted.map((r) => ({ id: r.id })), error: null }),
    };
    return query;
  };
  await flushOutbox(UID);
  signedOut();
  assert(calls.length === 2, `one delete and one upsert call (got ${calls.join(' | ')})`);
  assert(calls[0] === 'bad_habit_logs:delete:A', `the undo is sent first (got ${calls[0]})`);
  assert(calls[1] === 'bad_habit_logs:upsert:B,P', `then the new log and the restamp (got ${calls[1]})`);
  assert(Object.keys(JSON.parse(store.get(`ascend_outbox_${UID}`) || '{}')).length === 0, 'the outbox is empty');
  const settle = events.filter((e) => e.type === LEDGER_SETTLE_EVENT);
  assert(settle.length === 1 && (settle[0].detail as { userId: string }).userId === UID, 'a points table flush asks for a settle');

  // A flush of a table that earns no points does not.
  reset();
  store.set(
    `ascend_outbox_${UID}`,
    JSON.stringify({ 'tasks:t1': { kind: 'upsert', table: 'tasks', id: 't1', row: { id: 't1' }, updatedAt: '2026-11-30T18:50:49Z' } })
  );
  signedIn();
  await flushOutbox(UID);
  signedOut();
  assert(!events.some((e) => e.type === LEDGER_SETTLE_EVENT), 'a tasks flush asks for no settle');

  // A failed send asks for nothing (the op waits; the next flush settles).
  reset();
  store.set(`ascend_outbox_${UID}`, JSON.stringify({ 'habits:h1': { kind: 'delete', table: 'habits', id: 'h1' } }));
  signedIn();
  client.from = () => {
    const query = {
      eq: () => query,
      in: () => query,
      update: () => query,
      then: (resolve: (r: unknown) => void) => resolve({ data: null, error: { code: 'PGRST000', message: 'network' } }),
    };
    return query;
  };
  await flushOutbox(UID);
  signedOut();
  assert(!events.some((e) => e.type === LEDGER_SETTLE_EVENT), 'no settle after a failed send');
  assert('habits:h1' in JSON.parse(store.get(`ascend_outbox_${UID}`) || '{}'), 'the failed op still waits');
}

// ---------------------------------------------------------------- 2. today's ledger settle
function serveLedger(rows: Array<Record<string, unknown>> | null, seen?: { like?: string }) {
  client.from = (table: string) => {
    const query = {
      select: () => query,
      eq: () => query,
      like: (_col: string, pattern: string) => {
        if (seen) seen.like = pattern;
        return query;
      },
      then: (resolve: (r: unknown) => void) =>
        resolve(table === 'point_entries' && rows ? { data: rows, error: null } : { data: null, error: { message: 'down' } }),
    };
    return query;
  };
}

{
  reset();
  const doom = entry(`bad_habit_resist_doom_${TODAY}`, 2);
  const phone = entry(`bad_habit_resist_phone_${TODAY}`, 2);
  const porn = entry(`bad_habit_resist_porn_${TODAY}`, 2); // the preview the server never wrote
  const habitToday = entry(`habit_award_wake_${TODAY}`, 2);
  const earlierOrphan = entry(`habit_award_wake_${EARLIER}`, 2, EARLIER); // not on the server: an earlier day stays
  const weekly = entry('weekly_goal_2026-W49', 5);
  const lesson = entry('lesson_award_l1_s2', 3);
  const bonus = entry('reading_bonus_book1', 20);
  // The device dropped Doomscrolling on undo; the server kept it (its live row arrives here).
  const prev = state([phone, porn, habitToday, earlierOrphan, weekly, lesson, bonus]);
  const heldAtStart = dayLedgerIds(prev, TODAY);
  assert(heldAtStart.size === 3 && !heldAtStart.has(weekly.id) && !heldAtStart.has(earlierOrphan.id), 'only day rows of today are held');

  const seen: { like?: string } = {};
  // The server also answers a row of another day that happens to end in the date's digits: ignored.
  const odd = entry(`x${TODAY}`, 9);
  serveLedger([row(doom), row(phone), row(habitToday), row(odd)], seen);
  signedIn();
  const changes = await pullTodayLedger(UID, TODAY);
  signedOut();
  assert(seen.like === `%${TODAY}`, `reads only ids ending in today (got ${seen.like})`);
  assert(changes !== null, 'the read worked');

  const next = applyTodayLedger(prev, changes!, heldAtStart, false, UID);
  const got = ids(next);
  assert(!got.includes(porn.id), 'the preview the server never wrote goes');
  assert(got.includes(doom.id), "the server's kept row comes back");
  assert(!got.includes(odd.id), 'a row without the _<day> suffix is not taken');
  for (const kept of [phone, habitToday, earlierOrphan, weekly, lesson, bonus]) assert(got.includes(kept.id), `${kept.id} stays`);
  const sum = (next.pointsHistory || []).reduce((s, e) => s + e.amount, 0);
  assert(sum === 2 + 2 + 2 + 2 + 5 + 3 + 20, `total = server today + untouched rows (got ${sum})`);
  assert(next.seasonPoints === next.totalPoints, 'season totals recomputed together');

  // Same answer again: nothing changes (no save, no loop).
  serveLedger([row(doom), row(phone), row(habitToday)]);
  signedIn();
  const again = await pullTodayLedger(UID, TODAY);
  signedOut();
  assert(applyTodayLedger(next, again!, dayLedgerIds(next, TODAY), false, UID) === next, 'a settled state is returned as is');
}

{
  // A preview made while the read ran (not held at its start) stays.
  reset();
  const old = entry(`bad_habit_resist_a_${TODAY}`, 2);
  const fresh = entry(`bad_habit_resist_b_${TODAY}`, 1);
  serveLedger([]);
  signedIn();
  const changes = await pullTodayLedger(UID, TODAY);
  signedOut();
  const heldAtStart = dayLedgerIds(state([old]), TODAY);
  const next = applyTodayLedger(state([old, fresh]), changes!, heldAtStart, false, UID);
  assert(!ids(next).includes(old.id), 'the orphan held at the start goes (the server has no row of today)');
  assert(ids(next).includes(fresh.id), 'the newer preview stays');

  // Blocked (a change waits): the server rows are merged, nothing is dropped.
  const live = entry(`habit_award_x_${TODAY}`, 3);
  serveLedger([row(live)]);
  signedIn();
  const blockedChanges = await pullTodayLedger(UID, TODAY);
  signedOut();
  const prev = state([old]);
  const blocked = applyTodayLedger(prev, blockedChanges!, dayLedgerIds(prev, TODAY), true, UID);
  assert(ids(blocked).includes(old.id), 'blocked: nothing is dropped');
  assert(ids(blocked).includes(live.id), "blocked: the server's row is still merged in");

  // A server row deleted on the server leaves the device too.
  reset();
  const gone = entry(`workout_award_${TODAY}`, 4);
  serveLedger([row(gone, true)]);
  signedIn();
  const delChanges = await pullTodayLedger(UID, TODAY);
  signedOut();
  const withGone = state([gone]);
  assert(!ids(applyTodayLedger(withGone, delChanges!, dayLedgerIds(withGone, TODAY), false, UID)).includes(gone.id), 'a deleted row goes');
}

{
  // A failed read, or another account signed in: null, nothing changes.
  reset();
  serveLedger(null);
  signedIn();
  assert((await pullTodayLedger(UID, TODAY)) === null, 'a failed read returns null');
  signedOut();
  serveLedger([]);
  client.auth.getSession = async () => ({ data: { session: { user: { id: 'other' } } } });
  assert((await pullTodayLedger(UID, TODAY)) === null, 'another account: null');
  signedOut();
  // Low-data account: an empty server ledger with no local rows of today changes nothing.
  serveLedger([]);
  signedIn();
  const empty = await pullTodayLedger(UID, TODAY);
  signedOut();
  const lone = state([entry(`habit_award_h_${EARLIER}`, 1, EARLIER)]);
  assert(applyTodayLedger(lone, empty!, dayLedgerIds(lone, TODAY), false, UID) === lone, 'an earlier-day-only account is untouched');
}

// ---------------------------------------------------------------- 3. what holds a settle
{
  reset();
  assert(!ledgerSettleBlocked(UID, TODAY), 'nothing waiting: settle');
  store.set(`ascend_outbox_${UID}`, JSON.stringify({ 'habits:h1': { kind: 'delete', table: 'habits', id: 'h1' } }));
  assert(ledgerSettleBlocked(UID, TODAY), 'a waiting op holds it');
  reset();
  markDirty(UID);
  assert(ledgerSettleBlocked(UID, TODAY), 'an unsaved change holds it');
  reset();
  const nav = globalThis.navigator as unknown as { onLine?: boolean };
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { ...nav, onLine: false }, configurable: true });
  assert(ledgerSettleBlocked(UID, TODAY), 'offline holds it');
  if (had) Object.defineProperty(globalThis, 'navigator', had);
  assert(!ledgerSettleBlocked(UID, TODAY), 'back online: settle');
}

console.log('ledgerSettle: all passed');
