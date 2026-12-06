// U14 (2026-11-12): the award mirrors share localDayOf / timeMsOr from dates.ts. Each mirror keeps
// its own fallback for a time that does not parse: habit, reading, skill and workout sort it last
// (Infinity), bad habits sort it first (0). Award results must stay exactly as before.
// 2026-12-06 (final audit lib-features I-1..I-3), each as its live SQL:
//   habit check time = the first of completion/habit updatedAt, createdAt that parses
//   (coalesce(ascend_instant(...))); cap ties by id byte order (COLLATE "C"), unknown times last;
//   weekly goal completion time = the epoch when nothing parses (coalesce(greatest(...), epoch)).
import type { BadHabit, BadHabitLog, Habit, ReadingLog, Skill, SkillSessionLog, UserBook, WeeklyGoalItem, WorkoutLog } from '@/types';
import { localDayOf, timeMsOr, todayKey } from '../time/dates';
import { computeHabitAwards } from '../points/habitAwards';
import { getWeeklyGoalCompletionTime, recomputeTodayPresetPoints } from '../points/pointsConfig';
import { computeReadingDayAward } from '../points/readingAwards';
import { computeSkillAwards } from '../points/skillAwards';
import { computeWorkoutAwards } from '../points/workoutAwards';
import { badHabitResistId, computeBadHabitAwards } from '../points/badHabitAwards';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const eq = (a: unknown, b: unknown, msg: string) => assert(Object.is(a, b), `${msg} (got ${String(a)}, want ${String(b)})`);

const DAY = '2026-10-20';
const START = new Date(`${DAY}T00:00:00`).getTime();
const NOW = START + 20 * 3600_000;
const at = (h: number) => new Date(START + h * 3600_000).toISOString();
const BAD = 'not a time';

// 1. The shared helpers give the same value as the old per-file copies, for every kind of input.
{
  const oldInfinity = (value: string) => {
    const ms = new Date(value).getTime();
    return Number.isNaN(ms) ? Infinity : ms;
  };
  const oldZero = (value?: string) => {
    const ms = new Date(value || 0).getTime();
    return Number.isNaN(ms) ? 0 : ms;
  };
  const oldLocalDayOf = (timestamp: string) => {
    const d = new Date(timestamp);
    return Number.isNaN(d.getTime()) ? null : todayKey(d);
  };
  const inputs = [at(9), '2026-10-20', BAD, '', undefined, null, 0] as unknown as string[];
  for (const v of inputs) {
    eq(timeMsOr(v, Infinity), oldInfinity(v), `Infinity fallback for ${JSON.stringify(v)}`);
    eq(timeMsOr(v, 0), oldZero(v), `0 fallback for ${JSON.stringify(v)}`);
  }
  for (const v of [at(9), at(23.99), BAD, ''])
    eq(localDayOf(v), oldLocalDayOf(v), `localDayOf ${JSON.stringify(v)}`);
}

// 2. Habit: a check time that does not parse falls back to the habit's updatedAt, then createdAt
// (SQL coalesce of ascend_instant); only when none parses does the check count as latest.
{
  const habit = (id: string, checkedAt: string, updatedAt = at(-1), createdAt = at(-100)): Habit =>
    ({
      id,
      name: 'Cold shower',
      frequency: 'daily',
      points: 2,
      isPreset: true,
      category: 'Physical Health',
      createdAt,
      updatedAt,
      completions: { [DAY]: { done: true, updatedAt: checkedAt } },
      createdAtPeriod: DAY,
      missedPeriods: [],
      consecutiveMisses: 0,
    }) as unknown as Habit;
  // 'a' falls back to its updatedAt (yesterday 23:00), earlier than z's check: a is the earliest.
  let r = computeHabitAwards([habit('a', BAD), habit('z', at(9))], DAY, START, NOW);
  eq(r.allocation.a, 2, 'habit: a bad check time falls back to updatedAt, the earliest check earns');
  eq(r.allocation.z ?? 0, 0, 'habit: the later check is a duplicate');
  eq(r.entries.length, 1, 'habit: one row');
  eq(r.entries[0]?.timestamp, new Date(START).toISOString(), 'habit: row at the day start (fallback time before it)');
  // A bad updatedAt too: createdAt is used.
  r = computeHabitAwards([habit('a', BAD, BAD), habit('z', at(9))], DAY, START, NOW);
  eq(r.allocation.a, 2, 'habit: bad updatedAt too, createdAt is the check time');
  // Nothing parses: the check counts as latest and its row is stamped now.
  r = computeHabitAwards([habit('a', BAD, BAD, BAD), habit('z', at(9))], DAY, START, NOW);
  eq(r.allocation.z, 2, 'habit: nothing parses, the parsed check earns');
  eq(r.allocation.a ?? 0, 0, 'habit: nothing parses, that check is a duplicate');
  r = computeHabitAwards([habit('a', BAD, BAD, BAD)], DAY, START, NOW);
  eq(r.entries[0]?.timestamp, new Date(NOW).toISOString(), 'habit: nothing parses, row at now (SQL coalesce(checked_at, now()))');
}

