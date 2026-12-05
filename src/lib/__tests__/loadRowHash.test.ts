// Loading an account records this tab's row versions from the rows as read, then shows
// sanitizeLoadedState's copy (store.ts loadAccount). A field sanitize changes on a row the app
// wrote would differ from both, get no edit time, and be uploaded as an edit made now. So for rows
// shaped as the current app writes them, toRow(sanitize(row)) must hash like toRow(row), per
// collection (lib-core watch item, 2026-12-05). Found: weekly goals lost their `done` flag, which
// the app still writes beside `completed`.
import { DEFAULT_STATE, type AppState } from '@/types';
import { SYNCED_COLLECTIONS, itemsOf, rowIdOf, withItems } from '../sync/syncedCollections';
import { hashRow } from '../sync/rowHash';
import { sanitizeLoadedState } from '../store/loadedState';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}

const T = '2026-11-08T15:05:00.000Z';
const ITEMS: Partial<Record<keyof AppState, unknown[]>> = {
  weeklyGoals: [
    {
      id: 'wg1',
      weekKey: '2026-W45',
      createdAt: T,
      reflections: [{ id: 'r1', content: 'Good week', createdAt: T, pointsAwarded: false }],
      deletedGoalIds: [],
      goals: [
        { id: 'g1', title: 'Redesign', priority: 'high', linkedModule: 'none', targetDescription: '', targetValue: 1, unit: 'times', manualProgress: 1, completed: true, done: true, completedAt: T, archived: false, carryOverDismissed: false, createdAt: T, updatedAt: T },
        { id: 'g2', title: 'Push-ups', priority: 'medium', linkedModule: 'exercise', linkedItemId: 'Push-ups', linkedMetricKey: 'reps_logged', targetDescription: '', targetValue: 1000, manualProgress: 0, completed: false, done: false, archived: false, carryOverDismissed: false, createdAt: T, updatedAt: T },
        { id: 'g3', title: 'Read', priority: 'low', linkedModule: 'none', targetDescription: '', completed: false, archived: false, carryOverDismissed: false, createdAt: T },
      ],
    },
  ],
  libraryBooks: [
    { id: 'b1', unit: 'pages', title: 'Atomic Habits', author: 'James Clear', status: 'completed', addedAt: T, category: 'Habits', isCustom: false, isCurated: true, startedAt: T, updatedAt: T, isFinished: true, totalPages: 260, completedAt: T, currentPage: 260, dateStarted: T, totalAmount: 260, currentAmount: 260, curatedBookId: 'curated-atomic-habits', pointsAwarded: 0 },
  ],
  habits: [
    { id: 'h1', name: 'Morning walk', points: 1, category: 'Physical Health', isPreset: true, createdAt: T, frequency: 'daily', updatedAt: T, completions: { '2026-11-08': { done: true, updatedAt: T, pointsAwarded: 0 } }, missedPeriods: [], createdAtPeriod: '2026-11-08', consecutiveMisses: 0 },
  ],
};

let state = { ...DEFAULT_STATE } as AppState;
for (const collection of SYNCED_COLLECTIONS) {
  const items = ITEMS[collection.stateKey];
  if (items) state = withItems(collection, state, items);
}
const sanitized = sanitizeLoadedState(state, null);

let checked = 0;
for (const collection of SYNCED_COLLECTIONS) {
  if (!ITEMS[collection.stateKey]) continue;
  const after = new Map(itemsOf(collection, sanitized).map((item) => [rowIdOf(collection, item), item]));
  for (const item of itemsOf(collection, state)) {
    const kept = after.get(rowIdOf(collection, item));
    assert(Boolean(kept), `${collection.table}: ${rowIdOf(collection, item)} kept`);
    const before = hashRow(collection.toRow(item as never));
    const now = hashRow(collection.toRow(kept as never));
    assert(before === now, `${collection.table}: ${rowIdOf(collection, item)} hashes the same after sanitize\n  ${JSON.stringify(collection.toRow(item as never))}\n  ${JSON.stringify(collection.toRow(kept as never))}`);
    checked++;
  }
}
assert(checked === 3, `three rows checked (${checked})`);

// A legacy goal whose done disagrees with completed is normalised to completed (one honest change).
{
  const odd = { ...(ITEMS.weeklyGoals![0] as Record<string, unknown>), goals: [{ id: 'g9', title: 'Odd', priority: 'low', completed: false, done: true, createdAt: T }] };
  const goal = sanitizeLoadedState({ ...DEFAULT_STATE, weeklyGoals: [odd] } as unknown as AppState, null).weeklyGoals[0].goals[0];
  assert(goal.completed === false && goal.done === false, 'done follows completed');
}

console.log('loadRowHash: all passed');
