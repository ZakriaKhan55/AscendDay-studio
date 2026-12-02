// Reading Hub "Last 7 days" bars (readingWeekBars, Zakria 2026-12-02): bar height = pages + chapters
// at the points rate (1 chapter = PAGES_PER_CHAPTER = 20 pages), full height = the week's biggest
// day but never below 20; Finish logs left out of bars and totals; text totals stay in each unit.
// Mutation proof: with the old bar choice (pages only, chapters only in a chapters-only week) his
// week reads [20,20,0,0,0,0,0] and the first check fails.
// Run under several TZ values (Asia/Karachi, UTC, America/New_York): day keys are plain strings,
// so the result must not move with the device zone.
import type { ReadingLog, UserBook } from '@/types';
import { readingWeekBars } from '../reading/readingWeekBars';
import { PAGES_PER_CHAPTER } from '../points/readingAwards';
import { lastDayKeys } from '../time/weeklyActivity';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const same = (got: unknown, want: unknown, msg: string) =>
  assert(JSON.stringify(got) === JSON.stringify(want), `${msg}: got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);

const TODAY = '2026-12-02'; // Wed
const DAYS = lastDayKeys(7, TODAY); // Thu 11-26 … Wed 12-02
same(DAYS, ['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02'], 'window');
assert(PAGES_PER_CHAPTER === 20, 'points rate is 1 chapter = 20 pages');

const READ = '2026-11-01T10:00:00.000Z';
const pagesBook = { id: 'p', unit: 'pages', status: 'reading' } as UserBook;
const chapterBook = { id: 'c', unit: 'chapters', status: 'reading' } as UserBook;
const BOOKS = [pagesBook, chapterBook];

let n = 0;
const log = (date: string, amount: number, over: Partial<ReadingLog> = {}): ReadingLog => ({
  id: `l${++n}`,
  bookId: 'p',
  date,
  pagesRead: amount,
  unit: 'pages',
  createdAt: `${date}T0${n % 10}:00:00.000Z`,
  ...over,
});
const ch = (date: string, amount: number, over: Partial<ReadingLog> = {}) => log(date, amount, { bookId: 'c', unit: 'chapters', ...over });
const [THU, FRI, SAT, SUN, MON, TUE, WED] = DAYS;

// 1. His exact week: 20 + 20 pages, then 1 chapter Sat–Tue, nothing Wed.
{
  const logs = [
    log(THU, 20, { fromAmount: 220, readStartedAt: READ }),
    log(FRI, 20, { fromAmount: 240, readStartedAt: READ }),
    ch(SAT, 1, { fromAmount: 0, readStartedAt: READ }),
    ch(SUN, 1, { fromAmount: 1, readStartedAt: READ }),
    ch(MON, 1, { fromAmount: 2, readStartedAt: READ }),
    ch(TUE, 1, { fromAmount: 3, readStartedAt: READ }),
  ];
  const w = readingWeekBars(logs, BOOKS, DAYS);
  same(w.unitsByDay, [20, 20, 20, 20, 20, 20, 0], 'his week: six equal bars, empty Wed');
  same(w.max, 20, 'his week: full bar = 20');
  same(w.pagesByDay, [20, 20, 0, 0, 0, 0, 0], 'his week: pages as logged');
  same(w.chaptersByDay, [0, 0, 1, 1, 1, 1, 0], 'his week: chapters as logged');
  same([w.pagesThisWeek, w.chaptersThisWeek], [40, 4], 'his week: header 40 pages · 4 chapters');
}

// 2. Mixed day: 10 pages + 0.5 chapter = 20, the same as a 20-page day.
{
  const w = readingWeekBars([log(MON, 10), ch(MON, 0.5), log(TUE, 20)], BOOKS, DAYS);
  same(w.unitsByDay.slice(4, 6), [20, 20], 'mixed day = 20-page day');
  same([w.pagesByDay[4], w.chaptersByDay[4]], [10, 0.5], 'mixed day text stays in units');
}

// 3. 3 chapters = 60 pages; the week scales to 60.
{
  const w = readingWeekBars([ch(SAT, 3), log(SUN, 60), log(MON, 20)], BOOKS, DAYS);
  same(w.unitsByDay.slice(2, 5), [60, 60, 20], '3 chapters = 60 pages');
  same(w.max, 60, 'max = biggest day above 20');
}

// 4. Chapters-only week: bars in page-equivalents, totals in chapters.
{
  const w = readingWeekBars([ch(THU, 1), ch(FRI, 0.5), ch(WED, 2)], BOOKS, DAYS);
  same(w.unitsByDay, [20, 10, 0, 0, 0, 0, 40], 'chapters-only bars');
  same(w.max, 40, 'chapters-only max');
  same([w.pagesThisWeek, w.chaptersThisWeek], [0, 3.5], 'chapters-only totals');
}

// 5. Pages-only week: bars = pages, as before (only the 20 floor is new).
{
  const w = readingWeekBars([log(THU, 30), log(SAT, 15), log(WED, 45)], BOOKS, DAYS);
  same(w.unitsByDay, w.pagesByDay, 'pages-only bars = pages');
  same(w.unitsByDay, [30, 0, 15, 0, 0, 0, 45], 'pages-only values');
  same(w.max, 45, 'pages-only max');
}

// 6. Small week: biggest day 10 pages -> max stays 20, so that bar is 50%.
{
  const w = readingWeekBars([log(MON, 10), log(TUE, 4)], BOOKS, DAYS);
  same(w.max, 20, 'small week max floor 20');
  same(w.unitsByDay[4] / w.max, 0.5, '10 pages = half bar');
}

// 7. Tenths exact: 0.1 + 0.2 chapter = 0.3 chapter = 6, never float noise.
{
  const w = readingWeekBars([ch(SUN, 0.1), ch(SUN, 0.2), ch(MON, 1.3), ch(MON, -0)], BOOKS, DAYS);
  same(w.unitsByDay[3], 6, '0.1 + 0.2 chapter = 6');
  same(w.chaptersByDay[3], 0.3, 'chapters text 0.3');
  same(w.unitsByDay[4], 26, '1.3 chapters = 26');
  assert(w.unitsByDay.every(Number.isInteger), 'bar values are whole');
}

// 8. Log of a deleted book: counts in its own unit (pages when it has no unit), as before.
{
  const w = readingWeekBars(
    [log(THU, 12, { bookId: 'gone', unit: undefined }), log(FRI, 0.5, { bookId: 'gone2', unit: 'chapters' })],
    BOOKS,
    DAYS
  );
  same(w.unitsByDay.slice(0, 2), [12, 10], 'deleted book logs: pages / own chapters unit');
}

// 9. Same range from two devices counts once (countedReadingAmounts), pages and chapters.
{
  const w = readingWeekBars(
    [
      log(THU, 10, { fromAmount: 20, readStartedAt: READ }),
      log(THU, 10, { fromAmount: 20, readStartedAt: READ }),
      ch(FRI, 1, { fromAmount: 4, readStartedAt: READ }),
      ch(FRI, 1, { fromAmount: 4, readStartedAt: READ }),
    ],
    BOOKS,
    DAYS
  );
  same(w.unitsByDay.slice(0, 2), [10, 20], 'two devices counted once');
  same([w.pagesThisWeek, w.chaptersThisWeek], [10, 1], 'two devices totals once');
}

// 10. Finish logs (unread pages Finish adds, 0 points) are out of bars and totals, both forms of the flag.
{
  const w = readingWeekBars(
    [
      log(TUE, 20, { fromAmount: 100, readStartedAt: READ }),
      log(TUE, 150, { fromAmount: 120, readStartedAt: READ, finish: true }),
      ch(WED, 5, { finish: 'true' as unknown as boolean }),
      ch(WED, 1),
    ],
    BOOKS,
    DAYS
  );
  same(w.unitsByDay.slice(5), [20, 20], 'finish logs left out of bars');
  same([w.pagesThisWeek, w.chaptersThisWeek], [20, 1], 'finish logs left out of totals');
  same(w.max, 20, 'finish log does not stretch the scale');
}

// 11. Logs outside the window and an empty week.
{
  const w = readingWeekBars([log('2026-11-25', 80), log('2026-12-03', 80)], BOOKS, DAYS);
  same(w.unitsByDay, [0, 0, 0, 0, 0, 0, 0], 'outside the window');
  same(w.max, 20, 'empty week max 20');
}

console.log(`readingWeekBars: all checks passed (TZ=${Intl.DateTimeFormat().resolvedOptions().timeZone})`);
