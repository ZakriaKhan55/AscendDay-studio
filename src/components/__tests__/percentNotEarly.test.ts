// Percent labels never read 100% before the target is truly reached (audit 2026-12-02, fix 2):
// a target plan's "x%" (plans/PlanBody.tsx) and a book's reading progress (reading/bookMeta.ts)
// use percentOf, the app's rule (199/200 is 99%, not a rounded 100%).
// Mutation proof: with the old `Math.min(100, Math.round(current / target * 100))`, the 199/200 and
// 299/300 checks fail.
import '../../lib/__tests__/harness/dom';
import type { ImprovementPlan, UserBook } from '@/types';
const { createElement } = await import('react');
const { renderToString } = await import('react-dom/server');
const { PlanBody } = await import('../plans/PlanBody');
const { bookProgress } = await import('../reading/bookMeta');

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const eq = (got: unknown, want: unknown, msg: string) => assert(got === want, `${msg}: got ${String(got)}, expected ${String(want)}`);

// Reading: one unit per book, current clamped to the length.
const book = (currentAmount: number, totalAmount: number, unit: 'pages' | 'chapters' = 'pages') =>
  ({ id: 'b', title: 'T', author: 'A', status: 'reading', pointsAwarded: 0, addedAt: '', unit, currentAmount, totalAmount }) as unknown as UserBook;
eq(bookProgress(book(299, 300)).percent, 99, '299/300 pages is 99%');
eq(bookProgress(book(300, 300)).percent, 100, '300/300 pages is 100%');
eq(bookProgress(book(350, 300)).percent, 100, 'above the length reads 100%');
eq(bookProgress(book(0, 300)).percent, 0, 'not started is 0%');
eq(bookProgress(book(150, 300)).percent, 50, 'half');
eq(bookProgress(book(12.9, 13, 'chapters')).percent, 99, '12.9/13 chapters is 99%');
eq(bookProgress(book(13, 13, 'chapters')).percent, 100, '13/13 chapters is 100%');

// Plans: the target plan label.
const noop = () => {};
const actions = {
  toggleStep: noop, openProgress: noop, openNewTarget: noop, markJourney: noop, undoJourney: noop,
  addNote: noop, editNote: noop, requestDeleteNote: noop,
} as never;
const plan = (currentProgress: number, targetValue: number) =>
  ({ id: 'p', title: 'Save', planType: 'target_goal', currentProgress, targetValue, targetUnit: 'units', steps: [], createdAt: '' }) as unknown as ImprovementPlan;
const label = (current: number, target: number) => {
  const html = renderToString(createElement(PlanBody, { plan: plan(current, target), actions, expanded: true })).replace(/<!-- -->/g, '');
  const m = html.match(/>(\d+)%</);
  return m ? Number(m[1]) : NaN;
};
eq(label(199, 200), 99, 'target plan 199/200 reads 99%');
eq(label(200, 200), 100, 'target plan 200/200 reads 100%');
eq(label(250, 200), 100, 'over target reads 100%');
eq(label(0, 200), 0, 'nothing yet reads 0%');
eq(label(1, 3), 33, '1/3 reads 33%');

console.log('percentNotEarly: all checks passed');
// The plan modules start app timers on import (like the other component tests): end the process.
(globalThis as unknown as { process: { exit: (code: number) => never } }).process.exit(0);
