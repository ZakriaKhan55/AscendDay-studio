import { useState } from 'react';
import { Hand, ListOrdered, Trash2 } from 'lucide-react';
import type { Goal, GoalStatus, Project, ProjectStatus, Task, TaskPriority, TaskSubtask } from '@/types';
import { Dialog, FieldMessage, FieldRow, Form, Input, Select, Switch, Textarea, useFormController } from '@/components/ui/primitives';
import { TAP_TARGET } from '@/components/ui/primitives/shared';
import { earliestTargetDate, isNewPastDate, localDayStartMs, todayKey, uid } from '@/lib/time/dates';
import { useUnsavedChanges } from '@/lib/ui/unsavedChanges';
import { toUserMessage } from '@/lib/app/userMessage';
import { nameTaken, sameName } from '@/lib/items/uniqueNames';
import { dateBounds, sanitizeDate, subtasksToSave } from './hierarchyFormRules';
import { goalSwitchOffOutcome, projectSwitchOffOutcome } from './hierarchy';
import { trustedNow } from '@/lib/time/clock';
import { weekKey as weekKeyOf } from '@/lib/time/dates';
import { withCompletionTime } from '@/lib/items/taskCompletion';
import {
  goalLinkingTask,
  keepLinkValue,
  linkableGoals,
  parseTaskGoalChoice,
  pendingUnlinks,
  taskGoalChoiceIssue,
  taskGoalChoiceValue,
  taskUnlinkConfirmText,
  type TaskGoalChoice,
  type TaskGoalWeek,
} from '@/lib/items/taskWeeklyGoal';
import { ConfirmDeleteModal } from '@/components/ui/ConfirmDeleteModal';

/**
 * Create/edit dialogs for goals, projects and tasks. Each is mounted fresh for every open (the
 * parent keys it), so the form starts from the item being edited or from empty. onSave throws
 * with a user-facing message when the change can't be saved; the dialog shows it and stays open.
 */

const GOAL_CATEGORY_SUGGESTIONS = [
  'Career & Business',
  'Health & Fitness',
  'Finance & Wealth',
  'Skill Mastery',
  'Personal Growth',
  'Relationships',
  'Mindset & Focus',
];

/** A due/target date can't be new and in the past; an item's own old date may stay. */
const pastDateIssue = (value: string, saved: string | undefined, field: string) =>
  isNewPastDate(value, saved) ? { message: 'Pick a later date.', field } : null;

/** The "Set progress by hand" row: same look as "Projects in order", plus a line saying what turning it off will do. */
function ManualModeRow({ checked, onChange, helper, offLine }: { checked: boolean; onChange: () => void; helper: string; offLine?: string }) {
  return (
    <div className="space-y-2 rounded-xl border border-overlay-default p-3">
      <div className="flex items-center justify-between gap-3">
        <div className="space-y-0.5">
          <p className="flex items-center gap-1.5 text-sm font-medium text-content-secondary">
            <Hand size={14} className="text-content-muted" aria-hidden="true" />
            <span>Set progress by hand</span>
          </p>
          <p className="text-xs text-content-muted">{helper}</p>
        </div>
        <Switch checked={checked} onChange={onChange} label="Set progress by hand" />
      </div>
      {offLine && (
        <p className="text-xs text-content-muted" role="status">
          {offLine}
        </p>
      )}
    </div>
  );
}

function FormFooter({ formId, saveLabel, onCancel }: { formId: string; saveLabel: string; onCancel: () => void }) {
  return (
    <>
      <button type="button" onClick={onCancel} className="btn-secondary">
        Cancel
      </button>
      <button type="submit" form={formId} className="btn-primary">
        {saveLabel}
      </button>
    </>
  );
}

// ----------------------------------------------------------------------------------------------
// Goal
// ----------------------------------------------------------------------------------------------

export type GoalPayload = Pick<Goal, 'title' | 'description' | 'category' | 'targetDate' | 'status' | 'sequentialMode' | 'manualMode'>;

