import { AppState, ReadingLog, Task, UserBook, WeeklyGoalItem, WorkoutLog } from '@/types';
import { addDays, parseDate, weekKey } from '../time/dates';
import { PAGES_PER_CHAPTER_TENTH, countedReadingAmounts, isChapterBook, logUnit, readingAmountPages, snapReadingAmount } from '../points/readingAwards';
import { workoutMeasureOf, workoutTypeKey, type WorkoutMeasure } from '../content/workoutTypes';
import { findDrill, logDrillCount, parseDrillMetricKey } from '../content/skillDrills';

export type LinkedModule = 'habit' | 'exercise' | 'reading' | 'skill' | 'task';

export type MetricKey =
  | 'days_completed'
  | 'workouts_logged'
  | 'minutes_exercised'
  | 'reps_logged'
  | 'sets_logged'
  | 'distance_km'
  | 'pages_read'
  | 'chapters_read'
  | 'minutes_practiced'
  | 'sessions_logged'
  /** Stored as 'drill_count:<drillId>' (one drill of the linked skill). */
  | 'drill_count'
  /** One task of Projects & Goals: its done subtasks (none: the task itself). */
  | 'task_progress';

/** One log's part in a goal: the log (habit: the ticked day or week key), when it was made, how much it adds. */
export interface MetricEntry {
  id: string;
  at: string;
  value: number;
}

export interface LinkedGoalMetricDefinition {
  key: MetricKey;
  label: string;
  /** The week's logs that count toward the goal. Progress is their sum; completion is where the sum reaches the target. */
  entries: (state: AppState, item: WeeklyGoalItem, dateStrings: string[]) => MetricEntry[];
  /** A live target read from the linked item (a task: its subtask count), used instead of the goal's targetValue. */
  target?: (state: AppState, item: WeeklyGoalItem) => number;
}

/** A log with no createdAt counts at the start of its day. */
const dayInstant = (date: string): string => parseDate(date)?.toISOString() || `${date}T12:00:00.000Z`;

const weekWorkouts = (state: AppState, item: WeeklyGoalItem, dateStrings: string[]): WorkoutLog[] => {
  const typeKey = workoutTypeKey(item.linkedItemId);
  return (state.workouts || []).filter(
    (w) => dateStrings.includes(w.date) && (!typeKey || workoutTypeKey(w.type) === typeKey)
  );
};

const workoutEntries = (value: (w: WorkoutLog) => number) => (state: AppState, item: WeeklyGoalItem, dateStrings: string[]): MetricEntry[] =>
  weekWorkouts(state, item, dateStrings).map((w) => ({ id: w.id, at: w.createdAt || dayInstant(w.date), value: value(w) }));

const loggedAmount = (measure: WorkoutMeasure) => (w: WorkoutLog): number =>
  workoutMeasureOf(w) === measure && typeof w.amount === 'number' && !isNaN(w.amount) ? w.amount : 0;

/** The library book a goal follows (by its id or the catalogue id it was added from). */
export const linkedBook = (state: Pick<AppState, 'libraryBooks'>, bookId: string | undefined): UserBook | undefined =>
  bookId ? (state.libraryBooks || []).find((b) => b.id === bookId || b.linkedBookId === bookId) : undefined;

/**
 * Reading logs of the week for a goal, each in its own unit (logUnit). A goal counts its logs (one
 * book's, or every book's for a goal on any book) in the goal's unit: a log in the other unit counts
 * converted (1 chapter = 20 pages; pages count in tenths of a chapter, 0.1 per 2 pages, as they add
 * up), as in the Last 7 days chart and points (2026-12-02). Chapter amounts are snapped to tenths
 * (snapReadingAmount). A log whose book is gone counts in its own unit, else as pages.
 * Finish logs count (Zakria 2026-10-19). Each log adds what it counts
 * (countedReadingAmounts): pages logged again from the same place (two devices) count once, as for
 * points; older logs count in full.
 */
