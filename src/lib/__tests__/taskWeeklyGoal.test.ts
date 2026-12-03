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
//   W6  unlink from the task form (option 2, 2026-12-03): unlink value round trip; "✓ Linked" value =
//       no change; pendingUnlinks only for a goal that still follows the task; unlink is fine in
//       this/next week, refused once the week is past (past weeks read-only)
//   W7  saveTaskWithWeeklyGoal unlink: the Weekly goals form's un-link fields through
//       updateWeeklyGoalItem (no title, so the goal keeps it), before the task save; unlink alone =
//       no sync; unlink + new goal next week = both in one save
//   W8  unlink confirm text follows the points rule: ticked today -> "points it earned today come
//       off" and the week's points (held-goal scoring) drop by 5; ticked earlier -> "stay" and the
//       points stay; not ticked -> no tick line
//   W9  rules v2 (2026-12-03) taskGoalChoicesFor: the one Weekly goal value as the save's choices:
//       "✓ Linked" = no change; None on a linked task = unlink (every linked goal); another choice on
//       a linked task = move (unlink, then the choice); unlinked task = the choice; '' = nothing
//   W10 one task = one live goal across this week and next week: a task linked next week can't get
//       a goal this week (and the other way) unless the same save unlinks it; a move inside one week
//       (link a manual goal there) is fine; a finished task still can't move to next week;
//       liveTaskGoalWeek skips archived and ignored goals
//   W11 taskMoveConfirmText: says where a moved task goes; nothing for a plain unlink
// Mutation proofs: see the reports (each reverted).
import type { Task, WeeklyGoalItem } from '@/types';
import {
  keepLinkValue,
  linkableGoals,
  liveTaskGoalWeek,
  taskGoalChoicesFor,
  taskMoveConfirmText,
  pendingUnlinks,
  taskUnlinkConfirmText,
  taskUnlinkFields,
  parseTaskGoalChoice,
  saveTaskWithWeeklyGoal,
  taskGoalChoiceIssue,
  taskGoalChoiceValue,
  taskWeekIssue,
  type TaskGoalChoice,
  type TaskGoalStore,
} from '../items/taskWeeklyGoal';
import { getWeekDates, localDayStartMs, offsetWeekKey, todayKey, weekKey } from '../time/dates';
import { calculateWeeklyGoalsPoints } from '../points/pointsConfig';
import { heldCountedGoals, weeklyScoringGoals } from '../points/weeklyAwards';
import type { PointsEntry } from '@/types';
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
  eq(saveTaskWithWeeklyGoal(fake, null, payload, [{ kind: 'new', week: nextKey }]), 'new-task', 'W5 returns the new id');
  eq(calls, ['createTask', `add:${nextKey}`, 'sync'], 'W5 new task + new goal: order');
  eq((args[0] as { completed?: boolean }).completed, false, 'W5 created open');
  eq(
    args[1],
    { title: 'Write intro', targetDescription: '', priority: 'high', linkedModule: 'task', linkedItemId: 'new-task', linkedMetricKey: 'task_progress', targetValue: 1 },
    'W5 new goal = task link, task title + priority'
  );

  calls.length = 0;
  args.length = 0;
  saveTaskWithWeeklyGoal(fake, { id: 't7' }, payload, [{ kind: 'link', week: curKey, goalId: 'm1' }]);
  eq(calls, ['updateTask:t7', `update:${curKey}:m1`, 'sync'], 'W5 edit + link: order');
  eq(args[1], { linkedModule: 'task', linkedItemId: 't7', linkedMetricKey: 'task_progress', targetValue: 1 }, 'W5 link fields only (title kept)');
  assert(!('title' in (args[1] as object)), 'W5 link does not rename the goal');

  calls.length = 0;
  saveTaskWithWeeklyGoal(fake, { id: 't7' }, payload, [{ kind: 'none' }]);
  eq(calls, ['updateTask:t7'], 'W5 none: task only');
  console.log('ok W5 save path');
}

