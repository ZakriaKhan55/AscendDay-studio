import type { AppState, WeeklyGoalItem } from '@/types';
import { percentOf, type GoalProgressResult } from '@/lib/items/linkedGoalMetrics';
import { formatWeekRange, offsetWeekKey } from '@/lib/time/dates';
import { calculateWeeklyGoalsPoints } from '@/lib/points/pointsConfig';
import { heldCountedGoals, weeklyScoringGoals, type CountedGoalRef } from '@/lib/points/weeklyAwards';
import { parseDrillMetricKey } from '@/lib/content/skillDrills';

/** "This week", "Last week", "Next week", or the week's dates, never the raw week key. */
export function weekLabel(targetWeekKey: string, currentWeekKey: string): string {
  if (targetWeekKey === currentWeekKey) return 'This week';
  if (targetWeekKey === offsetWeekKey(currentWeekKey, -1)) return 'Last week';
  if (targetWeekKey === offsetWeekKey(currentWeekKey, 1)) return 'Next week';
  return formatWeekRange(targetWeekKey);
}

/** The same label inside a sentence ("From last week", "From Oct 5 – 11, 2026"). */
export function weekLabelInline(targetWeekKey: string, currentWeekKey: string): string {
  const label = weekLabel(targetWeekKey, currentWeekKey);
  return label.endsWith(' week') ? label.toLowerCase() : label;
}

/** "habit", "book", "skill": what a goal's linked item is called when it was deleted. */
export const DELETED_ITEM: Record<string, string> = { habit: 'habit', reading: 'book', skill: 'skill', task: 'task' };

/** What a goal's deleted link is called: its item ("skill"), or "count" when only the count of a drill goal was deleted. */
export function deletedLinkNoun(item: WeeklyGoalItem, state: Pick<AppState, 'skills'>): string {
  if (item.linkedModule === 'skill' && parseDrillMetricKey(item.linkedMetricKey) !== null && (state.skills || []).some((s) => s.id === item.linkedItemId)) {
    return 'count';
  }
  return DELETED_ITEM[item.linkedModule || ''] ?? 'item';
}

export function isLinkedGoal(item: WeeklyGoalItem): boolean {
  return Boolean(item.linkedModule && item.linkedModule !== 'none');
}

/**
 * Whether a goal shows as achieved, matching what its points use (the achieved flag the server
 * scores). A manual goal is its flag. A linked goal follows its live progress in the current and
 * future weeks (the app sets the flag from it within a minute); a past week shows what was
 * recorded when it closed (Zakria 2026-10-18: closed weeks are not re-checked).
 */
export function isGoalAchieved(item: WeeklyGoalItem, prog: GoalProgressResult, isPastWeek: boolean): boolean {
  const flagged = Boolean(item.completed || item.done);
  if (!isLinkedGoal(item) || isPastWeek) return flagged;
  return !prog.needsMetricSelection && prog.percent >= 100;
}

/** A goal amount as shown: whole numbers as they are, decimals (km) to 2 places. */
export function formatNumber(n: number): string {
  return String(Number.isInteger(n) ? n : Math.round(n * 100) / 100);
}

/** "1 time", "3 times", "12 pages": a count with its unit. */
export function formatAmount(n: number, unit: string): string {
  const trimmed = unit.trim();
  const shown = formatNumber(n);
  if (!trimmed) return shown;
  if (n === 1 && trimmed.endsWith('s') && !trimmed.endsWith('ss')) return `${shown} ${trimmed.slice(0, -1)}`;
  return `${shown} ${trimmed}`;
}

/**
 * The progress a goal row (and the Last 8 weeks trend) shows. A past week's linked goal shows what
 * was recorded when the week closed: a ticked goal reads as complete, an unticked one at least its
 * closedCurrent (freezeClosedWeeklyGoals), even when today's logs say less (a log deleted later).
 * A task goal shows its closedCurrent exactly: the task's state now is not that week's.
 */
export function recordedProgress(item: WeeklyGoalItem, prog: GoalProgressResult, isPastWeek: boolean): GoalProgressResult {
  if (!isPastWeek || !isLinkedGoal(item) || prog.needsMetricSelection) return prog;
  if (item.completed || item.done) return { ...prog, current: Math.max(prog.current, prog.target), percent: 100 };
  const closed = item.closedCurrent;
  if (typeof closed !== 'number' || !Number.isFinite(closed)) return prog;
  if (item.linkedModule === 'task') {
    // Unticked, so never complete (the task may have lost subtasks since).
    const current = Math.min(closed, Math.max(prog.target - 1, 0));
    return { ...prog, current, percent: percentOf(current, prog.target) };
  }
  if (closed <= prog.current) return prog;
  return { ...prog, current: closed, percent: percentOf(closed, prog.target) };
}

/**
 * The week's points as the ledger holds them: goal points (weekly_goal_<week>, plus the season
 * split row weekly_goal_<week>_s<N>) and the reflection's award and take-back.
 */
export function weekPointsFromLedger(state: Pick<AppState, 'pointsHistory'>, targetWeekKey: string): { goals: number; reflection: number } {
  const goalId = `weekly_goal_${targetWeekKey}`;
  const reflectionIds = new Set([`weekly_review_${targetWeekKey}`, `weekly_review_rev_${targetWeekKey}`]);
  let goals = 0;
  let reflection = 0;
  for (const e of state.pointsHistory || []) {
    if (!e?.id) continue;
    if (e.id === goalId || e.id.startsWith(`${goalId}_s`)) goals += e.amount || 0;
    else if (reflectionIds.has(e.id)) reflection += e.amount || 0;
  }
  return { goals, reflection };
}

/**
 * Goals the week's points row counted on an earlier day (achieved before today): they keep their
 * points even when unticked or deleted (weeklyScoringGoals). Reads the week's own row and, in a
 * week a season started in, its season row.
 */
export function heldWeekGoals(state: Pick<AppState, 'pointsHistory'>, targetWeekKey: string, todayStartMs: number): CountedGoalRef[] {
  const goalId = `weekly_goal_${targetWeekKey}`;
  const held: CountedGoalRef[] = [];
  for (const e of state.pointsHistory || []) {
    if (e?.id === goalId || e?.id?.startsWith(`${goalId}_s`)) held.push(...heldCountedGoals(e, todayStartMs));
  }
  return held.filter((h, i) => held.findIndex((x) => x.id === h.id) === i);
}

/** Points that deleting this goal takes off the week (0 when it is not one of the counted three, or it was counted on an earlier day). */
export function pointsLostOnDelete(goals: WeeklyGoalItem[], goalId: string, held: CountedGoalRef[] = []): number {
  const before = calculateWeeklyGoalsPoints(weeklyScoringGoals(goals, held)).pointsAwarded;
  const after = calculateWeeklyGoalsPoints(weeklyScoringGoals(goals.filter((g) => g.id !== goalId), held)).pointsAwarded;
  return Math.max(0, before - after);
}