const readingEntries = (chapters: boolean) => (state: AppState, item: WeeklyGoalItem, dateStrings: string[]): MetricEntry[] => {
  const books = new Map((state.libraryBooks || []).filter(Boolean).map((b) => [b.id, b]));
  const unitOf = (l: ReadingLog) => logUnit(l, books.get(l.bookId ?? ''));
  const logs = (state.readingLogs || []).filter((l) => l && dateStrings.includes(l.date));
  const counted = countedReadingAmounts(logs, state.libraryBooks || []);
  const amountOf = (l: ReadingLog) => counted.get(l) ?? 0;
  const entry = (l: ReadingLog, value: number): MetricEntry => ({ id: l.id, at: l.createdAt || dayInstant(l.date), value });
  const book = item.linkedItemId ? linkedBook(state, item.linkedItemId) : undefined;
  const ids = new Set([item.linkedItemId, book?.id, book?.linkedBookId].filter(Boolean));
  const own = item.linkedItemId ? logs.filter((l) => Boolean(l.bookId && ids.has(l.bookId))) : logs;
  if (!chapters) {
    return own.map((l) => entry(l, readingAmountPages(amountOf(l), unitOf(l))));
  }
  // A chapters goal: pages logs add 0.1 chapter each time their running total (in time order) passes 2 more pages.
  let pages = 0;
  return own
    .map((l) => ({ l, e: entry(l, snapReadingAmount(amountOf(l), 'chapters')) }))
    .sort((a, b) => (a.e.at < b.e.at ? -1 : a.e.at > b.e.at ? 1 : 0))
    .map(({ l, e }) => {
      if (unitOf(l) === 'chapters') return e;
      const before = Math.floor(pages / PAGES_PER_CHAPTER_TENTH);
      pages += amountOf(l);
      return { ...e, value: (Math.floor(pages / PAGES_PER_CHAPTER_TENTH) - before) / 10 };
    });
};

const skillEntries = (value: (minutes: number) => number) => (state: AppState, item: WeeklyGoalItem, dateStrings: string[]): MetricEntry[] =>
  (state.skillLogs || [])
    .filter((l) => dateStrings.includes(l.date) && (!item.linkedItemId || l.skillId === item.linkedItemId))
    .map((l) => ({ id: l.id, at: l.createdAt || dayInstant(l.date), value: value(l.durationMinutes || 0) }));

/** The week's logs of the goal's skill that counted the drill, each adding its count. */
const drillEntries = (drillId: string) => (state: AppState, item: WeeklyGoalItem, dateStrings: string[]): MetricEntry[] =>
  (state.skillLogs || [])
    .filter((l) => dateStrings.includes(l.date) && l.skillId === item.linkedItemId)
    .map((l) => ({ id: l.id, at: l.createdAt || dayInstant(l.date), value: logDrillCount(l, drillId) }))
    .filter((e) => e.value > 0);

/** The task a goal is linked to, when it is on this device. */
export const linkedTask = (state: Pick<AppState, 'tasks'>, taskId: string | undefined): Task | undefined =>
  taskId ? (state.tasks || []).find((t) => t.id === taskId) : undefined;

/** A task's goal target: its subtasks, or 1 (the task itself) when it has none. */
export const taskTarget = (task: Pick<Task, 'subtasks'> | undefined): number => (task?.subtasks || []).length || 1;

/** What a task goal counts: "subtasks", or "task" for a task without subtasks. */
export const taskUnit = (task: Pick<Task, 'subtasks'> | undefined): string => ((task?.subtasks || []).length > 0 ? 'subtasks' : 'task');

/**
 * Where a task stands for one week (dateStrings = the week's days): open; done inside the week
 * (completedAt in it); finished before the week started (also a task completed before completedAt
 * existed, 1.10.0); or finished after the week ended. Only "done" counts as achieved for that week,
 * so one finish never ticks goals in two weeks.
 */
export type TaskWeekState = 'open' | 'done' | 'before' | 'after';
export function taskWeekState(task: Pick<Task, 'completed' | 'completedAt'>, dateStrings: string[]): TaskWeekState {
  if (!task.completed) return 'open';
  const at = task.completedAt ? Date.parse(task.completedAt) : NaN;
  const start = parseDate(dateStrings[0])?.getTime();
  const last = dateStrings[dateStrings.length - 1];
  const end = last ? parseDate(addDays(last, 1))?.getTime() : undefined;
  if (!Number.isFinite(at) || start === undefined || at < start) return 'before';
  if (end !== undefined && at >= end) return 'after';
  return 'done';
}

/**
 * A task goal's one entry: the whole target at the moment the task was completed in the week;
 * otherwise its done subtasks, never the whole target (only finishing the task completes the goal).
 * A task finished before the week adds nothing.
 */
const taskEntries = (state: AppState, item: WeeklyGoalItem, dateStrings: string[]): MetricEntry[] => {
  const task = linkedTask(state, item.linkedItemId);
  if (!task) return [];
  const target = taskTarget(task);
  const when = taskWeekState(task, dateStrings);
  if (when === 'before') return [];
  if (when === 'done') return [{ id: task.id, at: task.completedAt!, value: target }];
  const done = Math.min((task.subtasks || []).filter((st) => st.completed).length, target - 1);
  return done > 0 ? [{ id: task.id, at: task.updatedAt || task.createdAt, value: done }] : [];
};

