// Weekly goal <-> task link (1.10.0, Mode A mode-a-weekly-goal-task-link-2026-12-03, Zakria GO
// 2026-12-03): a weekly goal follows one task of Projects & Goals. Progress = subtasks done / total
// (0 / 1 without subtasks); the goal ticks only when the task was completed inside the goal's week
// (task.completedAt); a reopened task unticks it, but only from a copy at least as new as the tick;
// a closed week keeps its first frozen value; a deleted task turns its goals into manual goals.
// Points follow the existing weekly rules (flags + completion time; earlier-day goals held).
//   K1  progress: 2 of 5 subtasks = "2 / 5 subtasks" 40%; open task without subtasks = 0 / 1 task
//   K2  task completed this week -> reconcile ticks (completedAt, completedByLogId, updatedAt) + 5 pts
//   K3  task reopened (fresh copy) -> unticked; ticked today -> its 5 pts come off
//   K4  ticked on an earlier day, then reopened -> unticked, the 5 pts stay (held, like the server)
//   K5  stale copy (task older than the tick) or task missing -> the tick stays
//   K6  finished before the week (or before completedAt existed) -> finishedBefore, never ticks
//   K7  goal in this week and next: one finish ticks this week only; next week shows finished before
//   K8  closed week: task goal frozen at its first value, never raised (later subtasks / finish)
//   K9  deleted task: current/future goals become manual, tick + progress kept, past week untouched
//   K10 withCompletionTime: stamp on complete, clear on reopen, keep on other edits
//   K11 tasks row: completed_at only for a completed task; an older task hashes as before
// Mutation proofs (run 2026-12-03, each reverted): (1) taskWeekState returning 'done' for any
// completed task -> K6/K7 fail; (2) without the task un-tick guard in reconcileLinkedWeeklyGoals ->
// K5 fails; (3) task freeze with the rise-only rule (no first-value return) -> K8 fails;
// (4) withCompletionTime keeping completedAt on reopen -> K10 fails; (5) unlinkTaskWeeklyGoals
// keeping the open progress on a ticked goal -> K9 fails; (6) recordedProgress without its task
// branch (max with live) -> K8 fails.
import type { AppState, PointsEntry, Task, WeeklyGoal, WeeklyGoalItem } from '@/types';
import { computeLinkedGoalProgress, taskWeekState } from '../items/linkedGoalMetrics';
import { reconcileLinkedWeeklyGoals, unlinkTaskWeeklyGoals } from '../points/weeklyGoalPoints';
import { withCompletionTime } from '../items/taskCompletion';
import { recordedProgress, weekPointsFromLedger } from '../../components/weekly/weekMeta';
import { SYNCED_COLLECTIONS } from '../sync/syncedCollections';
import { hashRow } from '../sync/rowHash';
import { getWeekDates, offsetWeekKey, weekKey } from '../time/dates';
import { trustedNow } from '../time/clock';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const eq = (got: unknown, want: unknown, msg: string) => assert(got === want, `${msg}: got ${String(got)}, expected ${String(want)}`);

const now = trustedNow();
const nowIso = now.toISOString();
const curKey = weekKey(now);
const nextKey = offsetWeekKey(curKey, 1);
const pastKey = offsetWeekKey(curKey, -1);
const curDays = getWeekDates(curKey).dateStrings;
const nextDays = getWeekDates(nextKey).dateStrings;
const pastDays = getWeekDates(pastKey).dateStrings;
const weekStartMs = getWeekDates(curKey).start.getTime();
const before = new Date(weekStartMs - 2 * 86400000).toISOString(); // last week
const justNow = new Date(now.getTime() - 1000).toISOString();
const earlierToday = new Date(Math.max(weekStartMs, now.getTime() - 60_000)).toISOString();

