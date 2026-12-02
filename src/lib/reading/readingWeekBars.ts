import type { ReadingLog, UserBook } from '@/types';
import { chapterTenths, countedReadingAmounts, isFinishLog, logUnit, PAGES_PER_CHAPTER, PAGES_PER_CHAPTER_TENTH } from '../points/readingAwards';
import { sumPerDay } from '../time/weeklyActivity';

export interface ReadingWeekBars {
  /** Pages read per day (page logs only), as logged. */
  pagesByDay: number[];
  /** Chapters read per day (chapter logs only), to the nearest tenth. */
  chaptersByDay: number[];
  /** Bar height per day: pages + chapters at the points rate (1 chapter = PAGES_PER_CHAPTER pages), always whole. */
  unitsByDay: number[];
  pagesThisWeek: number;
  chaptersThisWeek: number;
  /** Full-bar value: the week's biggest day, never below one chapter (PAGES_PER_CHAPTER, the daily cap). */
  max: number;
}

/**
 * The Reading Hub's "Last 7 days" numbers for `days` (oldest first). Each log counts as for points
 * and weekly goals (countedReadingAmounts: its own unit, the same range from two devices once).
 * A Finish log (the unread pages Finish adds, no page points; isFinishLog) is left out of bars
 * and totals: those pages were not read that day. The text keeps each unit as logged (never
 * converted, Zakria 2026-11-12); only the bar height puts chapters in pages, at the rate points use
 * (Zakria 2026-12-02), so a 1-chapter day and a 20-page day are the same height.
 */
export function readingWeekBars(logs: ReadingLog[], books: UserBook[], days: string[]): ReadingWeekBars {
  const bookById = new Map(books.filter(Boolean).map((b) => [b.id, b]));
  const first = days[0] ?? '';
  const inWeek = logs.filter((l) => l && typeof l.date === 'string' && l.date >= first);
  const counted = countedReadingAmounts(inWeek, books);
  const read = inWeek.filter((l) => !isFinishLog(l));
  const inChapters = (l: ReadingLog) => logUnit(l, bookById.get(l.bookId ?? '')) === 'chapters';
  const amountOf = (l: ReadingLog) => counted.get(l) ?? 0;

  const pagesByDay = sumPerDay(read, days, (l) => (inChapters(l) ? 0 : amountOf(l)));
  // Chapters add up in whole tenths, so 0.1 + 0.2 reads 0.3.
  const chapterTenthsByDay = sumPerDay(read, days, (l) => (inChapters(l) ? chapterTenths(amountOf(l)) : 0));
  const unitsByDay = pagesByDay.map((p, i) => p + chapterTenthsByDay[i] * PAGES_PER_CHAPTER_TENTH);
  return {
    pagesByDay,
    chaptersByDay: chapterTenthsByDay.map((t) => t / 10),
    unitsByDay,
    pagesThisWeek: pagesByDay.reduce((sum, p) => sum + p, 0),
    chaptersThisWeek: chapterTenthsByDay.reduce((sum, t) => sum + t, 0) / 10,
    max: Math.max(PAGES_PER_CHAPTER, ...unitsByDay),
  };
}
