import type { Task, WeeklyGoalItem } from '@/types';
import { getWeekDates } from '../time/dates';
import { getWeeklyGoalCompletionTime } from '../points/pointsConfig';
import { nameTaken } from './uniqueNames';
import { taskWeekState } from './linkedGoalMetrics';

/**
 * Weekly goal <-> task link rules shared by the Weekly goals form and the task form (1.10.0+).
 * One goal per task in a week; a task finished before a week (or finished now, for next week)
 * can't become that week's goal, because it would never tick.
 */

/** Why a task can't be a goal of one week: already linked there, or already finished for it. */
export type TaskWeekIssue = 'taken' | 'finished' | null;

export function taskWeekIssue(
  task: Pick<Task, 'id' | 'completed' | 'completedAt'>,
  week: { key: string; goals: WeeklyGoalItem[] },
  currentWeekKey: string,
  /** The goal being edited (it may keep its own task). */
  editingGoalId?: string
): TaskWeekIssue {
  if (week.goals.some((g) => !g.archived && g.linkedModule === 'task' && g.linkedItemId === task.id && g.id !== editingGoalId)) return 'taken';
  const when = taskWeekState(task, getWeekDates(week.key).dateStrings);
  if (when === 'open' || (when === 'done' && week.key === currentWeekKey)) return null;
  return 'finished';
}

/** The fields that make a goal follow a task (the same ones the Weekly goals form saves). */
export const taskLinkFields = (taskId: string): Pick<WeeklyGoalItem, 'linkedModule' | 'linkedItemId' | 'linkedMetricKey' | 'targetValue' | 'unit'> => ({
  linkedModule: 'task',
  linkedItemId: taskId,
  linkedMetricKey: 'task_progress',
  targetValue: 1,
  unit: undefined,
});

/**
 * The fields a goal gets when it stops following its task: what the Weekly goals edit form saves
 * when Progress from goes from "A task" to "I update it myself" (a task goal's hidden Target is 1,
 * its Count "times"). Title, notes and priority stay. Saved with the same store action, so its
 * un-link rule applies (un-ticks, linkEditedAt, progress back to 0).
 */
export const taskUnlinkFields = (): Pick<WeeklyGoalItem, 'linkedModule' | 'linkedItemId' | 'linkedMetricKey' | 'targetValue' | 'unit'> => ({
  linkedModule: 'none',
  linkedItemId: undefined,
  linkedMetricKey: undefined,
  targetValue: 1,
  unit: 'times',
});

/** A week the task form can put its task in: "This week" / "Next week" and that week's goals. */
export interface TaskGoalWeek {
  key: string;
  label: string;
  goals: WeeklyGoalItem[];
}

/**
 * The task form's "Weekly goal" choice: none (no change), a new goal in a week, an existing goal to
 * link, or (a week whose goal already follows the task) unlink that goal.
 */
export type TaskGoalChoice =
  | { kind: 'none' }
  | { kind: 'new'; week: string }
  | { kind: 'link'; week: string; goalId: string }
  | { kind: 'unlink'; week: string; goalId: string };

export const taskGoalChoiceValue = (c: TaskGoalChoice): string =>
  c.kind === 'none' ? '' : c.kind === 'new' ? `new:${c.week}` : `${c.kind}:${c.week}:${c.goalId}`;

/** The value of a linked week's "✓ Linked" option: the goal keeps following the task (no change). */
export const keepLinkValue = (week: string, goalId: string): string => `linked:${week}:${goalId}`;

export function parseTaskGoalChoice(value: string): TaskGoalChoice {
  const [kind, week, goalId] = value.split(':');
  if (kind === 'new' && week) return { kind: 'new', week };
  if (kind === 'link' && week && goalId) return { kind: 'link', week, goalId };
  if (kind === 'unlink' && week && goalId) return { kind: 'unlink', week, goalId };
  // 'linked:…' (keep the link) and anything else: no change.
  return { kind: 'none' };
}

/** Goals a task can be linked to: live goals updated by hand (a linked goal already follows something). */
export const linkableGoals = (goals: WeeklyGoalItem[]): WeeklyGoalItem[] =>
  goals.filter((g) => !g.archived && (!g.linkedModule || g.linkedModule === 'none'));

/** The goal of this week list that already follows the task (the task form offers ✓ Linked or None for it). */
export const goalLinkingTask = (goals: WeeklyGoalItem[], taskId: string | undefined): WeeklyGoalItem | undefined =>
  taskId ? goals.find((g) => !g.archived && g.linkedModule === 'task' && g.linkedItemId === taskId) : undefined;

/**
 * What stops the task form's weekly goal choice, as the message shown under the field (null = fine).
 * `task` is the task as it will be after the save (its completion as the store will derive it).
 */