const sub = (id: string, completed: boolean) => ({ id, title: id, completed });
const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id,
  title: `Task ${id}`,
  priority: 'medium',
  completed: false,
  subtasks: [],
  createdAt: before,
  updatedAt: before,
  ...extra,
});
const goal = (id: string, taskId: string, extra: Partial<WeeklyGoalItem> = {}): WeeklyGoalItem => ({
  id,
  title: id,
  priority: 'medium',
  linkedModule: 'task',
  linkedItemId: taskId,
  linkedMetricKey: 'task_progress',
  targetValue: 1,
  completed: false,
  createdAt: before,
  updatedAt: before,
  ...extra,
});
const stateWith = (tasks: Task[], docs: WeeklyGoal[], pointsHistory: PointsEntry[] = []): AppState =>
  ({
    tasks,
    projects: [],
    weeklyGoals: docs,
    pointsHistory,
    deletedEntityIds: [],
    restoredEntityIds: [],
    habits: [],
    workouts: [],
    readingLogs: [],
    libraryBooks: [],
    skills: [],
    skillLogs: [],
  }) as unknown as AppState;
const doc = (key: string, goals: WeeklyGoalItem[]): WeeklyGoal => ({ id: key, weekKey: key, goals, createdAt: before });
const goalIn = (s: AppState, key: string, id: string) => s.weeklyGoals.find((w) => w.weekKey === key)!.goals.find((g) => g.id === id)!;

// K1 progress
{
  const t = task('t1', { subtasks: [sub('a', true), sub('b', true), sub('c', false), sub('d', false), sub('e', false)] });
  const s = stateWith([t, task('t2')], []);
  const p = computeLinkedGoalProgress(goal('g1', 't1'), s, curDays);
  assert(!p.needsMetricSelection, 'K1: task goal has a metric');
  eq(p.current, 2, 'K1: 2 subtasks done');
  eq(p.target, 5, 'K1: target = subtask count (live, not targetValue)');
  eq(p.unit, 'subtasks', 'K1: unit subtasks');
  eq(p.percent, 40, 'K1: 40%');
  const p2 = computeLinkedGoalProgress(goal('g2', 't2'), s, curDays);
  eq(`${p2.current}/${p2.target} ${p2.unit} ${p2.percent}`, '0/1 task 0', 'K1: open task without subtasks = 0 / 1 task');
  // An open task whose subtasks all read done (merged copies) is still not complete: only the finish ticks.
  const odd = stateWith([task('t3', { subtasks: [sub('a', true)] })], []);
  eq(computeLinkedGoalProgress(goal('g3', 't3'), odd, curDays).percent, 0, 'K1: open task never reaches 100% (1 subtask, open = 0 of 1)');
  pass('K1');
}

// K2 + K3: completed this week ticks (same reconcile), reopened (fresh copy) unticks; points follow.
{
  const g = goal('g', 't', { createdAt: before });
  const done = task('t', { completed: true, completedAt: justNow, updatedAt: justNow });
  const ticked = reconcileLinkedWeeklyGoals(stateWith([done], [doc(curKey, [g])]), now);
  const tg = goalIn(ticked, curKey, 'g');
  eq(tg.completed && tg.done, true, 'K2: ticked');
  eq(tg.completedAt, justNow, 'K2: completedAt = when the task was completed');
  eq(tg.completedByLogId, 't', 'K2: completedByLogId = the task');
  eq(tg.updatedAt, nowIso, 'K2: updatedAt stamped (goal-by-goal merge)');
  eq(weekPointsFromLedger(ticked, curKey).goals, 5, 'K2: +5 pts (first 3 goals)');

  const reopenedAt = nowIso;
  const reopened = { ...done, completed: false, completedAt: undefined, updatedAt: reopenedAt };
  const unticked = reconcileLinkedWeeklyGoals({ ...ticked, tasks: [reopened] }, now);
  const ug = goalIn(unticked, curKey, 'g');
  eq(ug.completed || ug.done, false, 'K3: reopened task unticks its goal');
  eq(ug.completedAt, undefined, 'K3: completedAt cleared');
  eq(weekPointsFromLedger(unticked, curKey).goals, 0, 'K3: ticked today, so its 5 pts come off');
  pass('K2 K3');
}

// K4: a goal counted on an earlier day keeps its points after the untick (metadata.counted < today).
{
  const yesterdayAt = new Date(new Date(`${curDays[0]}T00:00:00`).getTime() - 3600_000).toISOString();
  const g = goal('g', 't', { completed: true, done: true, completedAt: yesterdayAt, completedByLogId: 't' });
  const row = {
    id: `weekly_goal_${curKey}`,
    amount: 5,
    reason: '',
    source: 'weekly_goal_achieved',
    timestamp: yesterdayAt,
    metadata: { weekKey: curKey, counted: [{ id: 'g', at: yesterdayAt }] },
  } as unknown as PointsEntry;
  const reopened = task('t', { completed: false, updatedAt: nowIso });
  const out = reconcileLinkedWeeklyGoals(stateWith([reopened], [doc(curKey, [g])], [row]), now);
  eq(goalIn(out, curKey, 'g').completed, false, 'K4: unticked');
  eq(weekPointsFromLedger(out, curKey).goals, 5, 'K4: earlier-day points held');
  pass('K4');
}

