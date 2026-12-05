import type { PointsEntry, WorkoutLog } from '@/types';
import { WORKOUT_POINTS, calculateWorkoutPoints } from './pointsConfig';
import { timeMsOr } from '../time/dates';
import { awardGainedAt, gainedAtField } from './awardGainedAt';

/**
 * Workout points are written by the server (supabase/migrations/20261015140000_server_workout_awards.sql):
 * one row per local day, the day's workouts' points up to the daily cap. The app computes the same
 * row only to show it before the server's copy arrives; it never uploads it, and the server skips
 * any app write to it. Change both sides together.
 */

export const workoutAwardId = (day: string) => `workout_award_${day}`;

/** The day's award row (the ledger holds no other workout rows: every point row is the server's). */
export const isWorkoutDayEntry = (entry: PointsEntry, day: string): boolean => entry.id === workoutAwardId(day);

/**
 * @deprecated Always false: no app-written workout award exists (point_entries has none, deleted
 * rows included, and the database drops app writes). Kept only until ExerciseTracker stops passing it.
 */
export const isRetiredAppWorkoutAward = (_entry: PointsEntry): boolean => false;

const timeOf = (value: string): number => timeMsOr(value, Infinity);

/**
 * Mirror of ascend_recompute_workout_awards: the award entry of one local day (null when the
 * day earns nothing), and each workout's share of the cap in log order (shown on the workout).
 * The row's time follows the server: a day whose row already exists (existing, the live ledger row)
 * keeps that row's time and only the amount changes; a new row is stamped at the day's first
 * earning log, clamped to [dayStartMs, nowMs]. A rise over the existing row stamps gainedAt (awardGainedAt).
 */
export function computeWorkoutAwards(
  workouts: WorkoutLog[],
  day: string,
  dayStartMs: number,
  nowMs: number,
  existing?: PointsEntry | null
): { entry: PointsEntry | null; workoutPoints: Map<string, number> } {
  const dayWorkouts = workouts
    .filter((w) => w && w.date === day)
    .sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const workoutPoints = new Map<string, number>();
  let used = 0;
  let firstMs: number | null = null;
  for (const w of dayWorkouts) {
    const { pointsToAward } = calculateWorkoutPoints(w.unit, w.amount, w.durationMinutes, WORKOUT_POINTS.dailyCap - used);
    workoutPoints.set(w.id, pointsToAward);
    used += pointsToAward;
    if (firstMs === null && used > 0) firstMs = timeOf(w.createdAt);
  }
  if (used <= 0) return { entry: null, workoutPoints };

  const at = Math.min(Math.max(firstMs !== null && Number.isFinite(firstMs) ? firstMs : nowMs, dayStartMs), nowMs);
  const id = workoutAwardId(day);
  const kept = existing && existing.id === id ? existing : null;
  return {
    entry: {
      id,
      amount: used,
      reason: `Workouts logged (${dayWorkouts.length})`,
      source: 'exercise',
      timestamp: existing && existing.id === id ? existing.timestamp : new Date(at).toISOString(),
      metadata: { date: day, workouts: dayWorkouts.length },
      ...gainedAtField(awardGainedAt(kept, used, nowMs)),
    },
    workoutPoints,
  };
}
