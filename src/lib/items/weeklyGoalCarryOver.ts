import type { AppState, WeeklyGoal, WeeklyGoalItem } from '@/types';
import { offsetWeekKey, uid, weekKey } from '../time/dates';
import { trustedNow } from '../time/clock';
import { hashString } from '../sync/rowHash';
import { linkedGoalUnit, linkedItemExists, linkedTask } from './linkedGoalMetrics';
import { recomputeWeeklyGoalsPointsForState, withDeletedGoalIds } from '../points/weeklyGoalPoints';

/**
 * When the store may run carryOverTaskGoals (Zakria 2026-12-03: never on a stale copy). Signed in:
 * the server data applied, hydrated, the same account on screen, a pull that read every table
 * STARTED after this week began (a copy from before the week turned could miss a finish or delete
 * made elsewhere) and online. A guest (no account): once the auth check has settled; the data lives
 * on this device only.
 */
export function taskCarryAllowed(args: {
  userId: string | undefined;
  guestReady: boolean;
  serverDataApplied: boolean;
  hydrated: boolean;
  shownUserId: string | undefined;
  /** The last pull that read every table: whose, and when it started (ms). */
  lastFullRead: { userId: string; startedAt: number } | null;
  weekStartMs: number;
  offline: boolean;
}): boolean {
  const { userId, guestReady, serverDataApplied, hydrated, shownUserId, lastFullRead, weekStartMs, offline } = args;
  if (!userId) return guestReady;
  return (
    serverDataApplied &&
    hydrated &&
    shownUserId === userId &&
    lastFullRead?.userId === userId &&
    lastFullRead.startedAt >= weekStartMs &&
    !offline
  );
}

/** Only the last few weeks' goals are carried or offered (Zakria 2026-10-15); older misses are left alone. */
export const CARRY_OVER_LOOKBACK_WEEKS = 4;

/**
 * Copies a goal of an earlier week into a target week as a fresh, unticked goal that remembers its
 * source (carriedOverFromWeekKey / carriedOverFromGoalId). The Unfinished goals card and the task
 * goal auto carry-over both use it. Refused (state returned as is) when the source is gone or the
 * target week already holds its carry or a goal with the same name.
 * A goal whose habit, book or skill was deleted carries over as a goal the user updates themselves,
 * in the unit it counted. The old week's frozen value (closedCurrent) and its dismiss flag stay on
 * the old goal: the new week records its own.
 */
