import { useMemo, useState } from 'react';
import type { AppState, WeeklyGoalItem, WeeklyGoalLinkedModule, WeeklyGoalPriority } from '@/types';
import { Dialog, FieldRow, Form, Input, NumberField, Select, Textarea, useFormController } from '@/components/ui/primitives';
import {
  EXERCISE_METRIC_BY_MEASURE,
  LINKED_GOAL_METRICS,
  linkedBook,
  linkedItemExists,
  linkedTask,
  readingMetricFor,
  type LinkedGoalMetricDefinition,
  type LinkedModule,
  type MetricKey,
} from '@/lib/items/linkedGoalMetrics';
import { workoutMeasureOf, workoutTypeKey, workoutTypeNames, type WorkoutMeasure } from '@/lib/content/workoutTypes';
import { pageLinkProps } from '@/lib/ui/pageLink';
import type { View } from '@/lib/app/views';
import { useUnsavedChanges } from '@/lib/ui/unsavedChanges';
import { toUserMessage } from '@/lib/app/userMessage';
import { nameTaken } from '@/lib/items/uniqueNames';
import { DRILL_WEEKLY_TARGET_MAX, drillMetricKey, findDrill, liveDrills, parseDrillMetricKey } from '@/lib/content/skillDrills';
import { getWeekDates, offsetWeekKey, parseDate, weekKey as weekKeyOf } from '@/lib/time/dates';
import { trustedNow } from '@/lib/time/clock';
import { liveTaskGoalWeek, taskWeekIssue } from '@/lib/items/taskWeeklyGoal';

export type GoalPayload = Pick<
  WeeklyGoalItem,
  'title' | 'targetDescription' | 'priority' | 'linkedModule' | 'linkedItemId' | 'linkedMetricKey' | 'targetValue' | 'unit'
>;

/** The item select's value for "Any workout / book / skill" (saved as no linked item: progress counts them all). */
const ANY_ITEM = '__any__';

/** Where a new target starts when the Count changes, so "5 workouts" never becomes "5 minutes". */
const DEFAULT_TARGET: Record<MetricKey, number> = {
  days_completed: 5,
  workouts_logged: 3,
  minutes_exercised: 150,
  reps_logged: 200,
  sets_logged: 15,
  distance_km: 10,
  pages_read: 100,
  chapters_read: 5,
  minutes_practiced: 150,
  sessions_logged: 3,
  drill_count: 50,
  task_progress: 1,
};

const MAX_TARGET = 100000;
/** A week has 7 days. */
const MAX_HABIT_DAYS = 7;

const MEASURE_LABEL: Record<WorkoutMeasure, string> = { mins: 'minutes', reps: 'reps', sets: 'sets', km: 'km' };

/** Where to add the first habit, book or skill when the list is empty. */
const EMPTY_LIST: Partial<Record<LinkedModule, { text: string; link: string; view: View }>> = {
  habit: { text: 'No habits yet.', link: 'Add a habit', view: 'habits' },
  reading: { text: 'No books in your library yet.', link: 'Add a book', view: 'reading' },
  skill: { text: 'No skills yet.', link: 'Add a skill', view: 'skills' },
  task: { text: 'No open tasks yet.', link: 'Add a task', view: 'projects-goals' },
};

/** Under "Progress from" (add and edit): any goal can follow a task. */
export const TASK_LINK_HINT = 'Choose "A task" to link any task from Projects & Goals. It ticks itself when the task is done.';

/** A week a new goal can go to (Projects & Goals: this week or next). */
export interface GoalWeekOption {
  key: string;
  /** "This week", "Next week". */
  label: string;
  /** That week's goals (unique names, tasks already linked). */
  goals: WeeklyGoalItem[];
}

/**
 * Add or edit one weekly goal. Mounted fresh for every open (the parent keys it), so the form
 * always starts from the goal being edited, from `initial` (a new goal another page set up, e.g. a
 * skill's drill) or from empty.
 */