// W6
{
  const u: TaskGoalChoice = { kind: 'unlink', week: curKey, goalId: 'g-1' };
  eq(parseTaskGoalChoice(taskGoalChoiceValue(u)), u, 'W6 unlink round trip');
  eq(parseTaskGoalChoice(keepLinkValue(curKey, 'g-1')), { kind: 'none' }, 'W6 ✓ Linked = no change');
  const weeks = [
    { key: curKey, label: 'This week', goals: [goal('l1', linkTo('t1')), goal('l2', linkTo('t2'))] },
    { key: nextKey, label: 'Next week', goals: [goal('n1', { ...linkTo('t1'), archived: true })] },
  ];
  eq(
    pendingUnlinks([u, { kind: 'unlink', week: curKey, goalId: 'l1' }], weeks, 't1').map((x) => [x.week.key, x.goal.id]),
    [[curKey, 'l1']],
    'W6 only a goal that still follows this task'
  );
  eq(pendingUnlinks([{ kind: 'unlink', week: curKey, goalId: 'l2' }], weeks, 't1'), [], 'W6 a goal following another task is never unlinked');
  eq(pendingUnlinks([{ kind: 'unlink', week: nextKey, goalId: 'n1' }], weeks, 't1'), [], 'W6 archived goal: nothing to unlink');
  eq(pendingUnlinks([{ kind: 'none' }, { kind: 'new', week: nextKey }], weeks, 't1'), [], 'W6 no unlink chosen');
  const base = { task: open, title: 'X', weeks, currentWeekKey: curKey };
  eq(taskGoalChoiceIssue({ ...base, choice: { kind: 'unlink', week: curKey, goalId: 'l1' } }), null, 'W6 unlink this week fine');
  eq(taskGoalChoiceIssue({ ...base, choice: { kind: 'unlink', week: nextKey, goalId: 'n1' } }), null, 'W6 unlink next week fine');
  eq(
    taskGoalChoiceIssue({ ...base, weeks: [{ key: pastKey, label: 'This week', goals: [goal('p1', linkTo('t1'))] }], choice: { kind: 'unlink', week: pastKey, goalId: 'p1' } }),
    'This week is over. Choose again.',
    'W6 past week never unlinked'
  );
  console.log('ok W6 unlink choice');
}