export function carryGoalIntoWeek(
  prev: AppState,
  sourceWeekKey: string,
  targetWeekKey: string,
  goalId: string,
  options?: { resumeProgress?: boolean; id?: string; now?: Date }
): AppState {
  const sourceDoc = prev.weeklyGoals.find((w) => w.weekKey === sourceWeekKey);
  if (!sourceDoc) return prev;

  const sourceGoal = sourceDoc.goals.find((g) => g.id === goalId);
  if (!sourceGoal) return prev;

  // Already carried over to targetWeekKey (by id, with the title as the fallback for old data)
  const targetDocIdx = prev.weeklyGoals.findIndex((w) => w.weekKey === targetWeekKey);
  const targetDoc = targetDocIdx >= 0 ? prev.weeklyGoals[targetDocIdx] : null;
  if (
    targetDoc &&
    targetDoc.goals.some(
      (g) =>
        g.carriedOverFromGoalId === sourceGoal.id ||
        (options?.id !== undefined && g.id === options.id) ||
        (!g.carriedOverFromGoalId && g.title.trim().toLowerCase() === sourceGoal.title.trim().toLowerCase())
    )
  ) {
    return prev;
  }

  const nowIso = (options?.now ?? trustedNow()).toISOString();
  const deadLink = Boolean(sourceGoal.linkedModule && sourceGoal.linkedModule !== 'none') && !linkedItemExists(sourceGoal, prev);
  const carriedItem: WeeklyGoalItem = {
    ...sourceGoal,
    id: options?.id ?? uid(),
    ...(deadLink
      ? { linkedModule: 'none', linkedItemId: undefined, linkedMetricKey: undefined, unit: linkedGoalUnit(sourceGoal, prev) || 'times' }
      : {}),
    completed: false,
    done: false,
    completedAt: undefined,
    completedByLogId: undefined,
    linkEditedAt: undefined,
    closedCurrent: undefined,
    carryOverDismissed: undefined,
    manualProgress: options?.resumeProgress ? (sourceGoal.manualProgress || 0) : 0,
    carriedOverFromWeekKey: sourceWeekKey,
    carriedOverFromGoalId: sourceGoal.id,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const newGoals = targetDoc ? [...targetDoc.goals, carriedItem] : [carriedItem];
  const newDoc: WeeklyGoal = withDeletedGoalIds({
    id: targetDoc ? targetDoc.id : uid(),
    weekKey: targetWeekKey,
    goals: newGoals,
    reflections: targetDoc?.reflections || [],
    deletedGoalIds: targetDoc?.deletedGoalIds,
    createdAt: targetDoc ? targetDoc.createdAt : nowIso,
  });

  let newWeeklyGoals = [...prev.weeklyGoals];
  if (targetDocIdx >= 0) {
    newWeeklyGoals[targetDocIdx] = newDoc;
  } else {
    newWeeklyGoals.unshift(newDoc);
  }

  const pointsUpdate = recomputeWeeklyGoalsPointsForState(prev, targetWeekKey, newGoals, carriedItem.id);

  return {
    ...prev,
    weeklyGoals: newWeeklyGoals,
    ...pointsUpdate,
  };
}

/**
 * The id a task goal's automatic carry into a week gets: the same on every device, so two devices
 * that carry it both write ONE goal (weekly goals merge goal by goal on id, weekly_goals_merge_row).
 */
export const taskCarryGoalId = (sourceGoalId: string, targetWeekKey: string): string =>
  `tc-${hashString(`${sourceGoalId}|${targetWeekKey}`)}${hashString(`${targetWeekKey}|${sourceGoalId}`)}`;

const followsTask = (g: WeeklyGoalItem | undefined, taskId: string) =>
  Boolean(g && !g.archived && g.linkedModule === 'task' && g.linkedItemId === taskId);

/**
 * Task goals left unfinished carry themselves into the current week (Zakria 2026-12-03, rule 4):
 * for each task, its goal of the latest earlier week (last CARRY_OVER_LOOKBACK_WEEKS weeks) comes
 * into THIS week as a task goal again (same title, priority and link), when the task still exists
 * and is not finished, the goal is not ticked, dismissed or archived, no goal follows the task this
 * week or next week (one task = one live goal), and it was never carried before (a carry deleted
 * or unlinked later stays gone). Skipped weeks are not filled in: it goes straight into this week.
 * The old week keeps its unticked goal. Idempotent: a second run changes nothing.
 * Only call it on a state that holds the server's copy (store gate): a stale device copy could
 * carry a goal whose task was finished elsewhere.
 */
export function carryOverTaskGoals(state: AppState, now: Date = trustedNow()): AppState {
  const docs = state.weeklyGoals || [];
  const currentKey = weekKey(now);
  const nextKey = offsetWeekKey(currentKey, 1);
  const oldest = offsetWeekKey(currentKey, -CARRY_OVER_LOOKBACK_WEEKS);

  // Each task's goal of its latest earlier week (an older week's goal never comes back past a newer one).
  const latest = new Map<string, { weekKey: string; goal: WeeklyGoalItem }>();
  for (const doc of docs) {
    if (!doc || typeof doc.weekKey !== 'string' || doc.weekKey >= currentKey || doc.weekKey < oldest) continue;
    for (const g of doc.goals || []) {
      if (!g || g.linkedModule !== 'task' || !g.linkedItemId) continue;
      const seen = latest.get(g.linkedItemId);
      if (!seen || doc.weekKey > seen.weekKey) latest.set(g.linkedItemId, { weekKey: doc.weekKey, goal: g });
    }
  }
  if (latest.size === 0) return state;

  const deleted = new Set(state.deletedEntityIds || []);
  for (const doc of docs) for (const id of doc?.deletedGoalIds || []) deleted.add(id);
  const goalsOf = (key: string) => docs.find((w) => w.weekKey === key)?.goals || [];

  let next = state;
  for (const [taskId, { weekKey: sourceWeek, goal }] of latest) {
    const task = linkedTask(state, taskId);
    if (!task || task.completed) continue;
    if (goal.archived || goal.completed || goal.done || goal.carryOverDismissed) continue;
    if (goalsOf(currentKey).some((g) => followsTask(g, taskId)) || goalsOf(nextKey).some((g) => followsTask(g, taskId))) continue;
    const laterDocs = docs.filter((w) => w && w.weekKey > sourceWeek);
    if (laterDocs.some((w) => (w.goals || []).some((g) => g?.carriedOverFromGoalId === goal.id))) continue;
    let wk = offsetWeekKey(sourceWeek, 1);
    let carriedBefore = false;
    while (wk <= currentKey) {
      if (deleted.has(taskCarryGoalId(goal.id, wk))) carriedBefore = true;
      wk = offsetWeekKey(wk, 1);
    }
    if (carriedBefore) continue;
    next = carryGoalIntoWeek(next, sourceWeek, currentKey, goal.id, { id: taskCarryGoalId(goal.id, currentKey), now });
  }
  return next;
}
