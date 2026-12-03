import type { Task, WeeklyGoalItem } from '@/types';
import { getWeekDates } from '../time/dates';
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

/** A week the task form can put its task in: "This week" / "Next week" and that week's goals. */
export interface TaskGoalWeek {
  key: string;
  label: string;
  goals: WeeklyGoalItem[];
}

/** The task form's "Weekly goal" choice: none, a new goal in a week, or an existing goal to link. */
export type TaskGoalChoice = { kind: 'none' } | { kind: 'new'; week: string } | { kind: 'link'; week: string; goalId: string };

export const taskGoalChoiceValue = (c: TaskGoalChoice): string =>
  c.kind === 'none' ? '' : c.kind === 'new' ? `new:${c.week}` : `link:${c.week}:${c.goalId}`;

export function parseTaskGoalChoice(value: string): TaskGoalChoice {
  const [kind, week, goalId] = value.split(':');
  if (kind === 'new' && week) return { kind: 'new', week };
  if (kind === 'link' && week && goalId) return { kind: 'link', week, goalId };
  return { kind: 'none' };
}

/** Goals a task can be linked to: live goals updated by hand (a linked goal already follows something). */
export const linkableGoals = (goals: WeeklyGoalItem[]): WeeklyGoalItem[] =>
  goals.filter((g) => !g.archived && (!g.linkedModule || g.linkedModule === 'none'));

/** The goal of this week list that already follows the task (shown read-only in the task form). */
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
  // The week turned past while the form was open (or never was offered).
  if (!week || choice.week < currentWeekKey) return 'This week is over. Choose again.';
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

/** The store actions a task save with a weekly goal uses (the same ones the task row and Weekly goals use). */
export interface TaskGoalStore {
  createTask: (data: Pick<Task, 'title' | 'description' | 'projectId' | 'dueDate' | 'priority' | 'subtasks'> & { completed?: boolean }) => Task;
  updateTask: (id: string, updates: Partial<Omit<Task, 'id' | 'createdAt'>>) => void;
  addWeeklyGoalItem: (week: string, goal: Partial<WeeklyGoalItem>) => void;
  updateWeeklyGoalItem: (week: string, goalId: string, updates: Partial<WeeklyGoalItem>) => void;
  syncLinkedWeeklyGoals: () => void;
}

/**
 * Saves a task from the task form and then its weekly goal choice: a new goal named after the task
 * (Add to weekly goals' path) or an existing goal turned into a goal that follows it (the Weekly goals
 * edit path: a new link un-ticks it and stamps linkEditedAt). All in one event, so React makes it one
 * state change and one save. The form has already checked the choice (taskGoalChoiceIssue).
 */
export function saveTaskWithWeeklyGoal(
  store: TaskGoalStore,
  editing: Pick<Task, 'id'> | null,
  payload: Pick<Task, 'title' | 'description' | 'projectId' | 'dueDate' | 'priority' | 'subtasks'>,
  choice: TaskGoalChoice
): string {
  let taskId: string;
  if (editing) {
    store.updateTask(editing.id, payload);
    taskId = editing.id;
  } else {
    taskId = store.createTask({ ...payload, completed: false }).id;
  }
  if (choice.kind === 'none') return taskId;
  if (choice.kind === 'new') {
    store.addWeeklyGoalItem(choice.week, { title: payload.title, targetDescription: '', priority: payload.priority || 'medium', ...taskLinkFields(taskId) });
  } else {
    store.updateWeeklyGoalItem(choice.week, choice.goalId, taskLinkFields(taskId));
  }
  // A task already done this week ticks its goal at once.
  store.syncLinkedWeeklyGoals();
  return taskId;
}
