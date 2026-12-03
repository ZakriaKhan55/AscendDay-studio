// Task form <-> weekly goal (1.10.x, Mode B 2026-12-03): the task add/edit form can put the task in
// this or next week's goals (a new goal named after it) or link it to an existing goal set by hand;
// the Weekly goals form shares the same one-goal-per-task / finished-task rule (taskWeekIssue).
//   W1  taskWeekIssue: open task fine in both weeks; same task already linked in a week = taken
//       (the goal being edited may keep it); archived links don't count
//   W2  finished: done this week -> fine this week, refused next week; finished last week (or no
//       completedAt) -> refused in both
//   W3  taskGoalChoiceIssue: none = fine; new with a taken goal name -> name message; link to a
//       goal that is gone / already linked -> refused; past week -> refused; messages name the week
//   W4  choice value <-> parse round trip; junk parses to none; linkableGoals = live manual goals only
//   W5  saveTaskWithWeeklyGoal (fake store): new task + "new" -> createTask, addWeeklyGoalItem with the
//       task link (title + priority from the task), sync; edit + "link" -> updateTask,
//       updateWeeklyGoalItem with the link fields only (title kept); "none" -> no goal call, no sync
// Mutation proofs: see the report (each reverted).
import type { Task, WeeklyGoalItem } from '@/types';
import {
  linkableGoals,
  parseTaskGoalChoice,
  saveTaskWithWeeklyGoal,
  taskGoalChoiceIssue,
  taskGoalChoiceValue,
  taskWeekIssue,
  type TaskGoalChoice,
  type TaskGoalStore,
} from '../items/taskWeeklyGoal';
import { getWeekDates, offsetWeekKey, weekKey } from '../time/dates';
import { trustedNow } from '../time/clock';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const eq = (got: unknown, want: unknown, msg: string) =>
  assert(JSON.stringify(got) === JSON.stringify(want), `${msg}: got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);

const now = trustedNow();
const curKey = weekKey(now);
const nextKey = offsetWeekKey(curKey, 1);
const pastKey = offsetWeekKey(curKey, -1);
const weekStartMs = getWeekDates(curKey).start.getTime();
const lastWeek = new Date(weekStartMs - 2 * 86400000).toISOString();
const thisWeek = new Date(Math.max(weekStartMs, now.getTime() - 60_000)).toISOString();

const goal = (id: string, extra: Partial<WeeklyGoalItem> = {}): WeeklyGoalItem =>
  ({ id, title: `Goal ${id}`, priority: 'medium', linkedModule: 'none', completed: false, createdAt: lastWeek, ...extra }) as WeeklyGoalItem;
const linkTo = (taskId: string) => ({ linkedModule: 'task' as const, linkedItemId: taskId, linkedMetricKey: 'task_progress' });
const open = { id: 't1', completed: false };
const doneNow = { id: 't1', completed: true, completedAt: thisWeek };
const doneBefore = { id: 't1', completed: true, completedAt: lastWeek };
const doneNoTime = { id: 't1', completed: true };

// W1
{
  const cur = { key: curKey, goals: [goal('g1', linkTo('t1')), goal('g2', { ...linkTo('t9'), archived: true })] };
  eq(taskWeekIssue(open, { key: curKey, goals: [] }, curKey), null, 'W1 open task, empty week');
  eq(taskWeekIssue(open, { key: nextKey, goals: [] }, curKey), null, 'W1 open task, next week');
  eq(taskWeekIssue(open, cur, curKey), 'taken', 'W1 already linked this week');
  eq(taskWeekIssue(open, cur, curKey, 'g1'), null, 'W1 the edited goal keeps its own task');
  eq(taskWeekIssue({ id: 't9', completed: false }, cur, curKey), null, 'W1 archived link does not count');
  console.log('ok W1 taken rule');
}

// W2
{
  eq(taskWeekIssue(doneNow, { key: curKey, goals: [] }, curKey), null, 'W2 done this week -> this week fine');
  eq(taskWeekIssue(doneNow, { key: nextKey, goals: [] }, curKey), 'finished', 'W2 done now -> not next week');
  eq(taskWeekIssue(doneBefore, { key: curKey, goals: [] }, curKey), 'finished', 'W2 finished last week -> not this week');
  eq(taskWeekIssue(doneNoTime, { key: curKey, goals: [] }, curKey), 'finished', 'W2 no completedAt -> finished before');
  console.log('ok W2 finished rule');
}

// W3
{
  const weeks = [
    { key: curKey, label: 'This week', goals: [goal('m1', { title: 'Ship v2' }), goal('l1', { ...linkTo('t5'), title: 'Linked' })] },
    { key: nextKey, label: 'Next week', goals: [goal('m2', { title: 'Plan' })] },
  ];
  const base = { task: open, title: 'Ship v2', weeks, currentWeekKey: curKey };
  eq(taskGoalChoiceIssue({ ...base, choice: { kind: 'none' } }), null, 'W3 none');
  eq(taskGoalChoiceIssue({ ...base, choice: { kind: 'new', week: curKey } }), 'You already have a goal with this name this week.', 'W3 name taken this week');
  eq(taskGoalChoiceIssue({ ...base, choice: { kind: 'new', week: nextKey } }), null, 'W3 same name free next week');
  eq(taskGoalChoiceIssue({ ...base, choice: { kind: 'link', week: curKey, goalId: 'm1' } }), null, 'W3 link manual goal (name kept, no name check)');
  eq(taskGoalChoiceIssue({ ...base, choice: { kind: 'link', week: curKey, goalId: 'l1' } }), 'This goal already tracks something else.', 'W3 link linked goal');
  eq(taskGoalChoiceIssue({ ...base, choice: { kind: 'link', week: curKey, goalId: 'gone' } }), 'This goal is no longer there.', 'W3 link missing goal');
  eq(
    taskGoalChoiceIssue({ ...base, task: doneNow, choice: { kind: 'new', week: nextKey } }),
    "This task is already finished, so it can't be a goal next week.",
    'W3 finished task into next week'
  );
  eq(
    taskGoalChoiceIssue({ ...base, task: { id: 't5', completed: false }, title: 'Other', choice: { kind: 'new', week: curKey } }),
    'This task is already a goal this week.',
    'W3 task already a goal'
  );
  eq(
    taskGoalChoiceIssue({ ...base, weeks: [{ key: pastKey, label: 'This week', goals: [] }], choice: { kind: 'new', week: pastKey } }),
    'This week is over. Choose again.',
    'W3 week turned past'
  );
  console.log('ok W3 choice issues');
}

// W4
{
  const choices: TaskGoalChoice[] = [{ kind: 'none' }, { kind: 'new', week: nextKey }, { kind: 'link', week: curKey, goalId: 'abc-1' }];
  for (const c of choices) eq(parseTaskGoalChoice(taskGoalChoiceValue(c)), c, `W4 round trip ${c.kind}`);
  eq(parseTaskGoalChoice('link:'), { kind: 'none' }, 'W4 junk -> none');
  eq(
    linkableGoals([goal('a'), goal('b', linkTo('t1')), goal('c', { archived: true }), goal('d', { linkedModule: undefined })]).map((g) => g.id),
    ['a', 'd'],
    'W4 linkable = live manual goals'
  );
  console.log('ok W4 choice values');
}

// W5
{
  const calls: string[] = [];
  const args: unknown[] = [];
  const fake: TaskGoalStore = {
    createTask: (d) => {
      calls.push('createTask');
      args.push(d);
      return { id: 'new-task', ...d } as Task;
    },
    updateTask: (id, u) => {
      calls.push(`updateTask:${id}`);
      args.push(u);
    },
    addWeeklyGoalItem: (week, g) => {
      calls.push(`add:${week}`);
      args.push(g);
    },
    updateWeeklyGoalItem: (week, id, u) => {
      calls.push(`update:${week}:${id}`);
      args.push(u);
    },
    syncLinkedWeeklyGoals: () => calls.push('sync'),
  };
  const payload = { title: 'Write intro', priority: 'high' as const, subtasks: [] };
  eq(saveTaskWithWeeklyGoal(fake, null, payload, { kind: 'new', week: nextKey }), 'new-task', 'W5 returns the new id');
  eq(calls, ['createTask', `add:${nextKey}`, 'sync'], 'W5 new task + new goal: order');
  eq((args[0] as { completed?: boolean }).completed, false, 'W5 created open');
  eq(
    args[1],
    { title: 'Write intro', targetDescription: '', priority: 'high', linkedModule: 'task', linkedItemId: 'new-task', linkedMetricKey: 'task_progress', targetValue: 1 },
    'W5 new goal = task link, task title + priority'
  );

  calls.length = 0;
  args.length = 0;
  saveTaskWithWeeklyGoal(fake, { id: 't7' }, payload, { kind: 'link', week: curKey, goalId: 'm1' });
  eq(calls, ['updateTask:t7', `update:${curKey}:m1`, 'sync'], 'W5 edit + link: order');
  eq(args[1], { linkedModule: 'task', linkedItemId: 't7', linkedMetricKey: 'task_progress', targetValue: 1 }, 'W5 link fields only (title kept)');
  assert(!('title' in (args[1] as object)), 'W5 link does not rename the goal');

  calls.length = 0;
  saveTaskWithWeeklyGoal(fake, { id: 't7' }, payload, { kind: 'none' });
  eq(calls, ['updateTask:t7'], 'W5 none: task only');
  console.log('ok W5 save path');
}

console.log('taskWeeklyGoal: all passed');
