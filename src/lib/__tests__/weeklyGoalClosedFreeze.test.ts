// Weekly goals "Last 8 weeks" + past-week rows (audit 2026-12-02, E): a closed week's linked goal
// keeps what its logs reached (closedCurrent, written by freezeClosedWeeklyGoals inside
// reconcileLinkedWeeklyGoals), so a log deleted or cleared later can't sink the week's bar.
// It only rises (late logs from another device), never touches flags or points, and a second run
// changes nothing (no write loop). sanitizeLoadedState keeps the field.
// Mutation proofs: (1) without the freeze call in reconcileLinkedWeeklyGoals, closedCurrent stays
// unset and the "after delete" checks read 17% instead of 50%; (2) without the closedCurrent branch
// in recordedProgress, the same checks fail.
import type { AppState, Skill, SkillSessionLog, WeeklyGoal, WeeklyGoalItem, PointsEntry } from '@/types';
import { freezeClosedWeeklyGoals, reconcileLinkedWeeklyGoals } from '../points/weeklyGoalPoints';
import { computeLinkedGoalProgress } from '../items/linkedGoalMetrics';
import { recordedProgress } from '../../components/weekly/weekMeta';
import { getWeekDates, offsetWeekKey, weekKey } from '../time/dates';
import { trustedNow } from '../time/clock';
import { sanitizeLoadedState } from '../store/loadedState';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const eq = (got: unknown, want: unknown, msg: string) => assert(got === want, `${msg}: got ${String(got)}, expected ${String(want)}`);

const now = trustedNow();
const currentKey = weekKey(now);
const pastKey = offsetWeekKey(currentKey, -2);
const pastDays = getWeekDates(pastKey).dateStrings;
const created = new Date(getWeekDates(pastKey).start.getTime() - 86400000).toISOString();

const skill = { id: 'sk', name: 'Guitar', level: 'beginner', createdAt: created } as unknown as Skill;
const log = (id: string, day: string, mins: number): SkillSessionLog =>
  ({ id, skillId: 'sk', date: day, durationMinutes: mins, pointsAwarded: 0, createdAt: `${day}T10:00:00.000Z` }) as unknown as SkillSessionLog;
const goal = (id: string, extra: Partial<WeeklyGoalItem> = {}): WeeklyGoalItem => ({
  id,
  title: id,
  priority: 'medium',
  linkedModule: 'skill',
  linkedItemId: 'sk',
  linkedMetricKey: 'minutes_practiced',
  targetValue: 600,
  completed: false,
  createdAt: created,
  updatedAt: created,
  ...extra,
});
const ticked = goal('ticked', { targetValue: 100, completed: true, done: true, completedAt: `${pastDays[1]}T10:00:00.000Z` });
const manual: WeeklyGoalItem = { id: 'manual', title: 'manual', priority: 'low', linkedModule: 'none', manualProgress: 2, targetValue: 4, completed: false, createdAt: created };
const pointsRow = { id: `weekly_goal_${pastKey}`, amount: 5, source: 'weekly_goal_achieved', reason: '', timestamp: `${pastDays[1]}T10:00:00.000Z`, metadata: { weekKey: pastKey } } as unknown as PointsEntry;

const docs: WeeklyGoal[] = [
  { id: pastKey, weekKey: pastKey, goals: [goal('partial'), ticked, manual, goal('archived', { archived: true })], createdAt: created },
  { id: currentKey, weekKey: currentKey, goals: [goal('current', { createdAt: now.toISOString(), updatedAt: now.toISOString() })], createdAt: created },
];
const base = {
  skills: [skill],
  skillLogs: [log('a', pastDays[0], 200), log('b', pastDays[2], 100)],
  weeklyGoals: docs,
  pointsHistory: [pointsRow],
  deletedEntityIds: [],
  habits: [],
  workouts: [],
  readingLogs: [],
  libraryBooks: [],
} as unknown as AppState;

const pastGoal = (s: AppState, id: string) => s.weeklyGoals.find((w) => w.weekKey === pastKey)!.goals.find((g) => g.id === id)!;
const shown = (s: AppState, id: string) => recordedProgress(pastGoal(s, id), computeLinkedGoalProgress(pastGoal(s, id), s, pastDays), true);
// The trend bar for the week: average of each goal's shown percent (WeeklyGoalsView weekTrend).
const trend = (s: AppState) => {
  const goals = s.weeklyGoals.find((w) => w.weekKey === pastKey)!.goals.filter((g) => !g.archived);
  return Math.round(goals.reduce((sum, g) => sum + recordedProgress(g, computeLinkedGoalProgress(g, s, pastDays), true).percent, 0) / goals.length);
};

