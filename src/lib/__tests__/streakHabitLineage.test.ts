// The published habit streak (calculateUnifiedStreak, feeds profiles.stats): one lineage per habit
// id, ledger rows matched by source and metadata.habitId. Audit knowledge/full-audit-2026-12-05/
// lib-core.md L9: lineages were keyed by name (two habits named alike joined their days) and ledger
// rows were matched by their reason text.
//   S1 two habits with one name, days 11-09/11-10 and 11-08: the streak is 2, not 3.
//   S2 a ledger row 'habit_completed' with the habit's id adds its day; a row whose reason only
//      reads "Habit completed: …" (another source, no id) adds nothing.
import { DEFAULT_STATE, type AppState } from '@/types';
import { calculateUnifiedStreak } from '../time/streakLogic';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const habit = (id: string, days: string[]) =>
  ({ id, name: 'Read', frequency: 'daily', completions: Object.fromEntries(days.map((d) => [d, { done: true }])) }) as unknown as AppState['habits'][number];
const entry = (id: string, source: string, day: string, habitId?: string) =>
  ({
    id, amount: 10, source, reason: 'Habit completed: Read', timestamp: `${day}T12:00:00.000Z`,
    metadata: { ...(habitId ? { habitId } : {}), habitName: 'Read', periodKey: day },
  }) as unknown as AppState['pointsHistory'][number];
const today = '2026-11-10';

// S1
const twoSameName = { ...DEFAULT_STATE, habits: [habit('a', ['2026-11-09', today]), habit('b', ['2026-11-08'])] } as AppState;
const s1 = calculateUnifiedStreak(twoSameName, today).currentStreakDays;
assert(s1 === 2, `S1: same-name habits keep their own days (got ${s1})`);
console.log('  ok  S1 one lineage per habit id');

// S2
const withLedger = {
  ...twoSameName,
  pointsHistory: [entry('e1', 'habit_completed', '2026-11-08', 'a'), entry('e2', 'manual', '2026-11-07')],
} as AppState;
const s2 = calculateUnifiedStreak(withLedger, today).currentStreakDays;
assert(s2 === 3, `S2: the habit's ledger day counts, a reason-only row does not (got ${s2})`);
console.log('  ok  S2 ledger rows by source and habit id, not by reason text');