export function taskGoalChoiceIssue(args: {
  choice: TaskGoalChoice;
  task: Pick<Task, 'id' | 'completed' | 'completedAt'>;
  /** The new goal's name (the task title). */
  title: string;
  weeks: TaskGoalWeek[];
  currentWeekKey: string;
}): string | null {
  const { choice, task, title, weeks, currentWeekKey } = args;
  if (choice.kind === 'none') return null;
  const week = weeks.find((w) => w.key === choice.week);
  // The week turned past while the form was open (or never was offered). Past weeks are read-only.
  if (!week || choice.week < currentWeekKey) return 'This week is over. Choose again.';
  // Unlinking needs nothing else: a goal that no longer follows the task is simply left alone.
  if (choice.kind === 'unlink') return null;
  const weekText = week.label.toLowerCase();
  const issue = taskWeekIssue(task, week, currentWeekKey);
  if (issue === 'taken') return `This task is already a goal ${weekText}.`;
  if (issue === 'finished') return `This task is already finished, so it can't be a goal ${weekText}.`;
  if (choice.kind === 'new') {
    return nameTaken(title, week.goals) ? `You already have a goal with this name ${weekText}.` : null;
  }
  const goal = week.goals.find((g) => g.id === choice.goalId && !g.archived);
  if (!goal) return 'This goal is no longer there.';
  if (goal.linkedModule && goal.linkedModule !== 'none') return 'This goal already tracks something else.';
  return null;
}

/** A week's goal the save will unlink: an unlink choice whose goal still follows the task right now. */
export interface PendingUnlink {
  week: TaskGoalWeek;
  goal: WeeklyGoalItem;
}

export function pendingUnlinks(choices: TaskGoalChoice[], weeks: TaskGoalWeek[], taskId: string | undefined): PendingUnlink[] {
  return choices.flatMap((c) => {
    if (c.kind !== 'unlink') return [];
    const week = weeks.find((w) => w.key === c.week);
    const goal = week && goalLinkingTask(week.goals, taskId);
    return week && goal && goal.id === c.goalId ? [{ week, goal }] : [];
  });
}

/**
 * The unlink confirm's text, from the store's un-link rule (any tick is taken off, progress back
 * to 0) and the server's points rule (ascend_recompute_weekly_goal_awards: a goal ticked before
 * today keeps its points; one ticked today loses them).
 */
export function taskUnlinkConfirmText(unlinks: PendingUnlink[], todayStartMs: number): string {
  return unlinks
    .map(({ week, goal }) => {
      const head = `${week.label}'s goal "${goal.title}" stays on Weekly goals with its name, as a goal you update yourself. Its progress starts again at 0.`;
      if (!(goal.completed || goal.done)) return head;
      return getWeeklyGoalCompletionTime(goal) >= todayStartMs
        ? `${head} It's ticked, so it unticks and the points it earned today come off.`
        : `${head} It's ticked, so it unticks. The points it earned on an earlier day stay.`;
    })
    .join(' ');
}

/** The store actions a task save with a weekly goal uses (the same ones the task row and Weekly goals use). */
export interface TaskGoalStore {
  createTask: (data: Pick<Task, 'title' | 'description' | 'projectId' | 'dueDate' | 'priority' | 'subtasks'> & { completed?: boolean }) => Task;
  updateTask: (id: string, updates: Partial<Omit<Task, 'id' | 'createdAt'>>) => void;
  addWeeklyGoalItem: (week: string, goal: Partial<WeeklyGoalItem>) => void;
  updateWeeklyGoalItem: (week: string, goalId: string, updates: Partial<WeeklyGoalItem>) => void;
  syncLinkedWeeklyGoals: () => void;
}

/**
 * Saves a task from the task form and then its weekly goal choices (one per week at most): a new
 * goal named after the task (Add to weekly goals' path), an existing goal turned into a goal that
 * follows it, or a linked goal unlinked. Link and unlink use the Weekly goals edit path
 * (updateWeeklyGoalItem: a link change un-ticks the goal and stamps linkEditedAt). Unlinks go first,
 * so the task save never ticks a goal that is leaving it. All in one event, so React makes it one
 * state change and one save. The form has already checked the choices (taskGoalChoiceIssue) and
 * asked before an unlink.
 */
export function saveTaskWithWeeklyGoal(
  store: TaskGoalStore,
  editing: Pick<Task, 'id'> | null,
  payload: Pick<Task, 'title' | 'description' | 'projectId' | 'dueDate' | 'priority' | 'subtasks'>,
  choices: TaskGoalChoice[]
): string {
  for (const c of choices) if (c.kind === 'unlink') store.updateWeeklyGoalItem(c.week, c.goalId, taskUnlinkFields());
  let taskId: string;
  if (editing) {
    store.updateTask(editing.id, payload);
    taskId = editing.id;
  } else {
    taskId = store.createTask({ ...payload, completed: false }).id;
  }
  const adds = choices.filter((c) => c.kind === 'new' || c.kind === 'link');
  if (adds.length === 0) return taskId;
  for (const c of adds) {
    if (c.kind === 'new') {
      store.addWeeklyGoalItem(c.week, { title: payload.title, targetDescription: '', priority: payload.priority || 'medium', ...taskLinkFields(taskId) });
    } else if (c.kind === 'link') {
      store.updateWeeklyGoalItem(c.week, c.goalId, taskLinkFields(taskId));
    }
  }
  // A task already done this week ticks its goal at once.
  store.syncLinkedWeeklyGoals();
  return taskId;
}