// 1. First run after the week closed: the partial goal is frozen at 300 and stamped.
const frozen = reconcileLinkedWeeklyGoals(base, now);
eq(pastGoal(frozen, 'partial').closedCurrent, 300, 'partial linked goal frozen at its week total');
eq(pastGoal(frozen, 'partial').updatedAt, now.toISOString(), 'freeze stamps updatedAt (goal-by-goal merge)');
assert(pastGoal(frozen, 'ticked') === pastGoal(base, 'ticked'), 'ticked goal untouched');
assert(pastGoal(frozen, 'manual') === pastGoal(base, 'manual'), 'manual goal untouched');
eq(pastGoal(frozen, 'archived').closedCurrent, undefined, 'archived goal untouched');
eq(frozen.weeklyGoals.find((w) => w.weekKey === currentKey)!.goals[0].closedCurrent, undefined, 'current week never frozen');
assert(Array.isArray(frozen.weeklyGoals.find((w) => w.weekKey === pastKey)!.deletedGoalIds), 'changed doc carries deletedGoalIds (server merges goal by goal)');
// Flags and points never move.
eq(pastGoal(frozen, 'partial').completed, false, 'flag unchanged');
eq(pastGoal(frozen, 'partial').completedAt, undefined, 'completion time unchanged');
assert(frozen.pointsHistory === base.pointsHistory, 'points ledger untouched');
eq(shown(frozen, 'partial').percent, 50, 'row reads 50% (300/600)');
const trendBefore = trend(frozen);

// 2. No loop: a second run with nothing new returns the same state.
assert(reconcileLinkedWeeklyGoals(frozen, now) === frozen, 'second run changes nothing');
assert(freezeClosedWeeklyGoals(frozen, now) === frozen, 'freeze alone changes nothing');

// 3. A log of that week deleted later: the row and the trend bar stay.
const afterDelete = reconcileLinkedWeeklyGoals({ ...frozen, skillLogs: frozen.skillLogs.filter((l) => l.id !== 'a') }, now);
eq(pastGoal(afterDelete, 'partial').closedCurrent, 300, 'delete never lowers closedCurrent');
eq(shown(afterDelete, 'partial').current, 300, 'after delete: row still shows 300');
eq(shown(afterDelete, 'partial').percent, 50, 'after delete: row still 50%');
eq(trend(afterDelete), trendBefore, 'after delete: Last 8 weeks bar unchanged');
// All logs cleared: still 50%.
const cleared = reconcileLinkedWeeklyGoals({ ...frozen, skillLogs: [] }, now);
eq(shown(cleared, 'partial').percent, 50, 'all logs cleared: row still 50%');

// 4. Late logs of that week (another device): it rises, once.
const late = reconcileLinkedWeeklyGoals({ ...frozen, skillLogs: [...frozen.skillLogs, log('c', pastDays[4], 250)] }, now);
eq(pastGoal(late, 'partial').closedCurrent, 550, 'late log raises closedCurrent');
eq(shown(late, 'partial').percent, 92, '550/600 = 92%');
assert(freezeClosedWeeklyGoals(late, now) === late, 'no further write after the raise');

// 5. Ticked past goal still reads complete; live above the frozen value wins.
eq(shown(frozen, 'ticked').percent, 100, 'ticked past goal reads 100%');
const live = { ...late, weeklyGoals: late.weeklyGoals.map((w) => (w.weekKey === pastKey ? { ...w, goals: w.goals.map((g) => (g.id === 'partial' ? { ...g, closedCurrent: 10 } : g)) } : w)) };
eq(recordedProgress(pastGoal(live, 'partial'), computeLinkedGoalProgress(pastGoal(live, 'partial'), live, pastDays), true).current, 550, 'live total above closedCurrent is shown');
// The current week ignores closedCurrent.
eq(recordedProgress({ ...goal('x'), closedCurrent: 500 }, computeLinkedGoalProgress(goal('x'), base, getWeekDates(currentKey).dateStrings), false).current, 0, 'current week shows live progress only');
// Never exceeds 100 / never 100 early.
eq(recordedProgress({ ...goal('y'), closedCurrent: 599 }, computeLinkedGoalProgress(goal('y'), { ...base, skillLogs: [] }, pastDays), true).percent, 99, '599/600 reads 99%');

// 6. The load projection keeps the field (and drops junk).
const loaded = sanitizeLoadedState({ ...frozen } as Partial<AppState>, null);
eq(loaded.weeklyGoals.find((w) => w.weekKey === pastKey)!.goals.find((g) => g.id === 'partial')!.closedCurrent, 300, 'sanitizeLoadedState keeps closedCurrent');
// (No logs here: the load path also runs the freeze, which would set it again from logs.)
const junk = sanitizeLoadedState({ ...frozen, skillLogs: [], weeklyGoals: [{ ...docs[0], goals: [{ ...goal('j'), closedCurrent: 'x' as unknown as number }] }] } as Partial<AppState>, null);
eq(junk.weeklyGoals.find((w) => w.weekKey === pastKey)!.goals[0].closedCurrent, undefined, 'non-number closedCurrent dropped');

console.log('weeklyGoalClosedFreeze: all checks passed');
(globalThis as unknown as { process: { exit: (code: number) => never } }).process.exit(0);
