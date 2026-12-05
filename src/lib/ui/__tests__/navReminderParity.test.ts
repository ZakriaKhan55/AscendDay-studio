// The 20:00 reminder (ascend_send_daily_reminder, supabase/migrations/20261205160000_daily_reminder_weekly_habits_due_rule.sql)
// lists exactly the pages whose nav circle is open (Zakria 2026-12-05). The shared cases
// (fixtures/navReminderParity.json) are database rows; here they are loaded the way the app loads
// them (each synced collection's fromRow and write, then sanitizeLoadedState) and getNavStatuses must
// mark exactly `views` pending or risk. The PGlite check runs the SQL function on the same rows and
// compares payload.views and payload.missing, so both copies agree on every case. A case with `on`
// (a weekday name) runs on the first day from today with that weekday, on the clock the app reads
// (trustedNow, the device clock in local mode), so weekly habits are checked on Sunday and on other days.
import type { AppState, Habit } from '@/types';
import { DEFAULT_STATE } from '@/types';
import fixtures from './fixtures/navReminderParity.json';
import { SYNCED_COLLECTIONS, withItems } from '../../sync/syncedCollections';
import { sanitizeLoadedState } from '../../store/loadedState';
import { addDays, periodKey, todayKey, weekKey } from '../../time/dates';
import { getDayOfWeekName } from '../../timeTracker/timeTracker';
import { trustedNow } from '../../time/clock';
import { NAV_GROUPS } from '@/components/nav/navConfig';
import { getNavStatuses } from '../navStatus';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}

const realNow = trustedNow();
// eslint-disable-next-line no-restricted-syntax -- the test moves the device clock trustedNow reads
const deviceNow = Date.now;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// The case's day; reset for every case (see the loop).
let now = realNow;
let today = todayKey(now);
const dayAt = (n: number) => addDays(today, n);
const dateOf = (n: number) => {
  const [y, m, d] = dayAt(n).split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0);
};

/** The first local day from today (today included) that is `weekday`, at the same wall time as now. */
function caseNow(weekday: string | undefined): Date {
  if (weekday === undefined) return realNow;
  const target = WEEKDAYS.indexOf(weekday);
  assert(target >= 0, `unknown weekday ${weekday}`);
  const shift = (target - realNow.getDay() + 7) % 7;
  return new Date(realNow.getFullYear(), realNow.getMonth(), realNow.getDate() + shift, realNow.getHours(), realNow.getMinutes(), realNow.getSeconds());
}

/** Resolves the fixture tokens (see _about in the JSON) on this device's clock and zone. */
function token(value: string): string {
  let m = value.match(/^@D(-?\d+)$/);
  if (m) return dayAt(Number(m[1]));
  m = value.match(/^@W(-?\d+)$/);
  if (m) return weekKey(dateOf(Number(m[1]) * 7));
  m = value.match(/^@(DOW|dow)(-?\d+)$/);
  if (m) {
    const name = getDayOfWeekName(dayAt(Number(m[2])));
    return m[1] === 'dow' ? name.toLowerCase() : name;
  }
  m = value.match(/^@T(-?\d+) (\d{2}):(\d{2})$/);
  if (m) {
    const [y, mo, d] = dayAt(Number(m[1])).split('-').map(Number);
    return new Date(y, mo - 1, d, Number(m[2]), Number(m[3])).toISOString();
  }
  return value;
}
function resolve(value: unknown): unknown {
  if (typeof value === 'string') return token(value);
  if (Array.isArray(value)) return value.map(resolve);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [token(k), resolve(v)]));
  }
  return value;
}

type Row = Record<string, unknown> & { deleted?: boolean };
const NAV_ORDER = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.id));
const isHabitDone = (habit: Habit) => habit.completions?.[periodKey(habit.frequency, now)]?.done === true;

type Case = (typeof fixtures.cases)[number] & { on?: string };

/** The case's rows loaded the way the app loads them, and the nav statuses on the case's day. */
function loadCase(c: Case) {
  const tables = resolve(c.tables) as Record<string, Row[]>;
  const known = new Set(SYNCED_COLLECTIONS.map((col) => col.table));
  for (const table of Object.keys(tables)) assert(known.has(table), `${c.name}: unknown table ${table}`);

  let state: AppState = { ...DEFAULT_STATE };
  for (const col of SYNCED_COLLECTIONS) {
    const rows = tables[col.table];
    if (!rows) continue;
    // Pull never hands deleted rows to the state.
    const live = rows.filter((r) => !r.deleted).map((r) => col.fromRow({ created_at: now.toISOString(), ...r }));
    state = withItems(col, state, live);
  }
  state = sanitizeLoadedState(state, null);

  return getNavStatuses(state, isHabitDone, now);
}

let checked = 0;
const onDays = new Set<number>();
for (const c of fixtures.cases as Case[]) {
  now = caseNow(c.on);
  today = todayKey(now);
  onDays.add(now.getDay());
  const fixed = now.getTime();
  // Moved only while this case loads (synchronous): vite-node's own timers read the same clock.
  Date.now = () => fixed;
  let statuses: ReturnType<typeof getNavStatuses>;
  try {
    assert(todayKey(trustedNow()) === today, `${c.name}: the app clock reads the case day`);
    statuses = loadCase(c);
  } finally {
    Date.now = deviceNow;
  }
  const open = NAV_ORDER.filter((view) => {
    const tone = statuses[view]?.tone;
    return tone === 'pending' || tone === 'risk';
  });
  assert(
    JSON.stringify(open) === JSON.stringify(c.views),
    `${c.name}: nav open ${JSON.stringify(open)}, want ${JSON.stringify(c.views)}`
  );
  checked++;
}

assert(onDays.has(0) && onDays.size > 1, 'cases run on a Sunday and on other days');

assert(checked === fixtures.cases.length && checked > 0, 'every case ran');
console.log(`navReminderParity: ${checked} cases match the nav status`);