export const LINKED_GOAL_METRICS: Record<LinkedModule, LinkedGoalMetricDefinition[]> = {
  habit: [
    {
      key: 'days_completed',
      label: 'days',
      entries: (state, item, dateStrings) => {
        const habit = (state.habits || []).find((h) => h.id === item.linkedItemId);
        if (!habit || !habit.completions) return [];
        if (Array.isArray(habit.completions)) {
          // Defensive only: sanitizeState() turns legacy string[] completions into the map form.
          return (habit.completions as string[])
            .filter((d) => dateStrings.includes(d))
            .map((d) => ({ id: d, at: dayInstant(d), value: 1 }));
        }
        // A weekly habit's ticks are keyed by week (periodKey), not by day: it counts once a week.
        if (habit.frequency === 'weekly') {
          const start = parseDate(dateStrings[0]);
          const key = start ? weekKey(start) : '';
          const tick = key ? habit.completions[key] : undefined;
          return tick?.done ? [{ id: key, at: tick.updatedAt || dayInstant(dateStrings[0]), value: 1 }] : [];
        }
        return Object.entries(habit.completions)
          .filter(([date, c]) => c && c.done && dateStrings.includes(date))
          .map(([date, c]) => ({ id: date, at: c.updatedAt || dayInstant(date), value: 1 }));
      },
    },
  ],
  exercise: [
    { key: 'workouts_logged', label: 'workouts', entries: workoutEntries(() => 1) },
    { key: 'minutes_exercised', label: 'minutes', entries: workoutEntries((w) => w.durationMinutes || 0) },
    { key: 'reps_logged', label: 'reps', entries: workoutEntries(loggedAmount('reps')) },
    { key: 'sets_logged', label: 'sets', entries: workoutEntries(loggedAmount('sets')) },
    { key: 'distance_km', label: 'km', entries: workoutEntries(loggedAmount('km')) },
  ],
  reading: [
    { key: 'pages_read', label: 'pages', entries: readingEntries(false) },
    { key: 'chapters_read', label: 'chapters', entries: readingEntries(true) },
  ],
  skill: [
    { key: 'minutes_practiced', label: 'minutes', entries: skillEntries((minutes) => minutes) },
    { key: 'sessions_logged', label: 'sessions', entries: skillEntries(() => 1) },
  ],
  task: [{ key: 'task_progress', label: 'subtasks', entries: taskEntries, target: (state, item) => taskTarget(linkedTask(state, item.linkedItemId)) }],
};

/** The exercise metric that counts a workout measure. */
export const EXERCISE_METRIC_BY_MEASURE: Record<WorkoutMeasure, MetricKey> = {
  mins: 'minutes_exercised',
  reps: 'reps_logged',
  sets: 'sets_logged',
  km: 'distance_km',
};

/** The reading metric of a book: its own unit. */
export const readingMetricFor = (book: Pick<UserBook, 'unit'>): MetricKey => (isChapterBook(book) ? 'chapters_read' : 'pages_read');

/**
 * The metric a goal counts. A drill goal needs its skill and the drill (deleted or not) on this
 * device; otherwise it is a metric this build can't count yet, like an unknown key.
 */
function metricOf(item: WeeklyGoalItem, state: Pick<AppState, 'skills' | 'tasks'>): LinkedGoalMetricDefinition | undefined {
  if (!item.linkedModule || item.linkedModule === 'none' || !item.linkedMetricKey) return undefined;
  if (item.linkedModule === 'task') {
    const metric = LINKED_GOAL_METRICS.task.find((m) => m.key === item.linkedMetricKey);
    return metric && { ...metric, label: taskUnit(linkedTask(state, item.linkedItemId)) };
  }
  const drillId = parseDrillMetricKey(item.linkedMetricKey);
  if (drillId !== null) {
    if (item.linkedModule !== 'skill' || !item.linkedItemId) return undefined;
    const drill = findDrill((state.skills || []).find((s) => s.id === item.linkedItemId), drillId);
    return drill ? { key: 'drill_count', label: drill.unit, entries: drillEntries(drillId) } : undefined;
  }
  return LINKED_GOAL_METRICS[item.linkedModule as LinkedModule]?.find((m) => m.key === item.linkedMetricKey);
}

/** What a linked goal counts, as shown next to its numbers: its metric's unit (a reading goal keeps it when its book switches units); a drill goal in the drill's unit. */
export function linkedGoalUnit(item: WeeklyGoalItem, state: Pick<AppState, 'libraryBooks' | 'skills' | 'tasks'>): string | null {
  return metricOf(item, state)?.label ?? null;
}

/**
 * Whether the habit, book or skill a goal is linked to still exists (a drill goal: the drill too,
 * not deleted). Exercise goals follow a workout name, and a goal on "any" item follows them all,
 * so those are always live.
 */