// K5: a stale copy (task older than the tick) or a missing task never unticks.
{
  const g = goal('g', 't', { completed: true, done: true, completedAt: earlierToday, completedByLogId: 't' });
  const stale = task('t', { completed: false, updatedAt: before });
  const out = reconcileLinkedWeeklyGoals(stateWith([stale], [doc(curKey, [g])]), now);
  eq(goalIn(out, curKey, 'g').completed, true, 'K5: stale open copy keeps the tick');
  const gone = reconcileLinkedWeeklyGoals(stateWith([], [doc(curKey, [g])]), now);
  eq(goalIn(gone, curKey, 'g').completed, true, 'K5: missing task keeps the tick');
  pass('K5');
}

// K6: finished before the week (or a legacy completion without completedAt) never ticks.
{
  for (const [label, t] of [
    ['last week', task('t', { completed: true, completedAt: before, updatedAt: justNow })],
    ['no completedAt', task('t', { completed: true, updatedAt: justNow })],
  ] as const) {
    eq(taskWeekState(t, curDays), 'before', `K6 ${label}: before this week`);
    const s = stateWith([t], [doc(curKey, [goal('g', 't')])]);
    const out = reconcileLinkedWeeklyGoals(s, now);
    eq(goalIn(out, curKey, 'g').completed, false, `K6 ${label}: never ticks`);
    const p = computeLinkedGoalProgress(goal('g', 't'), s, curDays);
    assert(!p.needsMetricSelection && p.finishedBefore === true && p.percent === 0, `K6 ${label}: finishedBefore, 0%`);
  }
  pass('K6');
}

// K7: one task in this week and next: finished now -> this week ticks, next week never (no double points).
{
  const t = task('t', { completed: true, completedAt: justNow, updatedAt: justNow });
  const s = stateWith([t], [doc(curKey, [goal('a', 't')]), doc(nextKey, [goal('b', 't')])]);
  const out = reconcileLinkedWeeklyGoals(s, now);
  eq(goalIn(out, curKey, 'a').completed, true, 'K7: this week ticked');
  eq(taskWeekState(t, nextDays), 'before', 'K7: next week sees it finished before');
  const nextMonday = new Date(getWeekDates(nextKey).start.getTime() + 3600_000);
  const later = reconcileLinkedWeeklyGoals(out, nextMonday);
  eq(goalIn(later, nextKey, 'b').completed, false, 'K7: next week not ticked when it starts');
  pass('K7');
}

// K8: a closed week's task goal keeps its first frozen value.
{
  const t1 = task('t', { subtasks: [sub('a', true), sub('b', false), sub('c', false), sub('d', false)] });
  const g = goal('g', 't', { createdAt: before });
  const first = reconcileLinkedWeeklyGoals(stateWith([t1], [doc(pastKey, [g])]), now);
  eq(goalIn(first, pastKey, 'g').closedCurrent, 1, 'K8: frozen at 1 of 4');
  const t2 = { ...t1, subtasks: [sub('a', true), sub('b', true), sub('c', true), sub('d', false)], updatedAt: nowIso };
  const second = reconcileLinkedWeeklyGoals({ ...first, tasks: [t2] }, now);
  eq(goalIn(second, pastKey, 'g').closedCurrent, 1, 'K8: never raised by later subtasks');
  assert(second.weeklyGoals === first.weeklyGoals, 'K8: no rewrite once frozen (no loop)');
  const t3 = { ...t2, completed: true, completedAt: nowIso, subtasks: t2.subtasks.map((x) => ({ ...x, completed: true })) };
  const third = reconcileLinkedWeeklyGoals({ ...second, tasks: [t3] }, now);
  const shown = recordedProgress(goalIn(third, pastKey, 'g'), computeLinkedGoalProgress(goalIn(third, pastKey, 'g'), third, pastDays), true);
  eq(`${shown.current}/${shown.target} ${shown.percent}`, '1/4 25', 'K8: past row shows the first value after a later finish');
  eq(goalIn(third, pastKey, 'g').completed, false, 'K8: past week flag never changes');
  pass('K8');
}

