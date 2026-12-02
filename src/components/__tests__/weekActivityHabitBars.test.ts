// Dashboard "Last 7 days" · Habits (views/WeekActivityCard.tsx), audit 2026-12-02 fix 3: each bar is
// the day's percent of daily habits done on a 0..100 scale, the same as the Habits page strip
// (habitDayPercent). Before, bars were done counts against the week's biggest daily total, so a day
// with 1 of 1 habits done (a habit added mid-week) drew below a full 4 of 4 day.
// Tooltips keep "x/y habits"; a day with no daily habits reads "no daily habits", as on the strip.
// Mutation proof: with the old `value: d.done` + `max = largest total`, the 1/1 and 2/4 checks fail.
import { find, findAll, propsOf, textOf, container, type El } from './domTree';
import type { DayHabits, DayPoints } from '@/lib/time/weeklyActivity';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const eq = (a: unknown, b: unknown, msg: string) => assert(a === b, `${msg} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

// The tab strip and chart watch their size; nothing here depends on it.
const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
g.IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } };

const React = await import('react');
const { createRoot } = await import('react-dom/client');
const { flushSync } = await import('react-dom');
const { WeekActivityCard } = await import('../views/WeekActivityCard');
const { habitDayPercent } = await import('@/lib/time/weeklyActivity');

// The helper both charts use.
eq(habitDayPercent({ day: 'd', done: 1, total: 1 }), 100, '1/1 = 100');
eq(habitDayPercent({ day: 'd', done: 2, total: 4 }), 50, '2/4 = 50');
eq(habitDayPercent({ day: 'd', done: 0, total: 0 }), 0, 'no habits = 0, never NaN');

const days = ['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02'];
const habits: DayHabits[] = [
  { day: days[0], done: 0, total: 0 }, // before the first habit existed
  { day: days[1], done: 1, total: 1 }, // one habit, done
  { day: days[2], done: 0, total: 1 },
  { day: days[3], done: 2, total: 4 },
  { day: days[4], done: 4, total: 4 },
  { day: days[5], done: 3, total: 4 },
  { day: days[6], done: 1, total: 4 },
];
const points: DayPoints[] = days.map((day) => ({ day, earned: 10, lost: 0, takenBack: 0 }));

const root = createRoot(container());
flushSync(() => root.render(React.createElement(WeekActivityCard, { points, habits })));
const habitsTab = find((el) => el.getAttribute('role') === 'tab' && textOf(el).includes('Habits'), 'Habits tab');
flushSync(() => (propsOf(habitsTab).onClick as () => void)());

const group = find((el) => el.getAttribute('role') === 'group' && String(el.getAttribute('aria-label')).startsWith('Daily habits'), 'habit chart');
const bars = findAll((el) => el.tagName === 'BUTTON' && group.contains(el));
eq(bars.length, 7, 'seven bars');
const height = (bar: El) => String((propsOf(bar.childNodes.find((c) => c.tagName === 'SPAN') as El).style as { height: string }).height);

eq(height(bars[1]), 'max(100%, 8px)', '1 of 1 done draws full height');
eq(height(bars[4]), 'max(100%, 8px)', '4 of 4 done draws full height (same as 1 of 1)');
eq(height(bars[3]), 'max(50%, 8px)', '2 of 4 draws half');
eq(height(bars[2]), 'max(0%, 3px)', '0 of 1 is the empty sliver');
eq(height(bars[0]), 'max(0%, 3px)', 'a day with no habits is the empty sliver');

// Tooltips keep counts.
assert(String(bars[3].getAttribute('aria-label')).endsWith(': 2/4 habits'), 'tooltip keeps 2/4 habits');
assert(String(bars[0].getAttribute('aria-label')).endsWith(': no daily habits'), 'a day with no daily habits says so');

// Header stays the pooled share (11 of 18 = 61%).
assert(String(group.getAttribute('aria-label')).includes('61% overall'), 'header % unchanged (pooled)');

console.log('weekActivityHabitBars: all checks passed');
(globalThis as unknown as { process: { exit: (code: number) => never } }).process.exit(0);
