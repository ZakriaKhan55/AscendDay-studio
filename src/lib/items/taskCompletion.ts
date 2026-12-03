import type { Task } from '@/types';

/**
 * A task after a change, with its completion time kept right (1.10.0): stamped `nowIso` when the
 * task becomes completed (or is created completed), cleared when it is reopened, kept otherwise.
 * Weekly goals linked to the task count it only in the week this time falls in.
 */
export function withCompletionTime(before: Pick<Task, 'completed' | 'completedAt'> | undefined, after: Task, nowIso: string): Task {
  if (!after.completed) {
    if (!('completedAt' in after)) return after;
    const { completedAt: _cleared, ...open } = after;
    return open;
  }
  if (!before || !before.completed) return { ...after, completedAt: nowIso };
  return after;
}
