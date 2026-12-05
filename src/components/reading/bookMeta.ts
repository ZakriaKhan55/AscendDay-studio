import type { BookCategory, PointsEntry, UserBook } from '@/types';
import { formatDateLong, todayKey } from '@/lib/time/dates';
import { PAGES_PER_CHAPTER, chapterTenths, isChapterBook, readingBonusId, snapReadingAmount } from '@/lib/points/readingAwards';
import { trustedNow } from '@/lib/time/clock';
import { sameName } from '@/lib/items/uniqueNames';
import { percentOf } from '@/lib/items/linkedGoalMetrics';

export type BookUnit = 'pages' | 'chapters';

/** The same book: title and author both match under the app's name rule (lib/uniqueNames). */
export const sameBook = (a: Pick<UserBook, 'title' | 'author'>, b: Pick<UserBook, 'title' | 'author'>): boolean =>
  sameName(a.title, b.title) && sameName(a.author || 'Unknown Author', b.author || 'Unknown Author');

export const DEFAULT_BOOK_LENGTH = 250;

/**
 * The starting length for each unit in a book form: the saved (or catalogue) length for its unit,
 * converted for the other at 1 chapter = 20 pages (pages / 20 rounded up, at least 1; chapters × 20),
 * the same rule as a switch mid-book (unitSwitchDefaults). Switching units shows that unit's entry
 * and typing updates it, so switching back restores what the unit had.
 */
export function lengthsByUnit(unit: BookUnit, total: number): Record<BookUnit, number> {
  return unit === 'chapters'
    ? { pages: total * PAGES_PER_CHAPTER, chapters: total }
    : { pages: total, chapters: Math.max(1, Math.ceil(total / PAGES_PER_CHAPTER)) };
}

/** The book's unit as the forms use it (older rows may carry other spellings); the same rule points use. */
export const bookUnit = (book: Pick<UserBook, 'unit'>): BookUnit => (isChapterBook(book) ? 'chapters' : 'pages');

/** Under the disabled "Count in" select of a finished book (only a book still being read can switch). */
export const UNIT_FINISHED_HINT = 'A finished book keeps its unit.';

/** Under the place a unit switch converts (switchBookUnit writes no log): where the reader was, and the points rule. */
export const unitSwitchNote = (was: number, unit: BookUnit): string =>
  `You were at ${formatAmount(was, unit)}. Points you already earned don’t change.`;

/** "1 page", "12 pages", "3 chapters", "1.5 chapters" (chapters to the nearest tenth). */
export const formatAmount = (amount: number, unit: BookUnit): string => {
  const n = snapReadingAmount(amount, unit);
  return `${n} ${unit === 'chapters' ? (n === 1 ? 'chapter' : 'chapters') : n === 1 ? 'page' : 'pages'}`;
};

export interface BookProgress {
  current: number;
  total: number;
  unit: BookUnit;
  percent: number;
  left: number;
}

/** Progress as shown: the current amount never reads above the length; 100% only once it reaches it (percentOf). */
export function bookProgress(book: UserBook): BookProgress {
  const unit = bookUnit(book);
  const total = Math.max(1, book.totalAmount ?? book.totalPages ?? DEFAULT_BOOK_LENGTH);
  const current = snapReadingAmount(Math.min(total, Math.max(0, book.currentAmount ?? book.currentPage ?? 0)), unit);
  return {
    current,
    total,
    unit,
    percent: percentOf(current, total),
    left: snapReadingAmount(total - current, unit),
  };
}

const dayNumber = (key: string): number => {
  const [y, m, d] = key.split('-').map(Number);
  return Date.UTC(y, (m || 1) - 1, d || 1) / 86400000;
};

export type TargetTone = 'muted' | 'warning' | 'danger' | 'success';

/**
 * The line under a book in progress: ready to finish, overdue, or days left to the target with
 * the daily amount that gets there (today and the target day both count as reading days).
 */
export function targetLine(book: UserBook): { text: string; tone: TargetTone } | null {
  const p = bookProgress(book);
  if (p.left <= 0) return { text: 'Ready to finish', tone: 'success' };
  const target = book.targetFinishDate?.slice(0, 10);
  if (!target || !/^\d{4}-\d{2}-\d{2}$/.test(target)) return null;
  const daysLeft = dayNumber(target) - dayNumber(todayKey(trustedNow()));
  if (daysLeft < 0) return { text: `Target was ${formatDateLong(target)}`, tone: 'danger' };
  // Chapters in tenths (0.4 chapters a day), pages whole.
  const perDay =
    p.unit === 'chapters' ? Math.ceil(chapterTenths(p.left) / (daysLeft + 1)) / 10 : Math.ceil(p.left / (daysLeft + 1));
  if (daysLeft === 0) return { text: `Target is today, ${formatAmount(p.left, p.unit)} to go`, tone: 'warning' };
  return {
    text: `${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} to ${formatDateLong(target)}, about ${formatAmount(perDay, p.unit)} a day`,
    tone: 'muted',
  };
}

/**
 * The finish bonus this book holds: its ledger row (reading_bonus_<id>), else 0. book.pointsAwarded
 * is not read, as in readingBonusAlreadyGiven: a stamp there could outlive a bonus the server refused.
 */
export function bookBonus(book: UserBook, pointsHistory: PointsEntry[]): number {
  const row = pointsHistory.find((e) => e && e.id === readingBonusId(book.id));
  return row ? Math.max(0, Number(row.amount) || 0) : 0;
}

export function matchesBookFilter(
  book: { title: string; author: string; description?: string; reflection?: string; category?: BookCategory | string },
  query: string,
  category: BookCategory | 'all'
): boolean {
  if (category !== 'all' && book.category !== category) return false;
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [book.title, book.author, book.description, book.reflection].some((v) => (v || '').toLowerCase().includes(q));
}

export const timeOf = (iso?: string): number => {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(ms) ? 0 : ms;
};

/** Newest first by the given timestamps (first one present wins). */
export const byNewest =
  (...fields: (keyof UserBook)[]) =>
  (a: UserBook, b: UserBook): number => {
    const pick = (book: UserBook) => timeOf(fields.map((f) => book[f] as string | undefined).find(Boolean));
    return pick(b) - pick(a);
  };
