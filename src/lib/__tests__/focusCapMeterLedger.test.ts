// Focus hero (views/PrefrontalCortex.tsx): the ring and the cap meter (capStatus 'pfc' via
// CapMeterConnected) both read today's focus points from the ledger (focusAwards.focusPointsOnDay),
// audit 2026-12-02 D. Before, the meter summed today's logs' pointsAwarded, so a session crossing
// midnight (its points split over both days, all on its end-day log) or a late yesterday session
// made the two disagree.
// Mutation proof: with the old meter (sum of today's focusLogs pointsAwarded), the midnight check
// reads 10 instead of the ledger's 4 and fails.
import type { AppState, FocusSessionLog, PointsEntry } from '@/types';
import { getCapStatus } from '../points/capStatus';
import { focusAwardId, focusPointsOnDay } from '../points/focusAwards';
import { addDays, todayKey } from '../time/dates';
import { trustedNow } from '../time/clock';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const eq = (got: unknown, want: unknown, msg: string) => assert(got === want, `${msg}: got ${String(got)}, expected ${String(want)}`);

const now = trustedNow();
const today = todayKey(now);
const yesterday = addDays(today, -1);
const row = (day: string, amount: number): PointsEntry =>
  ({ id: focusAwardId(day), amount, source: 'focus', reason: 'Focus', timestamp: `${day}T12:00:00.000Z`, metadata: { date: day } }) as unknown as PointsEntry;
const log = (id: string, date: string, pointsAwarded: number): FocusSessionLog =>
  ({ id, date, durationMinutes: 60, pointsAwarded, createdAt: '' }) as unknown as FocusSessionLog;

const base = { workouts: [], readingLogs: [], skillLogs: [], badHabitLogs: [], habits: [], journalEntries: [] };

// A 23:30–00:30 session: its log sits on today with all 10 points, the ledger splits 6 + 4.
const midnight = {
  ...base,
  focusLogs: [log('f1', today, 10)],
  pointsHistory: [row(yesterday, 6), row(today, 4)],
} as unknown as AppState;
const ring = focusPointsOnDay(midnight.pointsHistory, today);
eq(ring, 4, 'ring: today\'s ledger row');
eq(getCapStatus(midnight, 'pfc', now).earned, ring, 'cap meter = ring for a midnight-crossing session');
eq(getCapStatus(midnight, 'pfc', now).remaining, 6, 'cap meter remaining from the ledger');

// A late yesterday session whose gain was written on its log: today's meter does not take it.
const late = {
  ...base,
  focusLogs: [log('f2', today, 0), log('f3', yesterday, 10)],
  pointsHistory: [row(yesterday, 10)],
} as unknown as AppState;
eq(getCapStatus(late, 'pfc', now).earned, focusPointsOnDay(late.pointsHistory, today), 'cap meter = ring (0) on a day with no row');
eq(getCapStatus(late, 'pfc', now).earned, 0, 'no ledger row today: 0');

// Normal day and full cap.
const full = { ...base, focusLogs: [log('f4', today, 10)], pointsHistory: [row(today, 10)] } as unknown as AppState;
eq(getCapStatus(full, 'pfc', now).earned, 10, 'full day');
assert(getCapStatus(full, 'pfc', now).isCapped, 'capped at the daily cap');

// No ledger yet (older state shape): 0, never NaN.
const empty = { ...base, focusLogs: [] } as unknown as AppState;
eq(getCapStatus(empty, 'pfc', now).earned, 0, 'no pointsHistory: 0');

// Every other cap reads the ledger too since audit 2026-12-05 F4 (capMeterLedger.test.ts): a log
// stamp with no ledger row counts nothing.
const reading = { ...base, focusLogs: [], readingLogs: [{ id: 'r', date: today, pointsAwarded: 7 }], pointsHistory: [] } as unknown as AppState;
eq(getCapStatus(reading, 'reading', now).earned, 0, 'reading cap from the ledger, not its log stamp');

console.log('focusCapMeterLedger: all checks passed');