// K9: deleting a task makes its current and future goals manual (tick, progress kept); past stays.
{
  const t = task('t', { subtasks: [sub('a', true), sub('b', true), sub('c', false)] });
  const tickedGoal = goal('cur', 't', { completed: true, done: true, completedAt: earlierToday, completedByLogId: 't' });
  const s = stateWith([t], [doc(pastKey, [goal('old', 't')]), doc(curKey, [tickedGoal]), doc(nextKey, [goal('nxt', 't')])]);
  const docs = unlinkTaskWeeklyGoals(s, 't', now);
  const out = { ...s, weeklyGoals: docs, tasks: [] };
  const cur = goalIn(out, curKey, 'cur');
  eq(cur.linkedModule, 'none', 'K9: current goal manual');
  eq(cur.completed, true, 'K9: tick kept');
  eq(cur.completedAt, earlierToday, 'K9: completion time kept (points order unchanged)');
  eq(`${cur.manualProgress}/${cur.targetValue} ${cur.unit}`, '3/3 subtasks', 'K9: ticked goal shows complete');
  const nxt = goalIn(out, nextKey, 'nxt');
  eq(`${nxt.linkedModule} ${nxt.manualProgress}/${nxt.targetValue}`, 'none 2/3', 'K9: future goal keeps its progress');
  eq(goalIn(out, pastKey, 'old').linkedModule, 'task', 'K9: past week untouched');
  const p = computeLinkedGoalProgress(cur, out, curDays);
  eq(p.percent, 100, 'K9: manual goal reads 100%');
  eq(reconcileLinkedWeeklyGoals(out, now).weeklyGoals.find((w) => w.weekKey === curKey), out.weeklyGoals.find((w) => w.weekKey === curKey), 'K9: reconcile leaves it alone');
  pass('K9');
}

// K10 completion time on task changes.
{
  const open = task('t');
  const done = withCompletionTime(open, { ...open, completed: true }, 'T1');
  eq(done.completedAt, 'T1', 'K10: stamped when it becomes completed');
  eq(withCompletionTime(done, { ...done, title: 'x' }, 'T2').completedAt, 'T1', 'K10: kept on another edit');
  const reopened = withCompletionTime(done, { ...done, completed: false }, 'T3');
  assert(!('completedAt' in reopened), 'K10: cleared on reopen');
  eq(withCompletionTime(undefined, { ...open, completed: true }, 'T4').completedAt, 'T4', 'K10: created completed = stamped');
  pass('K10');
}

// K11 tasks row.
{
  const col = SYNCED_COLLECTIONS.find((c) => c.table === 'tasks')!;
  const doneRow = col.toRow({ ...task('t'), completed: true, completedAt: justNow } as never) as Record<string, unknown>;
  eq(doneRow.completed_at, justNow, 'K11: completed task sends completed_at');
  const openRow = col.toRow({ ...task('t'), completedAt: justNow } as never) as Record<string, unknown>;
  assert(!('completed_at' in openRow), 'K11: open task sends none (server clears it)');
  const legacy = task('t', { completed: true });
  const legacyRow = col.toRow(legacy as never) as Record<string, unknown>;
  const { id, title, description, project_id, due_date, priority, completed, subtasks, created_at } = legacyRow;
  eq(hashRow(legacyRow), hashRow({ id, title, description, project_id, due_date, priority, completed, subtasks, created_at }), 'K11: older task hashes as before 1.10.0');
  const back = col.fromRow({ ...legacyRow, completed: false, completed_at: justNow, updated_at: justNow } as never) as Task;
  eq(back.completedAt, undefined, 'K11: an open row never reads a completion time');
  const backDone = col.fromRow({ ...doneRow, updated_at: justNow } as never) as Task;
  eq(backDone.completedAt, justNow, 'K11: a completed row reads it');
  pass('K11');
}

function pass(name: string) {
  console.log(`  ok  ${name}`);
}
console.log('weeklyGoalTaskLink: all checks passed');
