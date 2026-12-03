// Weekly goals form, "A task" picker (rules v2, 2026-12-03: one task = one live goal across this
// week and next week), rendered with react-dom in the dom harness:
//   G1  a task followed by a goal NEXT week is listed "(already a goal)" and disabled in this week's
//       picker; a task followed by nothing stays enabled
//   G2  saving a goal this week for that task (e.g. a stale pick) is refused on the field with
//       "This task is already a goal next week." and nothing is saved
//   G3  editing the goal that already follows the task (next week) keeps its own task: no refusal
import { body, container, find, findAll, propsOf, textOf } from './domTree';
import type { AppState, Task, WeeklyGoalItem } from '@/types';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const eq = (got: unknown, want: unknown, msg: string) =>
  assert(JSON.stringify(got) === JSON.stringify(want), `${msg}: got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
const wait = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

const React = await import('react');
const { createRoot } = await import('react-dom/client');
const { flushSync } = await import('react-dom');
const { GoalFormDialog } = await import('../weekly/GoalFormDialog');
const { DEFAULT_STATE } = await import('@/types');
const { trustedNow } = await import('@/lib/time/clock');
const { offsetWeekKey, weekKey } = await import('@/lib/time/dates');

const now = trustedNow();
const curKey = weekKey(now);
const nextKey = offsetWeekKey(curKey, 1);
const created = new Date(now.getTime() - 3 * 86400_000).toISOString();

const linkedTask = { id: 't1', title: 'Write intro', priority: 'medium', subtasks: [], completed: false, createdAt: created } as Task;
const freeTask = { id: 't2', title: 'Plan launch', priority: 'medium', subtasks: [], completed: false, createdAt: created } as Task;
const nextGoal = {
  id: 'n1', title: 'Write intro', priority: 'medium', linkedModule: 'task', linkedItemId: 't1', linkedMetricKey: 'task_progress', targetValue: 1,
  completed: false, createdAt: created,
} as WeeklyGoalItem;
const state = {
  ...DEFAULT_STATE,
  tasks: [linkedTask, freeTask],
  projects: [],
  weeklyGoals: [{ id: 'w-next', weekKey: nextKey, goals: [nextGoal], reflections: [], createdAt: created }],
} as AppState;

const saves: unknown[] = [];
const root = createRoot(container());
const render = (props: Record<string, unknown>) =>
  flushSync(() =>
    root.render(
      React.createElement(GoalFormDialog, {
        open: true, editing: null, state, weekGoals: [], weekText: 'this week', weekKey: curKey,
        onClose: () => undefined, onSave: (p: unknown) => { saves.push(p); }, onNavigate: () => undefined,
        ...props,
      } as never)
    )
  );
const byId = (id: string) => find((el) => el.getAttribute('id') === id, `#${id}`);
const submit = () => {
  const form = find((el) => el.tagName === 'FORM' && el.getAttribute('id') === 'weekly-goal-form', 'the weekly goal form');
  flushSync(() => (propsOf(form).onSubmit as (e: unknown) => void)({ preventDefault: () => undefined, currentTarget: { elements: [] } }));
};

// G1 + G2: a new goal this week, prefilled with the task already followed next week.
render({ initial: { title: 'Write intro', linkedModule: 'task', linkedItemId: 't1', linkedMetricKey: 'task_progress', targetValue: 1 } });
await wait();
const options = findAll((el) => el.tagName === 'OPTION' && byId('goal-task-item-native').contains(el));
const opt = (id: string) => options.find((o) => o.getAttribute('value') === id)!;
assert(textOf(opt('t1')).includes('(already a goal)'), 'G1 task linked next week is marked');
assert(opt('t1').hasAttribute('disabled') || Boolean(propsOf(opt('t1')).disabled), 'G1 task linked next week is disabled');
assert(!textOf(opt('t2')).includes('(already a goal)'), 'G1 free task is not marked');
console.log('ok G1 picker marks a task followed next week');

submit();
await wait();
assert(textOf(body).includes('This task is already a goal next week.'), 'G2 refused on the field');
eq(saves.length, 0, 'G2 nothing saved');
console.log('ok G2 one live goal enforced on save');

// G3: editing next week's own goal keeps its task.
flushSync(() => root.unmount());
await wait(300);
const root2 = createRoot(container());
flushSync(() =>
  root2.render(
    React.createElement(GoalFormDialog, {
      open: true, editing: nextGoal, state, weekGoals: [nextGoal], weekText: 'next week', weekKey: nextKey,
      onClose: () => undefined, onSave: (p: unknown) => { saves.push(p); }, onNavigate: () => undefined,
    } as never)
  )
);
await wait();
const form2 = find((el) => el.tagName === 'FORM' && el.getAttribute('id') === 'weekly-goal-form', 'the weekly goal form');
flushSync(() => (propsOf(form2).onSubmit as (e: unknown) => void)({ preventDefault: () => undefined, currentTarget: { elements: [] } }));
await wait();
assert(!textOf(body).includes('This task is already a goal'), 'G3 own goal keeps its task');
eq(saves.length, 1, 'G3 saved');
console.log('ok G3 editing the linked goal itself is fine');
flushSync(() => root2.unmount());

console.log('goalFormTaskOneLive: all passed');
(globalThis as unknown as { process: { exit: (code: number) => never } }).process.exit(0);