// W7
{
  const calls: string[] = [];
  const args: unknown[] = [];
  const fake: TaskGoalStore = {
    createTask: (d) => ({ id: 'x', ...d }) as Task,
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
  const payload = { title: 'Renamed task', priority: 'high' as const, subtasks: [] };
  saveTaskWithWeeklyGoal(fake, { id: 't1' }, payload, [{ kind: 'unlink', week: curKey, goalId: 'l1' }, { kind: 'none' }]);
  eq(calls, [`update:${curKey}:l1`, 'updateTask:t1'], 'W7 unlink: goal first, then the task, no sync');
  eq(args[0], { linkedModule: 'none', linkedItemId: undefined, linkedMetricKey: undefined, targetValue: 1, unit: 'times' }, 'W7 the un-link fields');
  eq(args[0], taskUnlinkFields(), 'W7 same fields as taskUnlinkFields');
  assert(!('title' in (args[0] as object)) && !('completed' in (args[0] as object)), 'W7 unlink keeps the title; the store decides the tick');

  calls.length = 0;
  args.length = 0;
  saveTaskWithWeeklyGoal(fake, { id: 't1' }, payload, [{ kind: 'unlink', week: curKey, goalId: 'l1' }, { kind: 'new', week: nextKey }]);
  eq(calls, [`update:${curKey}:l1`, 'updateTask:t1', `add:${nextKey}`, 'sync'], 'W7 unlink this week + new goal next week');
  console.log('ok W7 unlink save path');
}

// W8
{
  const todayStart = localDayStartMs(todayKey());
  const tickedToday = new Date(Math.max(todayStart + 1000, now.getTime() - 1000)).toISOString();
  const tickedEarlier = new Date(todayStart - 3600_000).toISOString();
  const created = new Date(todayStart - 5 * 86400_000).toISOString();
  const week = { key: curKey, label: 'This week', goals: [] };
  const g = (completedAt?: string) =>
    goal('tg', { ...linkTo('t1'), title: 'Ship it', createdAt: created, completed: Boolean(completedAt), done: Boolean(completedAt), completedAt });

  const textToday = taskUnlinkConfirmText([{ week, goal: g(tickedToday) }], todayStart);
  const textEarlier = taskUnlinkConfirmText([{ week, goal: g(tickedEarlier) }], todayStart);
  const textOpen = taskUnlinkConfirmText([{ week, goal: g() }], todayStart);
  const head = `This week's goal "Ship it" stays on Weekly goals with its name, as a goal you update yourself. Its progress starts again at 0.`;
  eq(textToday, `${head} It's ticked, so it unticks and the points it earned today come off.`, 'W8 ticked today text');
  eq(textEarlier, `${head} It's ticked, so it unticks. The points it earned on an earlier day stay.`, 'W8 ticked earlier text');
  eq(textOpen, head, 'W8 not ticked: no tick line');
  // Linked goal with a later linkEditedAt counts from the link time (server's completion time).
  eq(
    taskUnlinkConfirmText([{ week, goal: { ...g(tickedEarlier), linkEditedAt: tickedToday } }], todayStart),
    textToday,
    'W8 completion time = max(completedAt, createdAt, linkEditedAt)'
  );

  // The points rule the text states (server held set, mirrored by heldCountedGoals/weeklyScoringGoals):
  // after the unlink the goal is unticked; the week's points with the row's counted goals.
  const pointsAfterUnlink = (completedAt: string) => {
    const before = g(completedAt);
    const entry = { metadata: { counted: [{ id: before.id, at: completedAt }] } } as unknown as PointsEntry;
    const after = { ...before, completed: false, done: false, completedAt: undefined, linkedModule: 'none' as const };
    return calculateWeeklyGoalsPoints(weeklyScoringGoals([after], heldCountedGoals(entry, todayStart))).pointsAwarded;
  };
  eq(pointsAfterUnlink(tickedToday), 0, 'W8 ticked today: its 5 points come off');
  eq(pointsAfterUnlink(tickedEarlier), 5, 'W8 ticked earlier: its 5 points stay');
  console.log('ok W8 confirm text = points rule');
}

// W9
{
  const linked = [{ week: curKey, goalId: 'g1' }];
  const unlinkG1 = { kind: 'unlink', week: curKey, goalId: 'g1' };
  eq(taskGoalChoicesFor(keepLinkValue(curKey, 'g1'), linked), [], 'W9 ✓ Linked = no change');
  eq(taskGoalChoicesFor(taskGoalChoiceValue({ kind: 'unlink', week: curKey, goalId: 'g1' }), linked), [unlinkG1], 'W9 None on a linked task = unlink');
  eq(
    taskGoalChoicesFor(taskGoalChoiceValue({ kind: 'new', week: nextKey }), linked),
    [unlinkG1, { kind: 'new', week: nextKey }],
    'W9 new goal next week on a linked task = move (unlink first)'
  );
  eq(
    taskGoalChoicesFor(taskGoalChoiceValue({ kind: 'link', week: curKey, goalId: 'm1' }), linked),
    [unlinkG1, { kind: 'link', week: curKey, goalId: 'm1' }],
    'W9 link another goal on a linked task = move'
  );
  eq(
    taskGoalChoicesFor(taskGoalChoiceValue({ kind: 'unlink', week: curKey, goalId: 'g1' }), [...linked, { week: nextKey, goalId: 'g2' }]),
    [unlinkG1, { kind: 'unlink', week: nextKey, goalId: 'g2' }],
    'W9 older data linked in both weeks: None unlinks both'
  );
  eq(taskGoalChoicesFor(taskGoalChoiceValue({ kind: 'new', week: curKey }), []), [{ kind: 'new', week: curKey }], 'W9 unlinked task: the choice');
  eq(taskGoalChoicesFor('', []), [], 'W9 None on an unlinked task = nothing');
  console.log('ok W9 one value -> save choices');
}

// W10
{
  const weeks = [
    { key: curKey, label: 'This week', goals: [goal('m1', { title: 'Manual' })] },
    { key: nextKey, label: 'Next week', goals: [goal('n1', { ...linkTo('t1'), title: 'Next one' })] },
  ];
  const base = { task: open, title: 'Write intro', weeks, currentWeekKey: curKey };
  eq(
    taskGoalChoiceIssue({ ...base, choice: { kind: 'new', week: curKey } }),
    'This task is already a goal next week.',
    'W10 linked next week -> no second goal this week'
  );
  eq(
    taskGoalChoiceIssue({ ...base, choice: { kind: 'link', week: curKey, goalId: 'm1' } }),
    'This task is already a goal next week.',
    'W10 linked next week -> no link this week'
  );
  eq(taskGoalChoiceIssue({ ...base, choice: { kind: 'new', week: curKey }, unlinking: ['n1'] }), null, 'W10 move: the same save unlinks it');
  const sameWeek = [{ key: curKey, label: 'This week', goals: [goal('g1', { ...linkTo('t1'), title: 'Old' }), goal('m1', { title: 'Manual' })] }, { key: nextKey, label: 'Next week', goals: [] }];
  eq(
    taskGoalChoiceIssue({ ...base, weeks: sameWeek, choice: { kind: 'link', week: curKey, goalId: 'm1' }, unlinking: ['g1'] }),
    null,
    'W10 move inside one week (link a manual goal there)'
  );
  eq(
    taskGoalChoiceIssue({ ...base, weeks: sameWeek, choice: { kind: 'link', week: curKey, goalId: 'm1' } }),
    'This task is already a goal this week.',
    'W10 without the unlink: refused'
  );
  eq(
    taskGoalChoiceIssue({ ...base, weeks: sameWeek, task: doneNow, choice: { kind: 'new', week: nextKey }, unlinking: ['g1'] }),
    "This task is already finished, so it can't be a goal next week.",
    'W10 finished task still cannot move to next week'
  );
  eq(liveTaskGoalWeek('t1', weeks)?.key, nextKey, 'W10 live goal found next week');
  eq(liveTaskGoalWeek('t1', weeks, 'n1'), undefined, 'W10 ignored goal does not count');
  eq(liveTaskGoalWeek('t1', [{ key: curKey, goals: [goal('a1', { ...linkTo('t1'), archived: true })] }]), undefined, 'W10 archived goal does not count');
  console.log('ok W10 one live goal across this week and next week');
}

// W11
{
  const weeks = [
    { key: curKey, label: 'This week', goals: [goal('m1', { title: 'Manual' })] },
    { key: nextKey, label: 'Next week', goals: [] },
  ];
  const unlink: TaskGoalChoice = { kind: 'unlink', week: curKey, goalId: 'g1' };
  eq(taskMoveConfirmText([unlink], weeks, 'Write intro'), '', 'W11 plain unlink: no move line');
  eq(taskMoveConfirmText([unlink, { kind: 'new', week: nextKey }], weeks, 'Write intro'), ' Then "Write intro" becomes a new goal next week.', 'W11 move to a new goal');
  eq(taskMoveConfirmText([unlink, { kind: 'link', week: curKey, goalId: 'm1' }], weeks, 'Write intro'), ' Then the task follows "Manual" this week.', 'W11 move to a manual goal');
  console.log('ok W11 move line');
}

console.log('taskWeeklyGoal: all passed');
