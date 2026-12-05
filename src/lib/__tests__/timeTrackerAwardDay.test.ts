// Time Tracker grace window (2026-12-05): a NEW award row for yesterday, made between local midnight
// and 02:00, is stamped at yesterday's last millisecond, not now (mirror of
// supabase/migrations/20261205122000_time_tracker_late_award_in_its_day.sql). Today's row is still
// stamped now, and an existing row keeps its own time.
import type { TimeTrackerBlock } from '@/types';
import { computeTimeTrackerAward } from '../points/timeTrackerAwards';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const eq = (a: unknown, b: unknown, msg: string) => assert(Object.is(a, b), `${msg} (got ${String(a)}, want ${String(b)})`);

const blocks = (done: number, total: number): TimeTrackerBlock[] =>
  Array.from({ length: total }, (_, i) => ({ id: `b${i}`, startTime: '09:00', endTime: '10:00', activityId: 'a', completed: i < done } as TimeTrackerBlock));

const YESTERDAY = '2026-12-04';
const TODAY = '2026-12-05';
const TODAY_START = new Date(`${TODAY}T00:00:00`).getTime();
const AT_0130 = TODAY_START + 90 * 60_000;
const YESTERDAY_LAST = new Date(TODAY_START - 1).toISOString();

const late = computeTimeTrackerAward(blocks(3, 5), YESTERDAY, AT_0130)!;
eq(late.amount, 3, 'yesterday: 60% = 3');
eq(late.timestamp, YESTERDAY_LAST, 'new row for yesterday: stamped at its last millisecond');
eq(late.metadata?.date, YESTERDAY, 'metadata keeps the day');

const today = computeTimeTrackerAward(blocks(3, 5), TODAY, AT_0130)!;
eq(today.timestamp, new Date(AT_0130).toISOString(), "today's new row: stamped now");

const kept = computeTimeTrackerAward(blocks(5, 5), YESTERDAY, AT_0130 + 60_000, { ...late, timestamp: '2026-12-04T15:00:00.000Z' })!;
eq(kept.amount, 5, 'rise to 80%+ = 5');
eq(kept.timestamp, '2026-12-04T15:00:00.000Z', 'existing row keeps its time');

console.log('timeTrackerAwardDay: ok');