export function GoalFormDialog({
  open,
  editing,
  goals,
  hasProjects,
  autoPercent = null,
  onClose,
  onSave,
}: {
  open: boolean;
  editing: Goal | null;
  /** Every goal, so a new or renamed one can't repeat a name. */
  goals: Goal[];
  /** A goal with projects is achieved when they are all done, not by choice (unless set by hand). */
  hasProjects: boolean;
  /** The % its projects would give it with "Set progress by hand" off; null with no projects. */
  autoPercent?: number | null;
  onClose: () => void;
  onSave: (payload: GoalPayload) => void;
}) {
  const [title, setTitle] = useState(editing?.title ?? '');
  const [description, setDescription] = useState(editing?.description ?? '');
  const [category, setCategory] = useState(editing?.category ?? '');
  const [targetDate, setTargetDate] = useState(editing?.targetDate ?? '');
  const [status, setStatus] = useState<GoalStatus>(editing?.status ?? 'active');
  const [sequentialMode, setSequentialMode] = useState(editing?.sequentialMode ?? false);
  const [manualMode, setManualMode] = useState(editing?.manualMode ?? false);
  const issues = useFormController();
  const form = useUnsavedChanges(open, [title, description, category, targetDate, status, sequentialMode, manualMode] as const, {
    key: `goal:${editing?.id ?? 'new'}`,
    restore: ([t, d, c, td, s, seq, man]) => {
      setTitle(t);
      setDescription(d);
      setCategory(c);
      setTargetDate(td);
      setStatus(s);
      setSequentialMode(seq);
      setManualMode(man);
    },
  });
  const achievedLocked = hasProjects && !manualMode && editing?.status !== 'achieved';
  // Turning the switch off on a goal with projects: say what its projects will do to it.
  const offOutcome = editing?.manualMode && !manualMode ? goalSwitchOffOutcome(autoPercent, status) : null;
  const offLine =
    offOutcome === 'complete'
      ? 'All its projects are done, so it will be marked Achieved.'
      : offOutcome === 'reopen'
        ? "Some of its projects aren't done, so it will go back to Active."
        : offOutcome === 'none' && autoPercent !== null && status !== 'abandoned'
          ? 'Its progress will come from its projects again.'
          : undefined;

  const handleSubmit = () => {
    if (!title.trim()) return;
    try {
      onSave({
        title: title.trim(),
        description: description.trim() || undefined,
        category: category.trim() || undefined,
        targetDate: sanitizeDate(targetDate, editing?.targetDate),
        status,
        sequentialMode,
        manualMode,
      });
      onClose();
    } catch (err) {
      issues.showError(toUserMessage(err, "Couldn't save this goal. Try again."));
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      dirty={form.dirty}
      title={editing ? 'Edit goal' : 'New goal'}
      description={editing ? undefined : 'Something you want your life to look like. Projects will turn it into steps.'}
      footer={<FormFooter formId="pg-goal-form" saveLabel={editing ? 'Save goal' : 'Create goal'} onCancel={() => form.confirmDiscard(onClose)} />}
    >
      <Form
        id="pg-goal-form"
        onSubmit={handleSubmit}
        controller={issues}
        validate={() =>
          nameTaken(title, goals, { editing })
            ? { message: 'You already have a goal with this name.', field: 'pg-goal-title' }
            : pastDateIssue(targetDate, editing?.targetDate, 'pg-goal-target-date')
        }
        className="space-y-4"
      >
        <Input
          id="pg-goal-title"
          label="Goal"
          placeholder="e.g. Financial freedom, run a marathon, speak Spanish"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={120}
          autoComplete="off"
          required
        />
        <Textarea
          id="pg-goal-description"
          label="Why it matters"
          optional
          rows={2}
          placeholder="What will be different when you get there?"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className="min-h-0"
          maxLength={1000}
        />
        <div>
          <Input
            id="pg-goal-category"
            label="Category"
            optional
            placeholder="e.g. Career, Health, Finance"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            maxLength={40}
            autoComplete="off"
          />
          <div className="mt-2 flex flex-wrap gap-1.5">
            {GOAL_CATEGORY_SUGGESTIONS.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                aria-pressed={category === cat}
                className={`min-h-9 rounded-full border px-2.5 py-1 text-xs transition-colors sm:min-h-0 ${
                  category === cat
                    ? 'border-primary-500/40 bg-primary-500/15 text-brand-text'
                    : 'border-overlay-subtle bg-overlay-subtle text-content-muted hover:text-content-secondary'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center justify-between gap-3 rounded-xl border border-overlay-default p-3">
          <div className="space-y-0.5">
            <p className="flex items-center gap-1.5 text-sm font-medium text-content-secondary">
              <ListOrdered size={14} className="text-content-muted" aria-hidden="true" />
              <span>Projects in order</span>
            </p>
            <p className="text-xs text-content-muted">One project at a time. The next unlocks when the one before it is done.</p>
          </div>
          <Switch checked={sequentialMode} onChange={() => setSequentialMode(!sequentialMode)} label="Projects in order" />
        </div>
        <ManualModeRow
          checked={manualMode}
          onChange={() => setManualMode(!manualMode)}
          helper="Its projects won't move this goal or finish it. You update it yourself."
          offLine={offLine}
        />
        <FieldRow>
          <Input
            id="pg-goal-target-date"
            label="Target date"
            optional
            type="date"
            min={earliestTargetDate(editing?.targetDate)}
            max={dateBounds().max}
            value={targetDate}
            onChange={(e) => setTargetDate(e.target.value)}
          />
          <Select id="pg-goal-status" label="Status" value={status} onChange={(e) => setStatus(e.target.value as GoalStatus)}>
            <option value="active">Active</option>
            <option value="achieved" disabled={achievedLocked}>
              {achievedLocked ? 'Achieved (when projects are done)' : 'Achieved'}
            </option>
            <option value="abandoned">Abandoned</option>
          </Select>
        </FieldRow>
      </Form>
    </Dialog>
  );
}

// ----------------------------------------------------------------------------------------------
// Project
// ----------------------------------------------------------------------------------------------

export type ProjectPayload = Pick<Project, 'title' | 'description' | 'goalId' | 'startDate' | 'dueDate' | 'status' | 'manualMode'>;

export function ProjectFormDialog({
  open,
  editing,
  goals,
  projects,
  defaultGoalId,
  hasTasks,
  autoPercent = null,
  onClose,
  onSave,
}: {
  open: boolean;
  editing: Project | null;
  goals: Goal[];
  /** Every project, so a new or renamed one can't repeat a name. */
  projects: Project[];
  defaultGoalId?: string;
  /** A project with tasks completes when they are all done, not by choice (unless set by hand). */
  hasTasks: boolean;
  /** The % its tasks would give it with "Set progress by hand" off; null with no tasks. */
  autoPercent?: number | null;
  onClose: () => void;
  onSave: (payload: ProjectPayload) => void;
}) {
  const [title, setTitle] = useState(editing?.title ?? '');
  const [description, setDescription] = useState(editing?.description ?? '');
  const [goalId, setGoalId] = useState(editing ? editing.goalId ?? '' : defaultGoalId ?? '');
  const [startDate, setStartDate] = useState(editing ? editing.startDate ?? '' : todayKey());
  const [dueDate, setDueDate] = useState(editing?.dueDate ?? '');
  const [status, setStatus] = useState<ProjectStatus>(editing?.status ?? 'not_started');
  const [manualMode, setManualMode] = useState(editing?.manualMode ?? false);
  const issues = useFormController();
  const form = useUnsavedChanges(open, [title, description, goalId, startDate, dueDate, status, manualMode] as const, {
    key: `project:${editing?.id ?? 'new'}`,
    restore: ([t, d, g, sd, dd, s, man]) => {
      setTitle(t);
      setDescription(d);
      setGoalId(g);
      setStartDate(sd);
      setDueDate(dd);
      setStatus(s);
      setManualMode(man);
    },
  });
  const completedLocked = hasTasks && !manualMode && editing?.status !== 'completed';
  // Turning the switch off on a project with tasks: say what its tasks will do to it.
  const offOutcome = editing?.manualMode && !manualMode ? projectSwitchOffOutcome(autoPercent, status) : null;
  const offLine =
    offOutcome === 'complete'
      ? 'All its tasks are done, so it will be marked Completed.'
      : offOutcome === 'reopen'
        ? "Some of its tasks aren't done, so it will go back to In progress."
        : offOutcome === 'none' && autoPercent !== null
          ? 'Its progress will come from its tasks again.'
          : undefined;
  const earliestDue = earliestTargetDate(editing?.dueDate);
  const { min, max } = dateBounds();
  // The project's own start date stays pickable once it is older than the lower bound.
  const earliestStart = editing?.startDate && editing.startDate < min ? editing.startDate : min;

  const handleSubmit = () => {
    if (!title.trim()) return;
    try {
      onSave({
        title: title.trim(),
        description: description.trim() || undefined,
        goalId: goalId || undefined,
        startDate: sanitizeDate(startDate, editing?.startDate),
        dueDate: sanitizeDate(dueDate, editing?.dueDate),
        status,
        manualMode,
      });
      onClose();
    } catch (err) {
      issues.showError(toUserMessage(err, "Couldn't save this project. Try again."));
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      dirty={form.dirty}
      title={editing ? 'Edit project' : 'New project'}
      description={editing ? undefined : 'One phase of a goal, with a clear finish line. Tasks will be its steps.'}
      footer={<FormFooter formId="pg-project-form" saveLabel={editing ? 'Save project' : 'Create project'} onCancel={() => form.confirmDiscard(onClose)} />}
    >
      <Form
        id="pg-project-form"
        onSubmit={handleSubmit}
        controller={issues}
        validate={() =>
          nameTaken(title, projects, { editing })
            ? { message: 'You already have a project with this name.', field: 'pg-project-title' }
            : pastDateIssue(dueDate, editing?.dueDate, 'pg-project-due-date')
        }
        className="space-y-4"
      >
        <Input
          id="pg-project-title"
          label="Project"
          placeholder="e.g. 90-day gym plan, launch the store"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={120}
          autoComplete="off"
          required
        />
        <Textarea
          id="pg-project-description"
          label="Notes"
          optional
          rows={2}
          placeholder="What does done look like?"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className="min-h-0"
          maxLength={1000}
        />
        <Select id="pg-project-goal-id" label="Goal it moves forward" optional value={goalId} onChange={(e) => setGoalId(e.target.value)}>
          <option value="">No goal</option>
          {goals.map((g) => (
            <option key={g.id} value={g.id}>
              {g.title}
            </option>
          ))}
        </Select>
        <ManualModeRow
          checked={manualMode}
          onChange={() => setManualMode(!manualMode)}
          helper="Linked tasks won't move this project or finish it. You update it yourself."
          offLine={offLine}
        />
        <FieldRow>
          <Input
            id="pg-project-start-date"
            label="Start date"
            optional
            type="date"
            min={earliestStart}
            max={dueDate || max}
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
          />
          <Input
            id="pg-project-due-date"
            label="Due date"
            optional
            type="date"
            min={startDate > earliestDue ? startDate : earliestDue}
            max={max}
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
          />
        </FieldRow>
        <Select id="pg-project-status" label="Status" value={status} onChange={(e) => setStatus(e.target.value as ProjectStatus)}>
          <option value="not_started">Not started</option>
          <option value="in_progress">In progress</option>
          <option value="on_hold">On hold</option>
          <option value="completed" disabled={completedLocked}>
            {completedLocked ? 'Completed (when tasks are done)' : 'Completed'}
          </option>
        </Select>
      </Form>
    </Dialog>
  );
}

// ----------------------------------------------------------------------------------------------
// Task
// ----------------------------------------------------------------------------------------------

export type TaskPayload = Pick<Task, 'title' | 'description' | 'projectId' | 'dueDate' | 'priority' | 'subtasks'>;

/** A linked week's options: the goal that follows the task (kept) or None (unlinks it on save). */
function linkedWeekOptions(week: string, goal: { id: string; title: string }): { value: string; label: string }[] {
  return [
    { value: keepLinkValue(week, goal.id), label: `✓ Linked: "${goal.title}"` },
    { value: taskGoalChoiceValue({ kind: 'unlink', week, goalId: goal.id }), label: 'None' },
  ];
}

/** The hint under a weekly goal field for its choice (none = no hint). */
function weeklyGoalChoiceHint(choice: TaskGoalChoice, weeks: TaskGoalWeek[], kept: boolean): string | undefined {
  if (kept) return 'Ticks itself when this task is done. Choose None to unlink it.';
  if (choice.kind === 'unlink') return 'Unlinks when you save. The goal stays on Weekly goals.';
  if (choice.kind === 'new') return "A weekly goal with this task's name. It ticks itself when the task is done.";
  if (choice.kind !== 'link') return undefined;
  const goal = weeks.find((w) => w.key === choice.week)?.goals.find((g) => g.id === choice.goalId);
  if (!goal) return undefined;
  return goal.completed
    ? 'This goal is ticked now. Linked, it ticks again when the task is done.'
    : 'The goal keeps its name and ticks itself when the task is done.';
}

/** "Weekly goal" field options: none, a new goal in a week, or an existing goal (set by hand) to link. */
function weeklyGoalOptions(weeks: TaskGoalWeek[]): { value: string; label: string }[] {
  return [
    { value: '', label: 'None' },
    ...weeks.map((w) => ({ value: taskGoalChoiceValue({ kind: 'new', week: w.key }), label: `New goal ${w.label.toLowerCase()}` })),
    ...weeks.flatMap((w) =>
      linkableGoals(w.goals).map((g) => ({
        value: taskGoalChoiceValue({ kind: 'link', week: w.key, goalId: g.id }),
        label: `Link "${g.title}" (${w.label.toLowerCase()}${g.completed ? ', done' : ''})`,
      }))
    ),
  ];
}

export function TaskFormDialog({
  open,
  editing,
  projects,
  tasks,
  defaultProjectId,
  goalWeeks = [],
  onClose,
  onSave,
}: {
  open: boolean;
  editing: Task | null;
  projects: Project[];
  /** Every task; names are unique within one project (or among tasks with no project). */
  tasks: Task[];
  defaultProjectId?: string;
  /** This week and next week with their goals: the task can become a goal there, or follow one of them. */
  goalWeeks?: TaskGoalWeek[];
  onClose: () => void;
  /** `goals` = the weekly goal choices, at most one per week (saved with the task, in the same save). */
  onSave: (payload: TaskPayload, goals: TaskGoalChoice[]) => void;
}) {
  const [title, setTitle] = useState(editing?.title ?? '');
  const [description, setDescription] = useState(editing?.description ?? '');
  const [projectId, setProjectId] = useState(editing ? editing.projectId ?? '' : defaultProjectId ?? '');
  const [dueDate, setDueDate] = useState(editing?.dueDate ?? '');
  const [priority, setPriority] = useState<TaskPriority>(editing?.priority ?? 'medium');
  const [subtasks, setSubtasks] = useState<TaskSubtask[]>(() => [...(editing?.subtasks || [])]);
  const [newSubtask, setNewSubtask] = useState('');
  const [weeklyGoal, setWeeklyGoal] = useState('');
  // Edit: the weeks whose goal follows this task when the form opens. Then every week gets its own
  // field: a linked week shows "✓ Linked" (preselected) or None (unlinks on save); the other week
  // keeps the usual choices. Taken at open so the fields don't jump while the form is up.
  const [linkedAtOpen] = useState(() =>
    goalWeeks.flatMap((w) => {
      const goal = goalLinkingTask(w.goals, editing?.id);
      return goal ? [{ week: w.key, id: goal.id, title: goal.title }] : [];
    })
  );
  const perWeek = linkedAtOpen.length > 0;
  const [weekChoices, setWeekChoices] = useState<Record<string, string>>(() =>
    Object.fromEntries(linkedAtOpen.map((l) => [l.week, keepLinkValue(l.week, l.id)]))
  );
  const [unlinkConfirm, setUnlinkConfirm] = useState<{ title: string; text: string } | null>(null);
  const issues = useFormController();
  const form = useUnsavedChanges(open, [title, description, projectId, dueDate, priority, subtasks, newSubtask, weeklyGoal, weekChoices] as const, {
    key: `task:${editing?.id ?? 'new'}`,
    restore: ([t, d, p, dd, pr, subs, ns, wg, wc]) => {
      setTitle(t);
      setDescription(d);
      setProjectId(p);
      setDueDate(dd);
      setPriority(pr);
      setSubtasks([...subs]);
      setNewSubtask(ns);
      setWeeklyGoal(wg);
      setWeekChoices({ ...wc });
    },
  });

  // One field: the weeks no goal follows this task in (all of them for a new task).
  const openWeeks = goalWeeks.filter((w) => !goalLinkingTask(w.goals, editing?.id));
  const goalChoice = parseTaskGoalChoice(weeklyGoal);
  const linkedOf = (weekKey: string) => linkedAtOpen.find((l) => l.week === weekKey);
  const weekValue = (weekKey: string) => weekChoices[weekKey] ?? '';
  const weekFieldId = (weekKey: string) => `pg-task-weekly-goal-${weekKey}`;
  /** What the save does with weekly goals: one choice per week (per-week fields) or the one field's. */
  const goalChoices = (): TaskGoalChoice[] =>
    perWeek ? goalWeeks.map((w) => parseTaskGoalChoice(weekValue(w.key))) : [goalChoice];

  /** The task as the store will save it: done when all subtasks are (else as it was), with its completion time. */
  const taskAfterSave = () => {
    const subs = subtasksToSave(subtasks, newSubtask);
    const completed = subs.length > 0 ? subs.every((st) => st.completed) : Boolean(editing?.completed);
    const base = { ...(editing ?? { title, subtasks: subs, createdAt: '' }), id: editing?.id ?? '__new_task__', completed } as Task;
    return withCompletionTime(editing ?? undefined, base, trustedNow().toISOString());
  };

  const addSubtask = () => {
    const subtaskTitle = newSubtask.trim();
    if (!subtaskTitle) return;
    if (nameTaken(subtaskTitle, subtasks, { nameOf: (st) => st.title })) {
      issues.showError('This task already has a subtask with this name.', 'pg-task-new-subtask');
      return;
    }
    setSubtasks((prev) => [...prev, { id: uid(), title: subtaskTitle, completed: false }]);
    setNewSubtask('');
  };

  // A renamed subtask needs a title of its own; untouched ones may keep an old duplicate. A subtask
  // typed in "Add a subtask" but not added yet is saved with the task, so it needs a new name too.
  const subtaskIssue = () => {
    for (const st of subtasks) {
      const field = `pg-task-subtask-${st.id}`;
      if (!st.title.trim()) return { message: 'Fill in this field.', field };
      const before = editing?.subtasks?.find((x) => x.id === st.id);
      if (before && sameName(before.title, st.title)) continue;
      if (subtasks.some((x) => x.id !== st.id && sameName(x.title, st.title))) {
        return { message: 'This task already has a subtask with this name.', field };
      }
    }
    if (nameTaken(newSubtask, subtasks, { nameOf: (st) => st.title })) {
      return { message: 'This task already has a subtask with this name.', field: 'pg-task-new-subtask' };
    }
    return null;
  };

  // Same rules as the Weekly goals form (one goal per task in a week, a finished task not into a
  // later week, unique goal names), checked before anything is saved.
  const weeklyGoalIssue = () => {
    const task = taskAfterSave();
    const currentWeekKey = weekKeyOf(trustedNow());
    if (!perWeek) {
      const message = taskGoalChoiceIssue({ choice: goalChoice, task, title, weeks: openWeeks, currentWeekKey });
      return message ? { message, field: 'pg-task-weekly-goal' } : null;
    }
    for (const w of goalWeeks) {
      const message = taskGoalChoiceIssue({ choice: parseTaskGoalChoice(weekValue(w.key)), task, title, weeks: goalWeeks, currentWeekKey });
      if (message) return { message, field: weekFieldId(w.key) };
    }
    return null;
  };

  /** Saves the task with its weekly goal choices; an unlink only for a goal that still follows it. */
  const save = () => {
    const choices = goalChoices();
    const unlinks = pendingUnlinks(choices, goalWeeks, editing?.id);
    try {
      onSave({
        title: title.trim(),
        description: description.trim() || undefined,
        projectId: projectId || undefined,
        dueDate: sanitizeDate(dueDate, editing?.dueDate),
        priority,
        subtasks: subtasksToSave(subtasks, newSubtask),
      }, choices.filter((c) => c.kind !== 'unlink' || unlinks.some((u) => u.goal.id === c.goalId)));
      onClose();
    } catch (err) {
      issues.showError(toUserMessage(err, "Couldn't save this task. Try again."));
    }
  };

  // Unlinking can take a tick (and today's points) off, so Save asks first; picking None doesn't.
  const handleSubmit = () => {
    if (!title.trim()) return;
    const unlinks = pendingUnlinks(goalChoices(), goalWeeks, editing?.id);
    if (unlinks.length > 0) {
      setUnlinkConfirm({
        title: unlinks.length > 1 ? 'Unlink weekly goals?' : 'Unlink weekly goal?',
        text: taskUnlinkConfirmText(unlinks, localDayStartMs(todayKey())),
      });
      return;
    }
    save();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      dirty={form.dirty}
      title={editing ? 'Edit task' : 'New task'}
      footer={<FormFooter formId="pg-task-form" saveLabel={editing ? 'Save task' : 'Add task'} onCancel={() => form.confirmDiscard(onClose)} />}
    >
      <Form
        id="pg-task-form"
        onSubmit={handleSubmit}
        controller={issues}
        validate={() =>
          subtaskIssue() ??
          (nameTaken(title, tasks.filter((t) => (t.projectId || '') === projectId), {
            editing: editing && (editing.projectId || '') === projectId ? editing : null,
          })
            ? {
                message: projectId ? 'This project already has a task with this name.' : 'You already have a task with this name.',
                field: 'pg-task-title',
              }
            : pastDateIssue(dueDate, editing?.dueDate, 'pg-task-due-date')) ??
          weeklyGoalIssue()
        }
        className="space-y-4"
      >
        <Input
          id="pg-task-title"
          label="Task"
          placeholder="e.g. Read 10 pages, list 5 products"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={120}
          autoComplete="off"
          required
        />
        <Textarea
          id="pg-task-description"
          label="Notes"
          optional
          rows={2}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className="min-h-0"
          maxLength={1000}
        />
        <FieldRow>
          <Select id="pg-task-project-id" label="Project" optional value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">No project</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </Select>
          <Select id="pg-task-priority" label="Priority" value={priority} onChange={(e) => setPriority(e.target.value as TaskPriority)}>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </Select>
        </FieldRow>
        <Input
          id="pg-task-due-date"
          label="Due date"
          optional
          type="date"
          min={earliestTargetDate(editing?.dueDate)}
          max={dateBounds().max}
          value={dueDate}
          onChange={(e) => setDueDate(e.target.value)}
        />
        {perWeek
          ? goalWeeks.map((w) => {
              const linked = linkedOf(w.key);
              const value = weekValue(w.key);
              return (
                <Select
                  key={w.key}
                  id={weekFieldId(w.key)}
                  label={`${w.label}'s goal`}
                  optional
                  value={value}
                  onChange={(e) => {
                    const next = e.target.value;
                    setWeekChoices((prev) => ({ ...prev, [w.key]: next }));
                  }}
                  hint={weeklyGoalChoiceHint(parseTaskGoalChoice(value), goalWeeks, linked ? value === keepLinkValue(w.key, linked.id) : false)}
                >
                  {(linked ? linkedWeekOptions(w.key, linked) : weeklyGoalOptions([w])).map((o) => (
                    <option key={o.value || 'none'} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              );
            })
          : openWeeks.length > 0 && (
              <Select
                id="pg-task-weekly-goal"
                label="Weekly goal"
                optional
                value={weeklyGoal}
                onChange={(e) => setWeeklyGoal(e.target.value)}
                hint={weeklyGoalChoiceHint(goalChoice, openWeeks, false)}
              >
                {weeklyGoalOptions(openWeeks).map((o) => (
                  <option key={o.value || 'none'} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            )}
        <div role="group" aria-labelledby="pg-task-subtasks-label">
          <p id="pg-task-subtasks-label" className="label mb-1.5 block">
            Subtasks <span className="font-normal text-content-muted">(the task ticks itself when all are done)</span>
          </p>
          {subtasks.length > 0 && (
            <div className="mb-2 space-y-1.5">
              {subtasks.map((st, index) => (
                <div key={st.id} data-field={`pg-task-subtask-${st.id}`}>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-overlay-subtle py-1 pl-1 pr-1.5">
                  {/* The title edits in place; the subtask keeps its done state. */}
                  <input
                    id={`pg-task-subtask-${st.id}`}
                    type="text"
                    aria-label={`Subtask ${index + 1} title`}
                    value={st.title}
                    onChange={(e) => {
                      const title = e.target.value;
                      setSubtasks((prev) => prev.map((x) => (x.id === st.id ? { ...x, title } : x)));
                    }}
                    maxLength={120}
                    autoComplete="off"
                    className={`min-h-9 w-full min-w-0 rounded-lg border border-transparent bg-transparent px-2 py-1 text-base focus:border-emerald-500/50 focus:outline-none sm:text-sm ${st.completed ? 'text-content-muted line-through' : 'text-content-secondary'}`}
                  />
                  <button
                    type="button"
                    onClick={() => setSubtasks((prev) => prev.filter((x) => x.id !== st.id))}
                    className={`p-1 text-content-muted hover:text-rose-theme ${TAP_TARGET}`}
                    aria-label={`Remove subtask "${st.title}"`}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
                <FieldMessage htmlFor={`pg-task-subtask-${st.id}`} />
                </div>
              ))}
            </div>
          )}
          <div className="flex items-center gap-2">
            <Input
              id="pg-task-new-subtask"
              aria-label="New subtask"
              placeholder="Add a subtask"
              value={newSubtask}
              onChange={(e) => setNewSubtask(e.target.value)}
              maxLength={120}
              autoComplete="off"
              enterKeyHint="enter"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addSubtask();
                }
              }}
            />
            <button type="button" onClick={addSubtask} className="btn-secondary min-h-11 shrink-0 sm:min-h-10">
              Add
            </button>
          </div>
        </div>
      </Form>
      {/* Save with an unlink asks first; Cancel goes back to the form with nothing saved. */}
      <ConfirmDeleteModal
        open={Boolean(unlinkConfirm)}
        onClose={() => setUnlinkConfirm(null)}
        onConfirm={() => {
          setUnlinkConfirm(null);
          save();
        }}
        title={unlinkConfirm?.title}
        description={unlinkConfirm?.text}
        confirmText="Unlink and save"
      />
    </Dialog>
  );
}
