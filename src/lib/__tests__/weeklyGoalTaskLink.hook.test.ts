// Hook test (real useAppState + in-process fake Supabase, see harness/): weekly goal <-> task link
// (1.10.0) through the real task actions.
//   T60  ticking a task (no subtasks) ticks this week's goal linked to it in the SAME state update
//        (no minute tick), with the task's completedAt; the tasks row carries completed_at.
//   T61  reopening the task unticks the goal at once and clears completedAt; a task with subtasks
//        moves the goal's progress subtask by subtask and ticks it with the last one.
//   T62  deleting the task turns its goal into a goal updated by hand that keeps its tick; the
//        week's row carries the manual goal.
//   T63  task form save (saveTaskWithWeeklyGoal, real store): a new task + "new goal this week" lands
//        task and linked goal in the SAME state update (one save); week row carries the link.
//   T64  task form "link existing goal": a ticked manual goal becomes a task goal (title kept,
//        linkEditedAt stamped, un-ticked like any re-link), then ticks when the task is done.
// Mutation proofs (run 2026-12-03, each reverted): without reconcileLinkedWeeklyGoals in
// toggleTaskCompleted, T60's same-update check fails; without unlinkTaskWeeklyGoals in deleteTask,
// T62 fails.
import { bootHook, story, until, quiet, rows, eq, assert, pass, server, UID } from './harness/bootHook';
import { trustedNow } from '../time/clock';
import { weekKey } from '../time/dates';
import { saveTaskWithWeeklyGoal } from '../items/taskWeeklyGoal';

const blobAt = 'Sun 2026-11-01 5:00 AM PKT (UTC+05:00)';