// 7. Habit cap order: a tie breaks by id byte order (SQL COLLATE "C": 'B' < 'a'), unknown times last.
{
  const item = (id: string, updatedAt: string) => ({ id, nominalPoints: 10, updatedAt });
  eq(recomputeTodayPresetPoints([item('a', at(9)), item('B', at(9))]).B, 10, 'cap tie: byte order puts B before a');
  eq(recomputeTodayPresetPoints([item('a', at(9)), item('B', at(9))]).a, 0, 'cap tie: a after B gets nothing');
  eq(recomputeTodayPresetPoints([item('z', BAD), item('y', BAD)]).y, 10, 'cap: two unknown times break by id too');
  eq(recomputeTodayPresetPoints([item('a', BAD), item('z', at(9))]).z, 10, 'cap: an unknown time goes last');
}

// 8. Weekly goal completion time: the epoch when nothing parses, never NaN.
{
  const goal = (g: Partial<WeeklyGoalItem>) => g as WeeklyGoalItem;
  eq(getWeeklyGoalCompletionTime(goal({ completedAt: BAD })), 0, 'goal: bad completedAt, no createdAt -> epoch');
  eq(getWeeklyGoalCompletionTime(goal({ completedAt: BAD, createdAt: BAD, linkEditedAt: '' })), 0, 'goal: nothing parses -> epoch');
  eq(getWeeklyGoalCompletionTime(goal({})), 0, 'goal: no times -> epoch');
  eq(getWeeklyGoalCompletionTime(goal({ completedAt: BAD, createdAt: at(4) })), new Date(at(4)).getTime(), 'goal: bad completedAt -> createdAt');
  eq(getWeeklyGoalCompletionTime(goal({ completedAt: at(9), createdAt: at(4), linkEditedAt: at(10) })), new Date(at(10)).getTime(), 'goal: latest of the three');
}

// 3. Reading: an unparsed log time goes after the parsed one in the cap order.
{
  const books = [{ id: 'b1', unit: 'pages', status: 'reading' } as unknown as UserBook];
  const rlog = (id: string, createdAt: string): ReadingLog => ({ id, bookId: 'b1', date: DAY, pagesRead: 40, createdAt });
  const { entry, logPoints } = computeReadingDayAward([rlog('a', BAD), rlog('z', at(9))], books, DAY, START, NOW);
  eq(logPoints.get('z'), 10, 'reading: parsed log fills the cap');
  eq(logPoints.get('a'), 0, 'reading: unparsed log comes after');
  eq(entry?.timestamp, at(9), 'reading: row at the parsed log');
}

// 4. Skill: same order rule.
{
  const skills = [{ id: 's1' } as unknown as Skill];
  const slog = (id: string, createdAt: string): SkillSessionLog =>
    ({ id, skillId: 's1', date: DAY, durationMinutes: 600, createdAt }) as unknown as SkillSessionLog;
  const { entry, sessionPoints } = computeSkillAwards([slog('a', BAD), slog('z', at(9))], skills, DAY, START, NOW);
  eq(sessionPoints.get('z'), 10, 'skill: parsed session fills the cap');
  eq(sessionPoints.get('a'), 0, 'skill: unparsed session comes after');
  eq(entry?.timestamp, at(9), 'skill: row at the parsed session');
}

// 5. Workout: same order rule.
{
  const wlog = (id: string, createdAt: string): WorkoutLog =>
    ({ id, date: DAY, type: 'Running', unit: 'mins', durationMinutes: 600, amount: 600, createdAt }) as unknown as WorkoutLog;
  const { entry, workoutPoints } = computeWorkoutAwards([wlog('a', BAD), wlog('z', at(9))], DAY, START, NOW);
  eq(workoutPoints.get('z'), 10, 'workout: parsed workout fills the cap');
  eq(workoutPoints.get('a'), 0, 'workout: unparsed workout comes after');
  eq(entry?.timestamp, at(9), 'workout: row at the parsed workout');
}

// 6. Bad habit: an unparsed log time counts as earliest (0), so that log is the day's resist,
// and its row is stamped at the start of the day.
{
  const habits: BadHabit[] = [{ id: 'p', name: 'Porn', isPreset: true, createdAt: new Date(START - 30 * 86400_000).toISOString() }];
  const blog = (id: string, createdAt: string): BadHabitLog => ({
    id,
    badHabitId: 'p',
    date: DAY,
    status: 'resisted',
    pointsAwardedOrDeducted: 0,
    createdAt,
  });
  const { entries, logPoints } = computeBadHabitAwards(habits, [blog('z', at(9)), blog('a', BAD)], [], DAY, START, NOW, 0);
  eq(logPoints.get('a'), 3, 'bad habit: unparsed log is first and earns');
  eq(logPoints.get('z'), 0, 'bad habit: the later log earns nothing');
  const row = entries.find((e) => e.id === badHabitResistId('p', DAY));
  eq(row?.timestamp, new Date(START).toISOString(), 'bad habit: row at the start of the day');
}

console.log('awardTimeFallbacks: all passed');