export function linkedItemExists(item: WeeklyGoalItem, state: Pick<AppState, 'habits' | 'libraryBooks' | 'skills' | 'tasks'>): boolean {
  const id = item.linkedItemId;
  if (!id) return true;
  switch (item.linkedModule) {
    case 'habit':
      return (state.habits || []).some((h) => h.id === id);
    case 'reading':
      return Boolean(linkedBook(state, id));
    case 'skill': {
      const skill = (state.skills || []).find((s) => s.id === id);
      if (!skill) return false;
      const drillId = parseDrillMetricKey(item.linkedMetricKey);
      if (drillId === null) return true;
      const drill = findDrill(skill, drillId);
      return Boolean(drill && !drill.deletedAt);
    }
    case 'task':
      return Boolean(linkedTask(state, id));
    default:
      return true;
  }
}

/** A running total of entry values without float noise (ten 0.1-chapter logs reach exactly 1, not 0.9999999999999999). */
const addValue = (sum: number, value: number): number => Math.round((sum + value) * 1e6) / 1e6;

const sortedEntries = (entries: MetricEntry[]): MetricEntry[] =>
  [...entries].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

/**
 * The log whose running total (in time order) first reached the goal's target this week, or
 * undefined while the target is not reached. Its `at` is when the goal was achieved by its logs.
 */
export function linkedGoalCrossing(item: WeeklyGoalItem, state: AppState, dateStrings: string[]): MetricEntry | undefined {
  const metric = metricOf(item, state);
  if (!metric) return undefined;
  const target = metric.target ? metric.target(state, item) : item.targetValue && item.targetValue > 0 ? item.targetValue : 1;
  let sum = 0;
  for (const entry of sortedEntries(metric.entries(state, item, dateStrings))) {
    sum = addValue(sum, entry.value);
    if (sum >= target) return entry;
  }
  return undefined;
}

/** Whether a log a goal counts (or counted) is on this device: a log id, or a habit's day or week key. */
export function linkedEntryPresent(item: WeeklyGoalItem, state: AppState, entryId: string): boolean {
  switch (item.linkedModule) {
    case 'habit': {
      const habit = (state.habits || []).find((h) => h.id === item.linkedItemId);
      const completions = habit?.completions;
      if (!completions) return false;
      return Array.isArray(completions) ? (completions as string[]).includes(entryId) : entryId in completions;
    }
    case 'exercise':
      return (state.workouts || []).some((w) => w.id === entryId);
    case 'reading':
      return (state.readingLogs || []).some((l) => l.id === entryId);
    case 'skill':
      return (state.skillLogs || []).some((l) => l.id === entryId);
    case 'task':
      return Boolean(linkedTask(state, entryId));
    default:
      return false;
  }
}

export type GoalProgressResult =
  | {
      needsMetricSelection: true;
      current: 0;
      target: number;
      unit: null;
      percent: 0;
    }
  | {
      needsMetricSelection?: false;
      current: number;
      target: number;
      unit: string;
      percent: number;
      /** A task goal whose task was finished before this week: it never ticks in it. */
      finishedBefore?: boolean;
    };

/** Percent of the target, 100 only once it is reached (99.6% of 550 reps is not done). */
export const percentOf = (current: number, target: number): number =>
  current >= target ? 100 : Math.min(99, Math.max(0, Math.round((current / target) * 100)));

export function computeLinkedGoalProgress(
  item: WeeklyGoalItem,
  state: AppState,
  dateStrings: string[]
): GoalProgressResult {
  const target = item.targetValue && item.targetValue > 0 ? item.targetValue : 1;

  // Manual / unlinked goals
  if (!item.linkedModule || item.linkedModule === 'none') {
    const manual = item.manualProgress !== undefined ? item.manualProgress : (item.completed ? target : 0);
    return {
      needsMetricSelection: false,
      current: manual,
      target,
      unit: item.unit || 'times',
      percent: percentOf(manual, target),
    };
  }

  // No metric chosen yet, or one this build does not know.
  const metric = metricOf(item, state);
  if (!metric) {
    return {
      needsMetricSelection: true,
      current: 0,
      target,
      unit: null,
      percent: 0,
    };
  }

  const liveTarget = metric.target ? metric.target(state, item) : target;
  const current = metric.entries(state, item, dateStrings).reduce((sum, e) => addValue(sum, e.value), 0);
  const task = item.linkedModule === 'task' ? linkedTask(state, item.linkedItemId) : undefined;
  return {
    needsMetricSelection: false,
    current,
    target: liveTarget,
    unit: linkedGoalUnit(item, state) ?? metric.label,
    percent: percentOf(current, liveTarget),
    ...(task && taskWeekState(task, dateStrings) === 'before' ? { finishedBefore: true } : {}),
  };
}
