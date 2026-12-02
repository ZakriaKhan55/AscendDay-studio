// Weekly reading goal on "Any book" (audit 2026-12-02, fix 1): a log in the other unit counts
// converted, exactly as for a goal on one book (1 chapter = 20 pages; pages add 0.1 chapter per
// 2 pages as their running total grows). Before, an any-book goal dropped every log of the other unit.
// Mutation proof: with the old any-book branch (`logs.filter(unitOf === unit)`), checks 1-4 fail.
import { DEFAULT_STATE, type AppState, type ReadingLog, type UserBook, type WeeklyGoalItem } from '@/types';
import { computeLinkedGoalProgress, linkedGoalCrossing } from '../items/linkedGoalMetrics';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const eq = (got: unknown, want: unknown, msg: string) =>
  assert(JSON.stringify(got) === JSON.stringify(want), `${msg}: got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);

const DAY = '2026-11-30';
const at = (h: number) => new Date(`${DAY}T00:00:00Z`).getTime() + h * 3600_000;
const iso = (h: number) => new Date(at(h)).toISOString();
const book = (id: string, unit: 'pages' | 'chapters'): UserBook =>
  ({ id, title: id, author: 'A', status: 'reading', pointsAwarded: 0, addedAt: iso(0), unit }) as UserBook;
const log = (id: string, bookId: string, amount: number, hour: number, unit: 'pages' | 'chapters', o: Partial<ReadingLog> = {}): ReadingLog =>
  ({ id, bookId, date: DAY, pagesRead: amount, unit, createdAt: iso(hour), ...o }) as ReadingLog;
const goal = (key: 'pages_read' | 'chapters_read', targetValue: number, linkedItemId?: string): WeeklyGoalItem =>
  ({ id: 'g', title: 'g', linkedModule: 'reading', linkedItemId, linkedMetricKey: key, targetValue }) as unknown as WeeklyGoalItem;
const books = [book('P', 'pages'), book('C', 'chapters')];
const state = (logs: ReadingLog[]): AppState => ({ ...DEFAULT_STATE, libraryBooks: books, readingLogs: logs }) as AppState;
const progress = (g: WeeklyGoalItem, logs: ReadingLog[]) => computeLinkedGoalProgress(g, state(logs), [DAY]);

// 1. Pages goal, any book: 60 pages (pages book) + 2 chapters (chapters book) = 100 pages.
const mixed = [log('p', 'P', 60, 1, 'pages'), log('c', 'C', 2, 3, 'chapters')];
const pages = progress(goal('pages_read', 100), mixed);
eq([pages.current, pages.percent, pages.unit], [100, 100, 'pages'], 'any-book pages goal: 60 + 2×20');

// 2. Chapters goal, any book: 15 + 10 pages (running total 25 = 1.2 chapters, odd page carried) + 2 chapters = 3.2.
const tenths = [log('p1', 'P', 15, 1, 'pages'), log('p2', 'P', 10, 2, 'pages'), log('c', 'C', 2, 3, 'chapters')];
eq(progress(goal('chapters_read', 5), tenths).current, 3.2, 'any-book chapters goal: 25 pages = 1.2 + 2');

// 3. Same numbers as a goal on one book that holds the same logs (the one-book path is the reference).
{
  const one = [log('p1', 'C', 15, 1, 'pages'), log('p2', 'C', 10, 2, 'pages'), log('c', 'C', 2, 3, 'chapters')];
  const onBook = computeLinkedGoalProgress(goal('chapters_read', 5, 'C'), state(one), [DAY]).current;
  eq(progress(goal('chapters_read', 5), one).current, onBook, 'any book = one book for the same logs (chapters goal)');
  const onBookPages = computeLinkedGoalProgress(goal('pages_read', 100, 'C'), state(one), [DAY]).current;
  eq(progress(goal('pages_read', 100), one).current, onBookPages, 'any book = one book for the same logs (pages goal)');
}

// 4. The achieved moment comes from the converted running total: the chapter log at 03:00 crosses 100 pages.
eq(linkedGoalCrossing(goal('pages_read', 100), state(mixed), [DAY])?.id, 'c', 'crossing is the chapters log');

// 5. Chapter tenths convert to whole pages (0.3 chapter = 6 pages); a log whose book is gone keeps its unit, converted.
eq(progress(goal('pages_read', 100), [log('t', 'C', 0.3, 1, 'chapters')]).current, 6, '0.3 chapter = 6 pages');
eq(progress(goal('pages_read', 100), [log('g', 'gone', 1, 1, 'chapters')]).current, 20, 'gone book, chapters log = 20 pages');
eq(progress(goal('chapters_read', 5), [log('g', 'gone', 30, 1, 'pages', { unit: undefined })]).current, 1.5, 'gone book, no unit = pages, 30 pages = 1.5');

// 6. Unchanged: same-unit logs, Finish logs still count, other weeks never count, two devices count once.
eq(progress(goal('pages_read', 100), [log('p', 'P', 40, 1, 'pages')]).current, 40, 'pages only');
eq(progress(goal('chapters_read', 5), [log('f', 'C', 1, 1, 'chapters', { finish: true })]).current, 1, 'Finish log counts');
eq(progress(goal('pages_read', 100), [log('old', 'C', 2, 1, 'chapters', { date: '2026-11-20' })]).current, 0, 'other week left out');
{
  const dup = { fromAmount: 20, readStartedAt: iso(0) };
  const twice = [log('d1', 'P', 10, 1, 'pages', dup), log('d2', 'P', 10, 2, 'pages', dup)];
  eq(progress(goal('pages_read', 100), twice).current, 10, 'same pages from two devices count once');
}
eq(progress(goal('pages_read', 100), []).percent, 0, 'no logs');

console.log('anyBookGoalUnits: all checks passed');
