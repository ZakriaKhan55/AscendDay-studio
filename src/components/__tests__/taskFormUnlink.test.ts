// Task edit form, weekly goal unlink (Mode B option 2, 2026-12-03), rendered with react-dom in the
// dom harness:
//   U1  a week whose goal follows the task shows its own field with "✓ Linked: "<goal>"" preselected
//       (no "Change it on Weekly goals" line); the other week keeps None / New goal / Link
//   U2  picking None there saves nothing and asks nothing yet; Save then opens the unlink confirm
//       (ticked today -> today's points line) instead of saving
//   U3  Cancel in the confirm: back to the form, nothing saved, form still open
//   U4  "Unlink and save": one save with the unlink choice for that week (task fields as typed)
//   U5  a task no goal follows keeps the one "Weekly goal" field (add/edit as before)
import { body, container, find, findAll, propsOf, textOf, type El } from './domTree';
import type { Task, WeeklyGoalItem } from '@/types';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const eq = (got: unknown, want: unknown, msg: string) =>
  assert(JSON.stringify(got) === JSON.stringify(want), `${msg}: got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
const wait = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

const React = await import('react');
const { createRoot } = await import('react-dom/client');
const { flushSync } = await import('react-dom');
const { TaskFormDialog } = await import('../projects/HierarchyForms');
const { keepLinkValue, taskGoalChoiceValue } = await import('@/lib/items/taskWeeklyGoal');
const { trustedNow } = await import('@/lib/time/clock');
const { offsetWeekKey, weekKey } = await import('@/lib/time/dates');

const now = trustedNow();
const curKey = weekKey(now);
const nextKey = offsetWeekKey(curKey, 1);
const created = new Date(now.getTime() - 3 * 86400_000).toISOString();
const doneAt = new Date(now.getTime() - 1000).toISOString();

const task: Task = { id: 't1', title: 'Write intro', priority: 'medium', subtasks: [], completed: true, completedAt: doneAt, createdAt: created } as Task;
const linkedGoal = {
  id: 'g1', title: 'Ship it', priority: 'high', linkedModule: 'task', linkedItemId: 't1', linkedMetricKey: 'task_progress', targetValue: 1,
  completed: true, done: true, completedAt: doneAt, createdAt: created,
} as WeeklyGoalItem;
const manualNext = { id: 'm2', title: 'Plan', priority: 'medium', linkedModule: 'none', completed: false, createdAt: created } as WeeklyGoalItem;
const goalWeeks = [
  { key: curKey, label: 'This week', goals: [linkedGoal] },
  { key: nextKey, label: 'Next week', goals: [manualNext] },
];

const saves: unknown[][] = [];
let closed = 0;
const root = createRoot(container());
const render = (editing: Task | null, weeks = goalWeeks) =>
  flushSync(() =>
    root.render(
      React.createElement(TaskFormDialog, {
        open: true, editing, projects: [], tasks: [task], goalWeeks: weeks,
        onClose: () => { closed++; },
        onSave: (payload, goals) => { saves.push([payload, goals]); },
      })
    )
  );
const byId = (id: string) => find((el) => el.getAttribute('id') === id, `#${id}`);
const dialogs = () => findAll((el) => el.getAttribute('role') === 'dialog');
const confirmDialog = () => dialogs().find((d) => textOf(d).includes('Unlink weekly goal?'));
const submit = () => {
  const form = find((el) => el.tagName === 'FORM' && el.getAttribute('id') === 'pg-task-form', 'the task form');
  flushSync(() => (propsOf(form).onSubmit as (e: unknown) => void)({ preventDefault: () => undefined, currentTarget: { elements: [] } }));
};
const pick = (fieldId: string, value: string) => {
  const native = byId(`${fieldId}-native`);
  flushSync(() => (propsOf(native).onChange as (e: unknown) => void)({ target: { value }, currentTarget: { value } }));
};
const click = (el: El) => flushSync(() => (propsOf(el).onClick as () => void)());
const buttonIn = (scope: El, text: string) => {
  const hit = findAll((el) => el.tagName === 'BUTTON' && textOf(el).trim() === text && scope.contains(el))[0];
  if (!hit) throw new Error(`Assertion failed: button "${text}" in the dialog`);
  return hit;
};

render(task);
await wait();

// U1
const thisField = `pg-task-weekly-goal-${curKey}`;
const nextField = `pg-task-weekly-goal-${nextKey}`;
eq(textOf(byId(thisField)).trim(), '✓ Linked: "Ship it"', 'U1 linked week shows the goal, ticked label, preselected');
eq(propsOf(byId(`${thisField}-native`)).value, keepLinkValue(curKey, 'g1'), 'U1 linked value selected');
assert(textOf(body).includes("This week's goal") && textOf(body).includes("Next week's goal"), 'U1 one field per week');
assert(!textOf(body).includes('Change it on Weekly goals'), 'U1 old status line gone');
eq(textOf(byId(nextField)).trim(), 'None', 'U1 other week starts at None');
const nextOptions = findAll((el) => el.tagName === 'OPTION' && byId(`${nextField}-native`).contains(el)).map((o) => textOf(o));
eq(nextOptions, ['None', 'New goal next week', 'Link "Plan" (next week)'], 'U1 other week keeps the usual choices');
const thisOptions = findAll((el) => el.tagName === 'OPTION' && byId(`${thisField}-native`).contains(el)).map((o) => textOf(o));
eq(thisOptions, ['✓ Linked: "Ship it"', 'None'], 'U1 linked week offers only the link and None');
console.log('ok U1 linked week preselected');

// U2
const unlinkValue = taskGoalChoiceValue({ kind: 'unlink', week: curKey, goalId: 'g1' });
pick(thisField, unlinkValue);
await wait();
eq(textOf(byId(thisField)).trim(), 'None', 'U2 None picked');
assert(!confirmDialog() && saves.length === 0, 'U2 picking None neither asks nor saves');
submit();
await wait();
const confirm = confirmDialog();
assert(Boolean(confirm), 'U2 Save with an unlink opens the confirm');
assert(textOf(confirm!).includes('the points it earned today come off'), 'U2 ticked today: confirm says today’s points come off');
assert(textOf(confirm!).includes('"Ship it" stays on Weekly goals with its name'), 'U2 confirm: goal stays, keeps its name');
eq(saves.length, 0, 'U2 nothing saved before the confirm');
console.log('ok U2 None + Save asks first');

// U3
click(buttonIn(confirm!, 'Cancel'));
await wait(300);
assert(!confirmDialog(), 'U3 confirm closed');
eq([saves.length, closed], [0, 0], 'U3 Cancel: nothing saved, form still open');
eq(propsOf(byId(`${thisField}-native`)).value, unlinkValue, 'U3 the form keeps the None choice');
console.log('ok U3 Cancel saves nothing');

// U4
submit();
await wait();
click(buttonIn(confirmDialog()!, 'Unlink and save'));
await wait();
eq(saves.length, 1, 'U4 one save');
const [payload, goals] = saves[0] as [{ title: string }, unknown];
eq(payload.title, 'Write intro', 'U4 task fields as typed');
eq(goals, [{ kind: 'unlink', week: curKey, goalId: 'g1' }, { kind: 'none' }], 'U4 unlink this week, next week unchanged');
eq(closed, 1, 'U4 form closes after the save');
console.log('ok U4 Unlink and save');

// U5
flushSync(() => root.unmount());
await wait(300);
const root2 = createRoot(container());
flushSync(() =>
  root2.render(
    React.createElement(TaskFormDialog, {
      open: true, editing: { ...task, id: 't2', title: 'Other' } as Task, projects: [], tasks: [task], goalWeeks,
      onClose: () => undefined, onSave: () => undefined,
    })
  )
);
await wait();
assert(findAll((el) => el.getAttribute('id') === 'pg-task-weekly-goal').length === 1, 'U5 one "Weekly goal" field');
assert(findAll((el) => el.getAttribute('id') === thisField).length === 0, 'U5 no per-week fields');
console.log('ok U5 no link: one field as before');
flushSync(() => root2.unmount());

console.log('taskFormUnlink: all passed');
(globalThis as unknown as { process: { exit: (code: number) => never } }).process.exit(0);
