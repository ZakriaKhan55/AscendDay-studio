// Cap meters (capStatus.getCapStatus) read today's points from the ledger, the rows the awarder writes,
// not the pointsAwarded stamps on logs (audit 2026-12-05 F4). Each device stamps its logs from its own
// preview, so two devices logging the same module on one day could show 20/10; the ledger holds the
// server's one capped row.
// Mutation proof: with the old meters (sum of today's log stamps) the exercise check reads 20, resists 4 and the journal slot 1, and they fail.
import type { AppState, PointsEntry } from '@/types';
import { getCapStatus, type CapId } from '../points/capStatus';
import { workoutAwardId } from '../points/workoutAwards';
import { readingAwardId } from '../points/readingAwards';
import { skillAwardId } from '../points/skillAwards';
import { journalAwardId } from '../points/journalAwards';
import { badHabitOccurredId, badHabitResistId } from '../points/badHabitAwards';
import { addDays, todayKey } from '../time/dates';
import { trustedNow } from '../time/clock';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const eq = (got: unknown, want: unknown, msg: string) => assert(got === want, `${msg}: got ${String(got)}, expected ${String(want)}`);

const now = trustedNow();
const today = todayKey(now);
const yesterday = addDays(today, -1);
const row = (id: string, amount: number, source: string, metadata: Record<string, unknown> = {}): PointsEntry =>
  ({ id, amount, source, reason: source, timestamp: `${today}T12:00:00.000Z`, metadata }) as unknown as PointsEntry;

// Two devices each stamped 10 on their own workout, reading and skill logs; the ledger holds 10 each.
const stamped = (id: string) => ({ id, date: today, pointsAwarded: 10 });
const state = {
  workouts: [stamped('w1'), stamped('w2')],
  readingLogs: [stamped('r1'), stamped('r2')],
  skillLogs: [stamped('s1'), stamped('s2')],
  focusLogs: [],
  badHabitLogs: [
    { id: 'b1', date: today, status: 'resisted', pointsAwardedOrDeducted: 2 },
    { id: 'b2', date: today, status: 'resisted', pointsAwardedOrDeducted: 2 },
  ],
  habits: [],
  journalEntries: [{ id: 'j1', date: today, pointsAwarded: true }],
  pointsHistory: [
    row(workoutAwardId(today), 10, 'exercise'),
    row(workoutAwardId(yesterday), 10, 'exercise'),
    row(readingAwardId(today), 10, 'reading'),
    row(skillAwardId(today), 10, 'skill'),
    row(badHabitResistId('bh', today), 2, 'bad_habit_resisted', { date: today }),
    row(badHabitOccurredId('bh2', today), -3, 'bad_habit_occurred', { date: today }),
    row(`habit_award_h1_${today}`, 2, 'habit_completed', { periodKey: today }),
    row(`habit_award_h1_${yesterday}`, 2, 'habit_completed', { periodKey: yesterday }),
  ],
} as unknown as AppState;

const earned = (capId: CapId, s: AppState = state) => getCapStatus(s, capId, now).earned;
eq(earned('exercise'), 10, 'exercise: the ledger row, not two devices\' stamps (20)');
eq(earned('reading'), 10, 'reading: the ledger row');
eq(earned('skills'), 10, 'skills: the ledger row');
eq(earned('badHabitsResisted'), 2, 'resists: resist rows only (a slip does not give room back)');
eq(earned('presetHabits'), 2, 'habits: today\'s habit award rows (habits hold no stamps here)');
eq(getCapStatus(state, 'exercise', now).isCapped, true, 'exercise capped');
eq(getCapStatus(state, 'badHabitsResisted', now).remaining, 4, 'resists: 6 cap - 2');

// Journal: a stamped entry with no ledger row (the server gave nothing) earns no slot.
const journal = getCapStatus(state, 'journal', now);
eq(`${journal.earned}/${journal.slotsUsed}`, '0/0', 'journal: no row, no slot');
const withJournal = { ...state, pointsHistory: [...state.pointsHistory, row(journalAwardId(today), 2, 'journal')] } as AppState;
const filled = getCapStatus(withJournal, 'journal', now);
eq(`${filled.earned}/${filled.slotsUsed}/${filled.isCapped}`, '2/1/true', 'journal: the row fills the slot');

// A reading award carried only by a unit switch (no log stamp) still counts.
eq(earned('reading', { ...state, readingLogs: [] } as AppState), 10, 'reading: an award with no log stamp');

console.log('capMeterLedger: all passed');
