// bookBonus (Reading Hub finished card): the finish bonus comes only from the ledger row, like
// readingBonusAlreadyGiven; a stamp on the book (book.pointsAwarded) is never shown as a bonus.
import type { PointsEntry, UserBook } from '@/types';
import { bookBonus } from '../reading/bookMeta';
import { readingBonusId } from '@/lib/points/readingAwards';

function assert(condition: unknown, msg: string): void {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}

const book = (id: string, pointsAwarded: number) => ({ id, status: 'completed', pointsAwarded }) as unknown as UserBook;
const row = (bookId: string, amount: number): PointsEntry => ({
  id: readingBonusId(bookId), amount, reason: 'Book finished', source: 'reading_bonus', timestamp: 'Thu 2026-10-01 5:00 PM PKT (UTC+05:00)',
});

assert(bookBonus(book('a', 15), []) === 0, 'a stamp with no ledger row shows no bonus');
assert(bookBonus(book('a', 0), [row('a', 20)]) === 20, 'the ledger row is the bonus');
assert(bookBonus(book('a', 15), [row('a', 20)]) === 20, 'the row wins over the stamp');
assert(bookBonus(book('a', 15), [row('a', 0)]) === 0, 'a revoked (0) row shows no bonus');
assert(bookBonus(book('a', 0), [row('b', 20)]) === 0, "another book's row is not this book's bonus");
console.log('bookBonusLedger: all passed');
