import { Habit, PointsEntry } from '@/types';
import { addDays, parseDate, todayKey } from './dates';
import { isDailyHabit } from '../points/habitAwards';

/** The last `count` local date keys, oldest first, ending today. */
export function lastDayKeys(count: number, today = todayKey()): string[] {
  return Array.from({ length: count }, (_, i) => addDays(today, i - (count - 1)));
}

export interface DayPoints {
  day: string;
  earned: number;
  /** Penalties (a missed habit, a bad-habit slip or no report) as a positive number. */
  lost: number;
  /** Other negative rows (a reflection take-back, an admin adjustment) as a positive number. */
  takenBack: number;
}

/**
 * The ledger sources that are penalties: the same set ascend_period_standings counts as a member's
 * penalty points (league tie-break). Every other negative row is points taken back, not a penalty.
 */
const PENALTY_SOURCES = new Set(['habit_missed', 'bad_habit_no_report', 'bad_habit_occurred']);

/** A negative ledger row that is a penalty: by its source, else by its id (`<source>_<item>_<day>`) for a row without one. */
export function isPenaltyEntry(entry: Pick<PointsEntry, 'id' | 'source'>): boolean {
  if (typeof entry.source === 'string' && entry.source) return PENALTY_SOURCES.has(entry.source);
  const id = typeof entry.id === 'string' ? entry.id : '';
  return Array.from(PENALTY_SOURCES).some((src) => id.startsWith(`${src}_`));
}

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
/** Server ledger ids end in the local day they are for (`habit_award_<habit>_<day>`, `time_tracker_<day>`, …). */
const ID_DAY = /_(\d{4}-\d{2}-\d{2})$/;

/**
 * The local day an entry belongs to. The day the row names comes first: `metadata.date`,
 * `metadata.periodKey` or `metadata.period` (a daily habit's day; a weekly period is a week key and
 * does not count), else the day at the end of its id. A row's timestamp can sit outside its day
 * (a missed-day penalty is issued just after the day ends, the time tracker's grace window stamps
 * yesterday's row today, server rows are clamped in the profile timezone), so it is only the
 * fallback, read on this device's local day. Display only: league points read the server ledger.
 */
export function entryDay(entry: PointsEntry): string | null {
  const meta = entry.metadata;
  for (const named of [meta?.date, meta?.periodKey, meta?.period]) {
    if (typeof named === 'string' && DAY_KEY.test(named)) return named;
  }
  const idDay = typeof entry.id === 'string' ? ID_DAY.exec(entry.id)?.[1] : undefined;
  if (idDay) return idDay;
  const date = parseDate(entry.timestamp);
  return date ? todayKey(date) : null;
}

/** Points earned, lost to penalties and taken back per local day, from the points ledger. */
export function dailyPoints(history: PointsEntry[], days: string[]): DayPoints[] {
  const byDay = new Map<string, DayPoints>(days.map((day) => [day, { day, earned: 0, lost: 0, takenBack: 0 }]));
  for (const entry of history) {
    if (!entry || !Number.isFinite(entry.amount)) continue;
    const key = entryDay(entry);
    const bucket = key ? byDay.get(key) : undefined;
    if (!bucket) continue;
    if (entry.amount >= 0) bucket.earned += entry.amount;
    else if (isPenaltyEntry(entry)) bucket.lost -= entry.amount;
    else bucket.takenBack -= entry.amount;
  }
  return days.map((day) => byDay.get(day)!);
}

export interface DayHabits {
  day: string;
  done: number;
  /** Daily habits that existed on that day. */
  total: number;
}

/** Percent of a day's daily habits done, 0..100 (0 on a day with none), the scale of both Last 7 days habit charts. */
export const habitDayPercent = (d: DayHabits): number => (d.total > 0 ? (d.done / d.total) * 100 : 0);

/**
 * The habits "today" counts on the Dashboard (its ring and "All done for today"): every daily
 * habit, and a weekly habit once it is done this week or on Sunday, the last day of its week (the
 * week it is missed in ends that night). Earlier in the week an open weekly habit does not hold up
 * today, the same as the Last 7 days chart, which counts daily habits only.
 */
export function habitsDueToday(habits: Habit[], isDone: (habit: Habit) => boolean, today = todayKey()): Habit[] {
  const lastDayOfWeek = parseDate(today)?.getDay() === 0;
  return habits.filter((h) => h.frequency !== 'weekly' || lastDayOfWeek || isDone(h));
}

/** The "x / y habits done today" both hero rings show (Dashboard and Habits page): habitsDueToday, and how many of them are done. */
export function habitsDoneToday(habits: Habit[], isDone: (habit: Habit) => boolean, today = todayKey()): { done: number; due: number } {
  const due = habitsDueToday(habits, isDone, today);
  return { done: due.filter(isDone).length, due: due.length };
}

/**
 * Daily habits completed per local day. Weekly habits are left out: they are done once per
 * week, so they have no per-day completion to count.
 */
export function dailyHabitCompletions(habits: Habit[], days: string[]): DayHabits[] {
  const daily = habits.filter(isDailyHabit);
  return days.map((day) => {
    let done = 0;
    let total = 0;
    for (const habit of daily) {
      if (habit.createdAtPeriod && habit.createdAtPeriod > day) continue;
      total++;
      const completions = habit.completions as Habit['completions'] | string[] | undefined;
      // Legacy accounts stored completions as an array of keys (store.isHabitDone handles both).
      const isDone = Array.isArray(completions) ? completions.includes(day) : completions?.[day]?.done === true;
      if (isDone) done++;
    }
    return { day, done, total };
  });
}

/**
 * A per-day total from any log dated with a YYYY-MM-DD key (skill minutes, pages read,
 * workout minutes), one number per entry of `days`.
 */
export function sumPerDay<T extends { date: string }>(logs: T[], days: string[], amount: (log: T) => number): number[] {
  const byDay = new Map(days.map((day) => [day, 0]));
  for (const log of logs) {
    const current = log ? byDay.get(log.date) : undefined;
    const value = current === undefined ? NaN : amount(log);
    if (current !== undefined && Number.isFinite(value)) byDay.set(log.date, current + value);
  }
  return days.map((day) => byDay.get(day)!);
}