export function GoalFormDialog({
  open,
  editing,
  initial,
  state,
  weekGoals,
  weekText,
  weekKey,
  weekOptions,
  onClose,
  onSave,
  onNavigate,
}: {
  open: boolean;
  editing: WeeklyGoalItem | null;
  /** Starting values for a new goal (ignored when editing). */
  initial?: Partial<GoalPayload>;
  state: AppState;
  /** The goals already in this week, so a new or renamed one can't repeat a name. */
  weekGoals: WeeklyGoalItem[];
  /** "this week", "next week": where a new goal goes. */
  weekText: string;
  /** The week the goal is in (default: this week): which tasks can be linked. */
  weekKey?: string;
  /** A new goal's week to choose from (shown as a Week field); overrides weekGoals, weekText and weekKey. */
  weekOptions?: GoalWeekOption[];
  onClose: () => void;
  /** Throws with a user-facing message when the store refuses the change. `week` = the week chosen. */
  onSave: (payload: GoalPayload, week: string) => void;
  /** Opens another page (the empty item list links to Habits, Reading or Skills). */
  onNavigate: (view: View) => void;
}) {
  // A new goal starts from `initial` the same way an edit starts from its goal.
  const source: Partial<GoalPayload> | null = editing ?? initial ?? null;
  const sourceLinked = Boolean(source?.linkedModule && source.linkedModule !== 'none');
  const [title, setTitle] = useState(source?.title ?? '');
  const [targetDescription, setTargetDescription] = useState(source?.targetDescription ?? '');
  const [priority, setPriority] = useState<WeeklyGoalPriority>(source?.priority ?? 'medium');
  const [linkedModule, setLinkedModule] = useState<WeeklyGoalLinkedModule>(source?.linkedModule || 'none');
  // A goal whose habit, book or skill was deleted starts with no item, so a live one is chosen.
  // A drill goal whose drill was deleted keeps its skill and only its Count is chosen again.
  const [linkedItemId, setLinkedItemId] = useState(() => {
    if (!source || !sourceLinked) return '';
    if (!source.linkedItemId) return ANY_ITEM;
    const item = { ...source, linkedMetricKey: undefined } as WeeklyGoalItem;
    return linkedItemExists(item, state) ? source.linkedItemId : '';
  });
  const [linkedMetricKey, setLinkedMetricKey] = useState(() => {
    const key = source?.linkedMetricKey ?? '';
    const drillId = parseDrillMetricKey(key);
    if (drillId === null) return key;
    const drill = findDrill(state.skills.find((s) => s.id === source?.linkedItemId), drillId);
    return drill && !drill.deletedAt ? key : '';
  });
  const [targetValue, setTargetValue] = useState<number>(source?.targetValue || 1);
  const [unit, setUnit] = useState(source?.unit || 'times');
  const currentWeekKey = weekKeyOf(trustedNow());
  const [week, setWeek] = useState(weekOptions?.[0]?.key ?? weekKey ?? currentWeekKey);
  const weekOption = weekOptions?.find((o) => o.key === week);
  const activeGoals = weekOption ? weekOption.goals : weekGoals;
  const activeWeekText = weekOption ? weekOption.label.toLowerCase() : weekText;
  const issues = useFormController();
  const form = useUnsavedChanges(
    open,
    [title, targetDescription, priority, linkedModule, linkedItemId, linkedMetricKey, targetValue, unit, week] as const,
    {
      key: `weekly-goal:${editing?.id ?? 'new'}`,
      restore: ([t, td, p, lm, li, lk, tv, u, wk]) => {
        setTitle(t);
        setTargetDescription(td);
        setPriority(p);
        setLinkedModule(lm);
        setLinkedItemId(li);
        setLinkedMetricKey(lk);
        setTargetValue(tv);
        setUnit(u);
        setWeek(wk);
      },
    }
  );

  const module = linkedModule === 'none' ? null : (linkedModule as LinkedModule);
  const isAny = linkedItemId === ANY_ITEM;
  const itemId = isAny ? '' : linkedItemId;

  // The Exercise page's workouts (history first, then its defaults); an edited goal keeps its own.
  const workoutTypes = useMemo(() => {
    const names = workoutTypeNames(state.workouts || []);
    const own = editing?.linkedModule === 'exercise' ? editing.linkedItemId?.trim() : '';
    return own && !names.some((n) => workoutTypeKey(n) === workoutTypeKey(own)) ? [...names, own] : names;
  }, [state.workouts, editing]);

  /** How a workout has been logged so far, most used measure first. */
  const workoutMeasures = (name: string): { measure: WorkoutMeasure; count: number }[] => {
    const key = workoutTypeKey(name);
    const counts = new Map<WorkoutMeasure, number>();
    for (const w of state.workouts || []) {
      if (workoutTypeKey(w.type) !== key) continue;
      const m = workoutMeasureOf(w);
      counts.set(m, (counts.get(m) || 0) + 1);
    }
    return Array.from(counts, ([measure, count]) => ({ measure, count })).sort((a, b) => b.count - a.count);
  };

  const habit = module === 'habit' ? state.habits.find((h) => h.id === itemId) : undefined;
  const weeklyHabit = habit?.frequency === 'weekly';
  const book = module === 'reading' ? linkedBook(state, itemId) : undefined;
  const skill = module === 'skill' ? state.skills.find((s) => s.id === itemId) : undefined;
  const drillId = parseDrillMetricKey(linkedMetricKey);
  const drill = drillId !== null ? findDrill(skill, drillId) : undefined;
  // Tasks a goal of this week can follow: open ones, and (this week only) ones finished in it.
  // Due this week first (soonest first), then newest first. One goal per task in a week.
  const weekDates = useMemo(() => getWeekDates(week).dateStrings, [week]);
  // One task = one live goal across this week and next week (Zakria 2026-12-03): their goals as
  // saved now, other than the form's own week (its goals are activeGoals).
  const liveWeeks = useMemo(
    () =>
      [
        { key: currentWeekKey, label: 'this week' },
        { key: offsetWeekKey(currentWeekKey, 1), label: 'next week' },
      ]
        .filter((w) => w.key !== week)
        .map((w) => ({ ...w, goals: (state.weeklyGoals || []).find((d) => d.weekKey === w.key)?.goals ?? [] })),
    [state.weeklyGoals, currentWeekKey, week]
  );
  const taskOptions = useMemo(() => {
    if (module !== 'task') return [];
    const ownTask = editing?.linkedModule === 'task' ? editing.linkedItemId : undefined;
    const taken = new Set(
      [...activeGoals, ...liveWeeks.flatMap((w) => w.goals)]
        .filter((g) => g.linkedModule === 'task' && g.linkedItemId && !g.archived && g.id !== editing?.id)
        .map((g) => g.linkedItemId)
    );
    const dueThisWeek = (t: { dueDate?: string }) => Boolean(t.dueDate && weekDates.includes(t.dueDate));
    return (state.tasks || [])
      // Open, or (this week only) done in it: the same rule the save checks (taskWeekIssue).
      .filter((t) => t.id === ownTask || taskWeekIssue(t, { key: week, goals: [] }, currentWeekKey) === null)
      .sort((a, b) => {
        const aDue = dueThisWeek(a);
        const bDue = dueThisWeek(b);
        if (aDue !== bDue) return aDue ? -1 : 1;
        if (aDue && bDue && a.dueDate !== b.dueDate) return a.dueDate! < b.dueDate! ? -1 : 1;
        return a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0;
      })
      .map((t) => {
        const project = t.projectId ? (state.projects || []).find((p) => p.id === t.projectId) : undefined;
        const due = dueThisWeek(t) ? parseDate(t.dueDate)?.toLocaleDateString('en-US', { weekday: 'short' }) : undefined;
        const already = taken.has(t.id);
        return {
          value: t.id,
          label: `${t.title}${project ? ` · ${project.title}` : ''}${due ? ` · due ${due}` : ''}${t.completed ? ' (done)' : ''}${already ? ' (already a goal)' : ''}`,
          disabled: already,
        };
      });
  }, [module, editing, activeGoals, liveWeeks, weekDates, week, currentWeekKey, state.tasks, state.projects]);
  const task = module === 'task' ? linkedTask(state, itemId) : undefined;
  // One goal per task in a week; a task finished for this week can't be chosen (its own goal may keep it).
  const taskIssue = task ? taskWeekIssue(task, { key: week, goals: activeGoals }, currentWeekKey, editing?.id) : null;
  const taskTaken = taskIssue === 'taken';
  // The task already follows a goal in the other of this week / next week.
  const taskLiveElsewhere = task && !taskTaken ? liveTaskGoalWeek(task.id, liveWeeks, editing?.id) : undefined;
  const taskFinished = taskIssue === 'finished' && !(editing?.linkedModule === 'task' && editing.linkedItemId === task?.id);
  const itemCount =
    module === 'habit'
      ? state.habits.length
      : module === 'reading'
        ? state.libraryBooks.length
        : module === 'skill'
          ? state.skills.length
          : module === 'task'
            ? taskOptions.length
            : 1;
  const emptyList = module && itemCount === 0 ? EMPTY_LIST[module] : undefined;

  // A goal on one book has just one Count: the unit it was set in (a new goal: the book's unit now).
  // It keeps that unit if the book later switches (linkedGoalMetrics converts the other unit's logs).
  const metricOptions: LinkedGoalMetricDefinition[] = !module
    ? []
    : module === 'reading' && book
      ? LINKED_GOAL_METRICS.reading.filter(
          (m) => m.key === (linkedMetricKey === 'pages_read' || linkedMetricKey === 'chapters_read' ? linkedMetricKey : readingMetricFor(book))
        )
      : module === 'skill' && skill
        ? [
            ...LINKED_GOAL_METRICS.skill,
            // Each live drill of the skill counts on its own: "Scales (reps)".
            ...liveDrills(skill).map((d) => ({ ...LINKED_GOAL_METRICS.skill[0], key: drillMetricKey(d.id) as MetricKey, label: `${d.name} (${d.unit})` })),
          ]
        : LINKED_GOAL_METRICS[module];

  /** The target a new Count starts at (a weekly habit is done once; a week has 7 days). */
  const defaultTarget = (key: string, weekly = weeklyHabit): number =>
    key === 'days_completed' && weekly ? 1 : parseDrillMetricKey(key) !== null ? DEFAULT_TARGET.drill_count : DEFAULT_TARGET[key as MetricKey] ?? 1;

  const chooseMetric = (key: string, weekly?: boolean) => {
    setLinkedMetricKey(key);
    setTargetValue(defaultTarget(key, weekly));
  };

  const chooseModule = (next: WeeklyGoalLinkedModule) => {
    setLinkedModule(next);
    setLinkedItemId('');
    if (next === 'none') {
      setLinkedMetricKey('');
      setTargetValue(1);
      return;
    }
    // A habit has one Count (days); the others wait for the item or a choice.
    const only = LINKED_GOAL_METRICS[next as LinkedModule];
    if (only.length === 1) chooseMetric(only[0].key, false);
    else setLinkedMetricKey('');
  };

  const chooseItem = (value: string) => {
    setLinkedItemId(value);
    const id = value === ANY_ITEM ? '' : value;
    if (module === 'habit') {
      chooseMetric('days_completed', state.habits.find((h) => h.id === id)?.frequency === 'weekly');
    } else if (module === 'reading') {
      const picked = linkedBook(state, id);
      if (picked) chooseMetric(readingMetricFor(picked));
      else if (linkedMetricKey !== 'pages_read' && linkedMetricKey !== 'chapters_read') setLinkedMetricKey('');
    } else if (module === 'skill' && drillId !== null && !liveDrills(state.skills.find((s) => s.id === id)).some((d) => d.id === drillId)) {
      // A drill belongs to one skill: another skill (or Any skill) chooses its Count again.
      setLinkedMetricKey('');
    } else if (module === 'task') {
      // An empty Goal takes the task's name (still editable).
      const picked = linkedTask(state, id);
      if (picked && !title.trim()) setTitle(picked.title);
    } else if (module === 'exercise' && id) {
      // Count starts at how this workout is usually logged.
      const usual = workoutMeasures(id)[0];
      if (usual) chooseMetric(EXERCISE_METRIC_BY_MEASURE[usual.measure]);
    }
  };

  const itemName =
    module === 'exercise' ? itemId : module === 'habit' ? habit?.name : module === 'reading' ? book?.title : module === 'skill' ? state.skills.find((s) => s.id === itemId)?.name : undefined;

  /** One line under Count saying what it adds up. */
  const countHint = (): string | undefined => {
    if (!module || !linkedMetricKey || (!itemId && !isAny)) return undefined;
    const workouts = isAny ? 'all workouts' : `${itemName} logs`;
    if (drill) return `Adds the ${drill.unit} you log for ${drill.name} in ${itemName} this week.`;
    switch (linkedMetricKey as MetricKey) {
      case 'days_completed':
        return weeklyHabit ? `Done once you tick ${itemName} this week.` : `Counts the days you tick ${itemName} this week.`;
      case 'workouts_logged':
        return isAny ? "Counts every workout you log this week, however it's measured." : `Counts each ${itemName} log this week, however it's measured.`;
      case 'minutes_exercised':
        return `Adds minutes from ${workouts} counted in minutes.`;
      case 'reps_logged':
      case 'sets_logged':
      case 'distance_km': {
        const label = linkedMetricKey === 'reps_logged' ? 'reps' : linkedMetricKey === 'sets_logged' ? 'sets' : 'km';
        return `Adds ${label} from ${workouts} counted in ${label}.`;
      }
      case 'pages_read':
      case 'chapters_read': {
        const label = linkedMetricKey === 'chapters_read' ? 'chapters' : 'pages';
        if (!book) return `Adds the ${label} you log for any book this week. 20 pages count as 1 chapter.`;
        // The book now counts in the other unit: its logs count converted (linkedGoalMetrics).
        const converted = (readingMetricFor(book) === 'chapters_read') !== (label === 'chapters');
        return `Adds the ${label} you log for ${book.title} this week.${converted ? ' 20 pages count as 1 chapter.' : ''}`;
      }
      case 'minutes_practiced':
        return isAny ? 'Adds practice minutes from all your skills this week.' : `Adds practice minutes from ${itemName} logs this week.`;
      case 'sessions_logged':
        return isAny ? 'Counts each practice you log this week, any skill.' : `Counts each practice of ${itemName} you log this week.`;
      default:
        return undefined;
    }
  };

  /** What a task goal does, under the Task field. */
  const taskHint = (() => {
    if (!task) return undefined;
    const subtasks = task.subtasks || [];
    if (subtasks.length === 0) return 'Ticks itself when you tick this task.';
    const done = subtasks.filter((st) => st.completed).length;
    return `Ticks itself when you finish this task. Progress follows its subtasks (${done} of ${subtasks.length} done).`;
  })();

  /** "You log Push-ups in reps (8×), sets (2×).", once a workout with history is picked. */
  const workoutHint = (() => {
    if (module !== 'exercise' || !itemId) return undefined;
    const measures = workoutMeasures(itemId);
    if (measures.length === 0) return undefined;
    return `You log ${itemId} in ${measures.map((m) => `${MEASURE_LABEL[m.measure]} (${m.count}×)`).join(', ')}.`;
  })();

  const handleSubmit = () => {
    if (!title.trim()) return;
    // The required selects (and validate, for an empty list) explain a missing item or metric inline.
    if (module && ((!itemId && !isAny) || !linkedMetricKey)) return;
    try {
      onSave({
        title: title.trim(),
        targetDescription: targetDescription.trim(),
        priority,
        linkedModule,
        // '' = any item: progress counts all of them.
        linkedItemId: module ? itemId : undefined,
        linkedMetricKey: module ? linkedMetricKey : undefined,
        targetValue: weeklyHabit || module === 'task' ? 1 : targetValue > 0 ? targetValue : 1,
        unit: module ? undefined : unit.trim() || 'times',
      }, week);
      onClose();
    } catch (err) {
      issues.showError(toUserMessage(err, editing ? "Couldn't save the goal. Try again." : "Couldn't add the goal. Try again."));
    }
  };

  const itemSelect = (id: string, label: string, placeholder: string, anyLabel: string | null, options: { value: string; label: string; disabled?: boolean }[], hint?: string) => (
    <Select id={id} label={label} value={linkedItemId} onChange={(e) => chooseItem(e.target.value)} hint={hint} required>
      <option value="" disabled>{placeholder}</option>
      {anyLabel && <option value={ANY_ITEM}>{anyLabel}</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>
      ))}
    </Select>
  );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      dirty={form.dirty}
      title={editing ? 'Edit goal' : 'Add a goal'}
      description={editing || weekOptions ? undefined : `For ${activeWeekText}.`}
      footer={
        <>
          <button type="button" onClick={() => form.confirmDiscard(onClose)} className="btn-secondary">
            Cancel
          </button>
          <button type="submit" form="weekly-goal-form" className="btn-primary">
            {editing ? 'Save goal' : 'Add goal'}
          </button>
        </>
      }
    >
      <Form
        id="weekly-goal-form"
        onSubmit={handleSubmit}
        controller={issues}
        validate={() => {
          if (emptyList) return { message: `${emptyList.text} Add one first, or pick another option.`, field: 'goal-linked-module' };
          const forWeek = activeWeekText.endsWith('week') ? activeWeekText : `for ${activeWeekText}`;
          if (taskTaken) return { message: `This task is already a goal ${forWeek}.`, field: 'goal-task-item' };
          if (taskLiveElsewhere) return { message: `This task is already a goal ${taskLiveElsewhere.label}.`, field: 'goal-task-item' };
          // A task finished before the chosen week (e.g. finished now, goal for next week) would never tick.
          if (taskFinished) return { message: 'This task is already finished. Choose an open task.', field: 'goal-task-item' };
          return nameTaken(title, activeGoals, { editing })
            ? {
                message: `You already have a goal with this name ${forWeek}.`,
                field: 'goal-title',
              }
            : null;
        }}
        className="space-y-4"
      >
        {weekOptions && !editing && (
          <Select id="goal-week" label="Week" value={week} onChange={(e) => setWeek(e.target.value)}>
            {weekOptions.map((o) => (
              <option key={o.key} value={o.key}>{o.label}</option>
            ))}
          </Select>
        )}

        <Input
          id="goal-title"
          label="Goal"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="e.g. 3 workouts, read 50 pages"
          maxLength={120}
          autoComplete="off"
          required
        />

        <Textarea
          id="goal-description"
          label="Notes"
          optional
          value={targetDescription}
          onChange={(e) => setTargetDescription(e.target.value)}
          placeholder="Why it matters, when you'll do it"
          maxLength={500}
        />

        <FieldRow>
          <Select id="goal-priority" label="Priority" value={priority} onChange={(e) => setPriority(e.target.value as WeeklyGoalPriority)}>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </Select>

          <Select
            id="goal-linked-module"
            label="Progress from"
            value={linkedModule}
            onChange={(e) => chooseModule(e.target.value as WeeklyGoalLinkedModule)}
            hint={module === 'task' ? undefined : TASK_LINK_HINT}
          >
            <option value="none">I update it myself</option>
            <option value="habit">A habit</option>
            <option value="exercise">Exercise</option>
            <option value="reading">A book</option>
            <option value="skill">A skill</option>
            <option value="task">A task</option>
          </Select>
        </FieldRow>

        {emptyList && (
          <p className="text-xs text-content-muted">
            {emptyList.text}{' '}
            <a
              {...pageLinkProps(emptyList.view, (view) => {
                onClose();
                onNavigate(view);
              })}
              className="font-medium text-brand-text hover:underline"
            >
              {emptyList.link}
            </a>
          </p>
        )}

        {module === 'exercise' &&
          itemSelect('goal-workout-item', 'Workout', 'Choose a workout…', 'Any workout', workoutTypes.map((name) => ({ value: name, label: name })), workoutHint)}

        {module === 'habit' && !emptyList &&
          itemSelect(
            'goal-habit-item',
            'Habit',
            'Choose a habit…',
            null,
            state.habits.map((h) => ({ value: h.id, label: `${h.name}${h.frequency === 'weekly' ? ' (weekly: counts once)' : ''}` }))
          )}

        {module === 'reading' && !emptyList &&
          itemSelect(
            'goal-book-item',
            'Book',
            'Choose a book…',
            'Any book',
            // A finished book has nothing left to log (an edited goal keeps its own book).
            state.libraryBooks.map((b) => ({
              value: b.id,
              label: `${b.title}${b.status === 'completed' ? ' (finished)' : b.status === 'reading' ? ' (reading)' : ''}`,
              disabled: b.status === 'completed' && b.id !== editing?.linkedItemId && b.linkedBookId !== editing?.linkedItemId,
            }))
          )}

        {module === 'skill' && !emptyList &&
          itemSelect('goal-skill-item', 'Skill', 'Choose a skill…', 'Any skill', state.skills.map((s) => ({ value: s.id, label: s.name })))}

        {module === 'task' && !emptyList &&
          itemSelect('goal-task-item', 'Task', 'Choose a task…', null, taskOptions, taskHint)}

        {!emptyList && module !== 'task' && (
          <FieldRow>
            <NumberField
              id="goal-target-amount"
              label="Target"
              min={1}
              max={linkedMetricKey === 'days_completed' && module === 'habit' ? MAX_HABIT_DAYS : drill ? DRILL_WEEKLY_TARGET_MAX : MAX_TARGET}
              value={weeklyHabit ? 1 : targetValue}
              onValueChange={setTargetValue}
              disabled={weeklyHabit}
              hint={weeklyHabit ? 'A weekly habit is done once a week.' : undefined}
              required
            />

            {module ? (
              <Select
                id="goal-metric-key"
                label="Count"
                value={linkedMetricKey}
                onChange={(e) => chooseMetric(e.target.value)}
                hint={countHint()}
                required
              >
                <option value="" disabled>Choose what to count…</option>
                {metricOptions.map((m) => (
                  <option key={m.key} value={m.key}>{m.label}</option>
                ))}
              </Select>
            ) : (
              <Input
                id="goal-unit-label"
                label="Unit"
                optional
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                placeholder="e.g. sessions, pages"
                maxLength={20}
                autoComplete="off"
              />
            )}
          </FieldRow>
        )}
      </Form>
    </Dialog>
  );
}
