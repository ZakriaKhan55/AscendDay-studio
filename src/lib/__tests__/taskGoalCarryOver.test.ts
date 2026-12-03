// Task goal auto carry-over (rules v2, Zakria 2026-12-03 rule 4; lib/items/weeklyGoalCarryOver.ts):
//   C1  last week's task goal whose task is open carries into this week ONCE: task goal again (same
//       title, priority, link fields), unticked, progress 0, carriedOverFrom* set, deterministic id;
//       the old week keeps its unticked goal; its frozen value (closedCurrent) does not travel
//   C2  idempotent: a second run (and a later minute) changes nothing
//   C3  not carried: finished task (ticked goal or task completed), deleted task, dismissed goal,
//       archived goal, a goal already following the task this week or NEXT week (older data)
//   C4  a carried goal deleted (tombstone / deletedGoalIds / source dismissed) or unlinked later
//       never comes back
//   C5  skipped weeks: a goal from 3 weeks ago (app not opened since) goes straight into this
//       week only; the weeks between stay empty; per task only the latest week's goal is used
//   C6  two devices carrying at different moments write the SAME goal id; merging their states
//       (client mergeWeeklyGoals, goal by goal) leaves one goal
//   C7  a carried goal is a normal goal for points: once its task is done this week it ticks and
//       takes a first-3 slot (client mirror of ascend_recompute_weekly_goal_awards)
//   C8  manual carry (Unfinished goals card) shares the copy: closedCurrent and the dismiss flag stay
//       on the old goal
//   C9  the store's gate (taskCarryAllowed): signed in = server data applied + hydrated + same account
//       + a full pull started after this week began + online; each missing one blocks; guest = auth
//       check settled
// Mutation proofs: see knowledge/mode-b-task-goal-rules-v2-2026-12-03.md (each reverted).
import type { AppState, Task, WeeklyGoal, WeeklyGoalItem } from '@/types';
import { DEFAULT_STATE } from '@/types';
import { carryGoalIntoWeek, carryOverTaskGoals, taskCarryAllowed, taskCarryGoalId } from '../items/weeklyGoalCarryOver';
import { reconcileLinkedWeeklyGoals } from '../points/weeklyGoalPoints';
import { mergeAppState } from '../store/stateMerger';
import { calculateWeeklyGoalsPoints, getCountedWeeklyGoals } from '../points/pointsConfig';
import { weeklyScoringGoals } from '../points/weeklyAwards';
import { offsetWeekKey, weekKey } from '../time/dates';
import { trustedNow } from '../time/clock';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const eq = (got: unknown, want: unknown, msg: string) =>
  assert(JSON.stringify(got) === JSON.stringify(want), `${msg}: got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);

const now = trustedNow();
const cur = weekKey(now);
const next = offsetWeekKey(cur, 1);
const last = offsetWeekKey(cur, -1);
const threeAgo = offsetWeekKey(cur, -3);
const longAgo = new Date(now.getTime() - 40 * 86400_000).toISOString();

const task = (id: string, extra: Partial<Task> = {}): Task =>
  ({ id, title: `Task ${id}`, priority: 'medium', subtasks: [], completed: false, createdAt: longAgo, updatedAt: longAgo, ...extra }) as Task;
const taskGoal = (id: string, taskId: string, extra: Partial<WeeklyGoalItem> = {}): WeeklyGoalItem =>
  ({
    id, title: `Goal ${id}`, targetDescription: '', priority: 'high', linkedModule: 'task', linkedItemId: taskId, linkedMetricKey: 'task_progress',
    targetValue: 1, manualProgress: 0, completed: false, done: false, createdAt: longAgo, updatedAt: longAgo, closedCurrent: 0, ...extra,
  }) as WeeklyGoalItem;
const week = (key: string, goals: WeeklyGoalItem[], extra: Partial<WeeklyGoal> = {}): WeeklyGoal =>
  ({ id: `doc-${key}`, weekKey: key, goals, reflections: [], deletedGoalIds: [], createdAt: longAgo, ...extra }) as WeeklyGoal;
const stateOf = (tasks: Task[], weeks: WeeklyGoal[], extra: Partial<AppState> = {}): AppState =>
  ({ ...DEFAULT_STATE, tasks, weeklyGoals: weeks, ...extra }) as AppState;
const goalsIn = (s: AppState, key: string) => s.weeklyGoals.find((w) => w.weekKey === key)?.goals ?? [];

// C1
const base = stateOf([task('t1')], [week(last, [taskGoal('g1', 't1', { title: 'Write intro', closedCurrent: 0 })])]);
const once = carryOverTaskGoals(base, now);
{
  const carried = goalsIn(once, cur);
  eq(carried.length, 1, 'C1 one goal carried into this week');
  const c = carried[0];
  eq(
    [c.id, c.title, c.priority, c.linkedModule, c.linkedItemId, c.linkedMetricKey, c.carriedOverFromGoalId, c.carriedOverFromWeekKey],
    [taskCarryGoalId('g1', cur), 'Write intro', 'high', 'task', 't1', 'task_progress', 'g1', last],
    'C1 task goal again, same title/priority/link, source remembered, deterministic id'
  );
  eq([c.completed, c.done, c.completedAt, c.manualProgress, c.closedCurrent, c.linkEditedAt], [false, false, undefined, 0, undefined, undefined], 'C1 fresh: unticked, no frozen value');
  assert(Boolean(c.createdAt && c.updatedAt), 'C1 stamped createdAt/updatedAt');
  eq(goalsIn(once, last).map((g) => [g.id, g.completed]), [['g1', false]], 'C1 old week keeps its unticked goal');
  eq(goalsIn(once, next).length, 0, 'C1 nothing into next week');
  console.log('ok C1 unfinished task goal carried once');
}

// C2
{
  const twice = carryOverTaskGoals(once, now);
  assert(twice === once, 'C2 second run returns the same state');
  const later = carryOverTaskGoals(once, new Date(now.getTime() + 60_000));
  eq(goalsIn(later, cur).length, 1, 'C2 a later minute adds nothing');
  console.log('ok C2 idempotent');
}

// C3
{
  const cases: [string, AppState][] = [
    ['ticked goal', stateOf([task('t1')], [week(last, [taskGoal('g1', 't1', { completed: true, done: true, completedAt: longAgo })])])],
    ['task completed', stateOf([task('t1', { completed: true, completedAt: longAgo })], [week(last, [taskGoal('g1', 't1')])])],
    ['task deleted', stateOf([], [week(last, [taskGoal('g1', 't1')])])],
    ['dismissed', stateOf([task('t1')], [week(last, [taskGoal('g1', 't1', { carryOverDismissed: true })])])],
    ['archived', stateOf([task('t1')], [week(last, [taskGoal('g1', 't1', { archived: true })])])],
    ['linked this week', stateOf([task('t1')], [week(last, [taskGoal('g1', 't1')]), week(cur, [taskGoal('x1', 't1', { title: 'Other' })])])],
    ['linked next week', stateOf([task('t1')], [week(last, [taskGoal('g1', 't1')]), week(next, [taskGoal('x2', 't1', { title: 'Other' })])])],
  ];
  for (const [name, s] of cases) {
    const out = carryOverTaskGoals(s, now);
    const added = goalsIn(out, cur).filter((g) => g.carriedOverFromGoalId === 'g1');
    eq(added.length, 0, `C3 not carried: ${name}`);
  }
  console.log('ok C3 finished / deleted / dismissed / archived / already linked: not carried');
}

// C4
{
  const id = taskCarryGoalId('g1', cur);
  const tomb = stateOf([task('t1')], [week(last, [taskGoal('g1', 't1')]), week(cur, [])], { deletedEntityIds: [id] });
  eq(goalsIn(carryOverTaskGoals(tomb, now), cur).length, 0, 'C4 deleted carry (tombstone) stays gone');
  const delIds = stateOf([task('t1')], [week(last, [taskGoal('g1', 't1')]), week(cur, [], { deletedGoalIds: [id] })]);
  eq(goalsIn(carryOverTaskGoals(delIds, now), cur).length, 0, 'C4 deleted carry (deletedGoalIds, another device) stays gone');
  // Unlinked later in the new week: a manual goal that remembers its source.
  const unlinked = stateOf([task('t1')], [
    week(last, [taskGoal('g1', 't1')]),
    week(cur, [{ ...taskGoal(id, 't1'), linkedModule: 'none', linkedItemId: undefined, carriedOverFromGoalId: 'g1', carriedOverFromWeekKey: last }]),
  ]);
  eq(goalsIn(carryOverTaskGoals(unlinked, now), cur).length, 1, 'C4 unlinked carry is not carried again');
  // Carried into last week (from two weeks ago) and deleted there: the older goal stays gone too.
  const twoAgo = offsetWeekKey(cur, -2);
  const olderDeleted = stateOf([task('t1')], [week(twoAgo, [taskGoal('g0', 't1')]), week(last, [], { deletedGoalIds: [taskCarryGoalId('g0', last)] })]);
  eq(goalsIn(carryOverTaskGoals(olderDeleted, now), cur).length, 0, 'C4 a carry deleted in an earlier week stays gone');
  // Carried into last week and unlinked there (a manual goal now): the older goal stays settled.
  const olderUnlinked = stateOf([task('t1')], [
    week(twoAgo, [taskGoal('g0', 't1')]),
    week(last, [{ ...taskGoal(taskCarryGoalId('g0', last), 't1'), linkedModule: 'none', linkedItemId: undefined, carriedOverFromGoalId: 'g0', carriedOverFromWeekKey: twoAgo }]),
  ]);
  eq(goalsIn(carryOverTaskGoals(olderUnlinked, now), cur).length, 0, 'C4 a carry unlinked in an earlier week stays settled');
  console.log('ok C4 deleted or unlinked carries never come back');
}

// C5
{
  const skipped = stateOf([task('t1')], [week(threeAgo, [taskGoal('g3', 't1')])]);
  const out = carryOverTaskGoals(skipped, now);
  eq(goalsIn(out, cur).map((g) => [g.carriedOverFromGoalId, g.carriedOverFromWeekKey]), [['g3', threeAgo]], 'C5 straight into this week');
  for (let i = -2; i <= -1; i++) eq(goalsIn(out, offsetWeekKey(cur, i)).length, 0, `C5 week ${i} not filled in`);
  // Two earlier weeks follow the task: only the latest one's goal is carried.
  const chain = stateOf([task('t1')], [week(threeAgo, [taskGoal('g3', 't1')]), week(last, [taskGoal('g1', 't1', { title: 'Newer' })])]);
  eq(goalsIn(carryOverTaskGoals(chain, now), cur).map((g) => g.carriedOverFromGoalId), ['g1'], 'C5 latest week only');
  const tooOld = stateOf([task('t1')], [week(offsetWeekKey(cur, -5), [taskGoal('g5', 't1')])]);
  eq(goalsIn(carryOverTaskGoals(tooOld, now), cur).length, 0, 'C5 older than 4 weeks: left alone');
  console.log('ok C5 skipped weeks: only this week');
}

// C6
{
  const deviceA = carryOverTaskGoals(base, now);
  const deviceB = carryOverTaskGoals(base, new Date(now.getTime() + 5_000));
  const a = goalsIn(deviceA, cur)[0];
  const b = goalsIn(deviceB, cur)[0];
  eq(a.id, b.id, 'C6 both devices write the same goal id');
  const merged = mergeAppState(deviceA, deviceB, 'hydration');
  eq(goalsIn(merged, cur).length, 1, 'C6 merged: one goal');
  console.log('ok C6 two devices converge on one goal');
}

// C7
{
  const doneAt = new Date(now.getTime() - 1000).toISOString();
  const carried = carryOverTaskGoals(base, new Date(now.getTime() - 5000));
  const finished = { ...carried, tasks: [task('t1', { completed: true, completedAt: doneAt, updatedAt: doneAt })] };
  const ticked = reconcileLinkedWeeklyGoals(finished, now);
  const c = goalsIn(ticked, cur)[0];
  eq([c.completed, c.done], [true, true], 'C7 finishing the task this week ticks the carried goal');
  const others = [1, 2, 3].map((n) => ({ id: `m${n}`, title: `M${n}`, linkedModule: 'none', completed: true, done: true, completedAt: new Date(now.getTime() + n * 1000).toISOString(), createdAt: longAgo }) as WeeklyGoalItem);
  const scoring = weeklyScoringGoals([c, ...others], []);
  const points = calculateWeeklyGoalsPoints(scoring);
  eq(points.pointsAwarded, 15, 'C7 week points still capped at 3 goals');
  eq(getCountedWeeklyGoals(scoring).countedGoals.map((g) => g.id), [c.id, 'm1', 'm2'], 'C7 the carried goal (finished first) takes a first-3 slot');
  console.log('ok C7 carried goal earns like any goal');
}

// C8
{
  const manual = stateOf([], [week(last, [{ ...taskGoal('h1', 'habit-x'), linkedModule: 'none', linkedItemId: undefined, title: 'Run', closedCurrent: 3, carryOverDismissed: false }])]);
  const out = carryGoalIntoWeek(manual, last, cur, 'h1');
  const c = goalsIn(out, cur)[0];
  eq([c.closedCurrent, c.carryOverDismissed, c.carriedOverFromGoalId], [undefined, undefined, 'h1'], 'C8 manual carry: no frozen value, no dismiss flag');
  eq(goalsIn(carryGoalIntoWeek(out, last, cur, 'h1'), cur).length, 1, 'C8 manual carry twice: still one');
  console.log('ok C8 manual carry copy');
}

// C9
{
  const weekStartMs = 1_000_000;
  const ok = {
    userId: 'u1', guestReady: false, serverDataApplied: true, hydrated: true, shownUserId: 'u1',
    lastFullRead: { userId: 'u1', startedAt: weekStartMs + 1 }, weekStartMs, offline: false,
  };
  eq(taskCarryAllowed(ok), true, 'C9 all conditions met');
  eq(taskCarryAllowed({ ...ok, serverDataApplied: false }), false, 'C9 server data not applied (boot, a table read failed)');
  eq(taskCarryAllowed({ ...ok, hydrated: false }), false, 'C9 not hydrated (device cache)');
  eq(taskCarryAllowed({ ...ok, shownUserId: 'u2' }), false, 'C9 another account on screen');
  eq(taskCarryAllowed({ ...ok, lastFullRead: null }), false, 'C9 no full pull yet');
  eq(taskCarryAllowed({ ...ok, lastFullRead: { userId: 'u2', startedAt: weekStartMs + 1 } }), false, "C9 another account's pull");
  eq(taskCarryAllowed({ ...ok, lastFullRead: { userId: 'u1', startedAt: weekStartMs - 1 } }), false, 'C9 last full pull started before the week turned');
  eq(taskCarryAllowed({ ...ok, offline: true }), false, 'C9 offline');
  eq(taskCarryAllowed({ ...ok, userId: undefined, guestReady: true }), true, 'C9 guest after the auth check');
  eq(taskCarryAllowed({ ...ok, userId: undefined, guestReady: false }), false, 'C9 guest while the auth check runs');
  console.log('ok C9 store gate');
}

console.log('taskGoalCarryOver: all passed');