await story('weeklyGoalTaskLink.hook (task actions drive linked weekly goals)', async () => {
  server.blob.set(UID, { state: { username: 'hooktester', lastSeenRelease: 100 }, updated_at: blobAt });
  const h = await bootHook({ as: 'signedIn' });
  await until(h.loaded, 'signed-in boot loaded');
  await until(() => h.s().isServerDataApplied, 'server data applied');
  await quiet(1500);
  const week = weekKey(trustedNow());

  const plain = h.s().createTask({ title: 'HookPlainTask' });
  await until(() => h.s().state.tasks.some((t) => t.id === plain.id), 'T60: task in state');
  h.s().addWeeklyGoalItem(week, { title: 'HookPlainGoal', priority: 'high', linkedModule: 'task', linkedItemId: plain.id, linkedMetricKey: 'task_progress', targetValue: 1 });
  const goalOf = (title: string) => h.s().state.weeklyGoals.find((w) => w.weekKey === week)?.goals.find((g) => g.title === title);
  await until(() => goalOf('HookPlainGoal'), 'T60: goal in this week');
  assert(!goalOf('HookPlainGoal')!.completed, 'T60 precondition: goal not ticked');

  // The first state that holds the completed task must already hold the ticked goal.
  h.s().toggleTaskCompleted(plain.id);
  let tickedInSameUpdate: boolean | undefined;
  await until(() => {
    const t = h.s().state.tasks.find((x) => x.id === plain.id);
    if (!t?.completed) return false;
    tickedInSameUpdate = Boolean(goalOf('HookPlainGoal')?.completed);
    return true;
  }, 'T60: task completed');
  eq(tickedInSameUpdate, true, 'T60: goal ticked in the same update as the task');
  const doneTask = h.s().state.tasks.find((x) => x.id === plain.id)!;
  assert(Boolean(doneTask.completedAt), 'T60: task has completedAt');
  eq(goalOf('HookPlainGoal')!.completedAt, doneTask.completedAt, 'T60: goal completedAt = task completedAt');
  await until(() => rows('tasks').find((r) => r.id === plain.id)?.completed_at === doneTask.completedAt, 'T60: tasks row carries completed_at', 5000);
  pass('T60 task tick ticks its weekly goal at once');

  h.s().toggleTaskCompleted(plain.id);
  await until(() => h.s().state.tasks.find((x) => x.id === plain.id)?.completed === false, 'T61: task reopened');
  eq(goalOf('HookPlainGoal')!.completed, false, 'T61: goal unticked at once');
  eq(h.s().state.tasks.find((x) => x.id === plain.id)!.completedAt, undefined, 'T61: completedAt cleared');

  const withSubs = h.s().createTask({ title: 'HookSubTask', subtasks: [{ id: 's1', title: 'one', completed: false }, { id: 's2', title: 'two', completed: false }] });
  await until(() => h.s().state.tasks.some((t) => t.id === withSubs.id), 'T61: subtask task in state');
  h.s().addWeeklyGoalItem(week, { title: 'HookSubGoal', priority: 'medium', linkedModule: 'task', linkedItemId: withSubs.id, linkedMetricKey: 'task_progress', targetValue: 1 });
  await until(() => goalOf('HookSubGoal'), 'T61: subtask goal in this week');
  h.s().toggleSubtask(withSubs.id, 's1');
  await until(() => h.s().state.tasks.find((t) => t.id === withSubs.id)?.subtasks[0].completed, 'T61: first subtask done');
  eq(goalOf('HookSubGoal')!.completed, false, 'T61: half the subtasks = not ticked');
  h.s().toggleSubtask(withSubs.id, 's2');
  await until(() => h.s().state.tasks.find((t) => t.id === withSubs.id)?.completed, 'T61: last subtask completes the task');
  eq(goalOf('HookSubGoal')!.completed, true, 'T61: last subtask ticks the goal');
  pass('T61 reopen unticks; subtasks drive progress and the tick');

  h.s().deleteTask(withSubs.id);
  await until(() => !h.s().state.tasks.some((t) => t.id === withSubs.id), 'T62: task deleted');
  const manual = goalOf('HookSubGoal')!;
  eq([manual.linkedModule, manual.completed, manual.manualProgress, manual.targetValue], ['none', true, 2, 2], 'T62: goal is manual, tick and progress kept');
  const weekRow = () => rows('weekly_goals').find((r) => r.id === week);
  await until(
    () => ((weekRow()?.data?.goals ?? []) as { id: string; linkedModule?: string; completed?: boolean }[]).some((g) => g.id === manual.id && g.linkedModule === 'none' && g.completed === true),
    'T62: the week row carries the manual goal',
    5000
  );
  pass('T62 deleting a task keeps its weekly goal as a manual goal');

  // T63: one form save = task + goal in one state update.
  const before63 = h.s().state.tasks.length;
  let newId = '';
  newId = saveTaskWithWeeklyGoal(h.s(), null, { title: 'HookFormTask', priority: 'low', subtasks: [] }, { kind: 'new', week });
  let goalWithTask: boolean | undefined;
  await until(() => {
    if (h.s().state.tasks.length === before63) return false;
    goalWithTask = Boolean(goalOf('HookFormTask'));
    return true;
  }, 'T63: task in state');
  eq(goalWithTask, true, 'T63: goal in the same update as the task');
  const formGoal = goalOf('HookFormTask')!;
  eq([formGoal.linkedModule, formGoal.linkedItemId, formGoal.linkedMetricKey, formGoal.priority, formGoal.completed], ['task', newId, 'task_progress', 'low', false], 'T63: goal follows the new task');
  await until(
    () => ((weekRow()?.data?.goals ?? []) as { id: string; linkedItemId?: string }[]).some((g) => g.id === formGoal.id && g.linkedItemId === newId),
    'T63: the week row carries the linked goal',
    5000
  );
  pass('T63 task form save adds the task and its weekly goal together');

  // T64: link an existing ticked manual goal from the task form (edit).
  h.s().addWeeklyGoalItem(week, { title: 'HookManualGoal', priority: 'medium', linkedModule: 'none', targetValue: 1, completed: true });
  await until(() => goalOf('HookManualGoal')?.completed === true, 'T64: manual goal ticked');
  const linkTarget = h.s().createTask({ title: 'HookLinkTask' });
  await until(() => h.s().state.tasks.some((t) => t.id === linkTarget.id), 'T64: task in state');
  const manualId = goalOf('HookManualGoal')!.id;
  saveTaskWithWeeklyGoal(h.s(), linkTarget, { title: 'HookLinkTask renamed', priority: 'high', subtasks: [] }, { kind: 'link', week, goalId: manualId });
  await until(() => goalOf('HookManualGoal')?.linkedModule === 'task', 'T64: goal linked');
  const linked = goalOf('HookManualGoal')!;
  eq([linked.id, linked.linkedItemId, linked.completed, linked.priority], [manualId, linkTarget.id, false, 'medium'], 'T64: same goal, title + priority kept, re-link unticks');
  assert(Boolean(linked.linkEditedAt), 'T64: linkEditedAt stamped');
  eq(h.s().state.tasks.find((t) => t.id === linkTarget.id)!.title, 'HookLinkTask renamed', 'T64: task saved too');
  h.s().toggleTaskCompleted(linkTarget.id);
  await until(() => goalOf('HookManualGoal')?.completed === true, 'T64: finishing the task ticks the linked goal');
  pass('T64 task form links an existing manual goal; it then ticks with the task');
});
