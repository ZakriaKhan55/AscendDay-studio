// Task add/edit form, Weekly goal field (rules v2, 2026-12-03: ONE Select; one task = one live
// goal across this week and next week), rendered with react-dom in the dom harness:
//   U1  a task that follows a goal: the one "Weekly goal" field opens on `✓ Linked: "<goal>" (this
//       week)` preselected; options = ✓ Linked, None, New goal next week (none for the linked week),
//       Link "<manual goal>" (<week>); no per-week fields
//   U2  picking None saves and asks nothing yet; Save then opens the unlink confirm (ticked today ->
//       today's points line) instead of saving
//   U3  Cancel in the confirm: back to the form, nothing saved, form still open
//   U4  "Unlink and save": one save with the unlink only (task fields as typed)
//   U5  a task no goal follows: one field, None / New goal this week / New goal next week / Link ...,
//       None preselected; New goal saves without a confirm
//   U6  move: "New goal next week" on a linked task -> Save asks (old goal text + where the task
//       goes) -> one save: unlink this week's goal, then the new goal next week
//   U7  one live goal: the task is linked next week on another device after the form opened as
//       unlinked -> "New goal this week" is refused on the field, nothing saved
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

const field = 'pg-task-weekly-goal';
const optionsOf = (id: string) => findAll((el) => el.tagName === 'OPTION' && byId(`${id}-native`).contains(el)).map((o) => textOf(o));

// U1
eq(textOf(byId(field)).trim(), '✓ Linked: "Ship it" (this week)', 'U1 one field opens on the linked goal');
eq(propsOf(byId(`${field}-native`)).value, keepLinkValue(curKey, 'g1'), 'U1 linked value selected');
eq(findAll((el) => (el.getAttribute('id') || '').startsWith(`${field}-2`)).length, 0, 'U1 no per-week fields');
eq(optionsOf(field), ['✓ Linked: "Ship it" (this week)', 'None', 'New goal next week', 'Link "Plan" (next week)'], 'U1 options');
console.log('ok U1 one field, linked goal preselected');

// U2
const unlinkValue = taskGoalChoiceValue({ kind: 'unlink', week: curKey, goalId: 'g1' });
pick(field, unlinkValue);
await wait();
eq(textOf(byId(field)).trim(), 'None', 'U2 None picked');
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
eq(propsOf(byId(`${field}-native`)).value, unlinkValue, 'U3 the form keeps the None choice');
console.log('ok U3 Cancel saves nothing');

// U4
submit();
await wait();
click(buttonIn(confirmDialog()!, 'Unlink and save'));
await wait();
eq(saves.length, 1, 'U4 one save');
const [payload, goals] = saves[0] as [{ title: string }, unknown];
eq(payload.title, 'Write intro', 'U4 task fields as typed');
eq(goals, [{ kind: 'unlink', week: curKey, goalId: 'g1' }], 'U4 unlink only');
eq(closed, 1, 'U4 form closes after the save');
console.log('ok U4 Unlink and save');

const remount = (editing: Task | null, weeks = goalWeeks) => {
  flushSync(() => root.unmount());
  const r = createRoot(container());
  flushSync(() =>
    r.render(
      React.createElement(TaskFormDialog, {
        open: true, editing, projects: [], tasks: [task], goalWeeks: weeks,
        onClose: () => { closed++; },
        onSave: (p, g) => { saves.push([p, g]); },
      })
    )
  );
  return r;
};

// U5
saves.length = 0;
let r = remount({ ...task, id: 't2', title: 'Other', completed: false, completedAt: undefined } as Task);
await wait();
eq(findAll((el) => el.getAttribute('id') === field).length, 1, 'U5 one "Weekly goal" field');
eq(optionsOf(field), ['None', 'New goal this week', 'New goal next week', 'Link "Plan" (next week)'], 'U5 options');
eq(propsOf(byId(`${field}-native`)).value, '', 'U5 None preselected');
pick(field, taskGoalChoiceValue({ kind: 'new', week: curKey }));
await wait();
submit();
await wait();
assert(!confirmDialog(), 'U5 a new goal asks nothing');
eq(saves.length, 1, 'U5 saved');
eq((saves[0] as unknown[])[1], [{ kind: 'new', week: curKey }], 'U5 the new goal only');
console.log('ok U5 unlinked task: one field as before');

// U6
saves.length = 0;
flushSync(() => r.unmount());
await wait(300);
const root3 = createRoot(container());
flushSync(() =>
  root3.render(
    React.createElement(TaskFormDialog, {
      open: true, editing: { ...task, completed: false, completedAt: undefined } as Task, projects: [], tasks: [task], goalWeeks,
      onClose: () => undefined,
      onSave: (p, g) => { saves.push([p, g]); },
    })
  )
);
await wait();
pick(field, taskGoalChoiceValue({ kind: 'new', week: nextKey }));
await wait();
assert(textOf(body).includes('Moves the task when you save'), 'U6 move hint');
submit();
await wait();
const moveConfirm = confirmDialog();
assert(Boolean(moveConfirm), 'U6 a move asks first');
assert(textOf(moveConfirm!).includes('"Ship it" stays on Weekly goals'), 'U6 confirm: old goal stays');
assert(textOf(moveConfirm!).includes('Then "Write intro" becomes a new goal next week.'), 'U6 confirm: where the task goes');
eq(saves.length, 0, 'U6 nothing saved before the confirm');
click(buttonIn(moveConfirm!, 'Unlink and save'));
await wait();
eq(saves.length, 1, 'U6 one save');
eq((saves[0] as unknown[])[1], [{ kind: 'unlink', week: curKey, goalId: 'g1' }, { kind: 'new', week: nextKey }], 'U6 unlink then new goal next week');
console.log('ok U6 move to next week with confirm');

// U7
saves.length = 0;
flushSync(() => root3.unmount());
await wait(300);
const t3 = { ...task, id: 't3', title: 'Third', completed: false, completedAt: undefined } as Task;
const root4 = createRoot(container());
const render4 = (weeks: typeof goalWeeks) =>
  flushSync(() =>
    root4.render(
      React.createElement(TaskFormDialog, {
        open: true, editing: t3, projects: [], tasks: [task, t3], goalWeeks: weeks,
        onClose: () => undefined,
        onSave: (p, g) => { saves.push([p, g]); },
      })
    )
  );
render4(goalWeeks);
await wait();
pick(field, taskGoalChoiceValue({ kind: 'new', week: curKey }));
await wait();
// Another device links the task next week while the form is open.
render4([goalWeeks[0], { ...goalWeeks[1], goals: [...goalWeeks[1].goals, { ...manualNext, id: 'n3', title: 'Elsewhere', linkedModule: 'task', linkedItemId: 't3', linkedMetricKey: 'task_progress' } as WeeklyGoalItem] }]);
await wait();
submit();
await wait();
assert(textOf(body).includes('This task is already a goal next week.'), 'U7 refused on the field');
eq(saves.length, 0, 'U7 nothing saved');
console.log('ok U7 one live goal across both weeks');
flushSync(() => root4.unmount());

console.log('taskFormUnlink: all passed');
(globalThis as unknown as { process: { exit: (code: number) => never } }).process.exit(0);
