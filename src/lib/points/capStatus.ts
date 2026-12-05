import type { AppState, PointsEntry } from '@/types';
import { todayKey } from '@/lib/time/dates';
import { isHabitAwardEntry } from '@/lib/points/habitAwards';
import { focusPointsOnDay } from '@/lib/points/focusAwards';
import { isWorkoutDayEntry } from '@/lib/points/workoutAwards';
import { isReadingDayEntry } from '@/lib/points/readingAwards';
import { isSkillDayEntry } from '@/lib/points/skillAwards';
import { isBadHabitDayEntry } from '@/lib/points/badHabitAwards';
import { isJournalDayEntry } from '@/lib/points/journalAwards';
import {
  WORKOUT_POINTS,
  READING_POINTS,
  SKILLS_POINTS,
  PFC_POINTS,
  BAD_HABIT_POINTS,
  PRESET_HABIT_POINTS,
  JOURNAL_POINTS,
} from '@/lib/points/pointsConfig';

export type CapId =
  | 'exercise'
  | 'reading'
  | 'skills'
  | 'pfc'
  | 'badHabitsResisted'
  | 'presetHabits'
  | 'journal';
export type CapPeriod = 'daily';

export interface CapStatus {
  capId: CapId;
  period: CapPeriod;
  periodKey: string;
  earned: number;
  cap: number;
  remaining: number;
  isCapped: boolean;
  slotsUsed?: number;
  slotsTotal?: number;
}

/** Points the day's ledger rows that match `isDayRow` hold (the server's rows, or this device's previews). */
function ledgerSum(history: PointsEntry[] | undefined, isDayRow: (entry: PointsEntry) => boolean): number {
  return (history || []).filter((e) => e && isDayRow(e)).reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
}

/**
 * Today's points toward one daily cap, read from the points ledger: the same rows the awarder
 * (server, or the app's preview of it) writes. Per-log pointsAwarded stamps are not read: each
 * device writes them from its own preview, so two devices could sum past the cap, and an award
 * carried only by a unit switch has no log stamp.
 */
export function getCapStatus(
  // Only pointsHistory is read; the log keys stay in the type for CapMeterConnected's prop type.
  state: Pick<
    AppState,
    'workouts' | 'readingLogs' | 'skillLogs' | 'focusLogs' | 'badHabitLogs' | 'habits' | 'journalEntries'
  > &
    Partial<Pick<AppState, 'pointsHistory'>>,
  capId: CapId,
  now: Date
): CapStatus {
  const periodKey = todayKey(now);
  const period: CapPeriod = 'daily';
  const history = state.pointsHistory;
  const status = (cap: number, earned: number, slots?: { slotsUsed: number; slotsTotal: number }): CapStatus => ({
    capId,
    period,
    periodKey,
    earned,
    cap,
    remaining: Math.max(0, cap - earned),
    isCapped: earned >= cap,
    ...slots,
  });

  switch (capId) {
    case 'exercise':
      return status(WORKOUT_POINTS.dailyCap, ledgerSum(history, (e) => isWorkoutDayEntry(e, periodKey)));
    case 'reading':
      return status(READING_POINTS.dailyCap, ledgerSum(history, (e) => isReadingDayEntry(e, periodKey)));
    case 'skills':
      return status(SKILLS_POINTS.dailyCap, ledgerSum(history, (e) => isSkillDayEntry(e, periodKey)));
    case 'pfc':
      // A session crossing midnight splits its points over both days; a late session's gain lands on its own day.
      return status(PFC_POINTS.focus.dailyCap, focusPointsOnDay(history, periodKey));
    case 'badHabitsResisted':
      // Resist rows only; a slip's minus row does not give back cap room.
      return status(
        BAD_HABIT_POINTS.dailyCap,
        ledgerSum(history, (e) => isBadHabitDayEntry(e, periodKey) && Number(e.amount) > 0)
      );
    case 'presetHabits':
      return status(
        PRESET_HABIT_POINTS.dailyCap,
        ledgerSum(history, (e) => isHabitAwardEntry(e) && e.metadata?.periodKey === periodKey)
      );
    case 'journal': {
      const earned = ledgerSum(history, (e) => isJournalDayEntry(e, periodKey));
      return status(JOURNAL_POINTS.entryCompleted, earned, { slotsUsed: earned > 0 ? 1 : 0, slotsTotal: 1 });
    }
    default: {
      const _exhaustive: never = capId;
      throw new Error(`Unknown capId: ${String(_exhaustive)}`);
    }
  }
}
