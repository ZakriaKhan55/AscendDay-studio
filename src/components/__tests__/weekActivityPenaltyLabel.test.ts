// Dashboard "Last 7 days" · Points (views/WeekActivityCard.tsx + weeklyActivity.dailyPoints), audit
// 2026-12-02 C: only penalty rows read "in penalties" (a missed habit, a bad-habit slip or no
// report: the set ascend_period_standings counts as penalty points). Every other negative row (a
// weekly reflection take-back `weekly_review_rev_<week>`, an `admin_adjustment`) reads "taken back".
// Sources are the real negative kinds in point_entries (read-only SQL, 2026-12-02): habit_missed,
// bad_habit_no_report, bad_habit_occurred, admin_adjustment; plus the reflection take-back the
// server writes as source weekly_review.
// Mutation proof: with the old `else bucket.lost -= entry.amount` (every negative a penalty), the
// take-back checks fail.
import { find, findAll, textOf, container } from './domTree';
import type { PointsEntry } from '@/types';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const eq = (a: unknown, b: unknown, msg: string) => assert(a === b, `${msg} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

const g = globalThis as unknown as Record<string, unknown>;
g.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
g.IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } };

const React = await import('react');
const { createRoot } = await import('react-dom/client');
const { flushSync } = await import('react-dom');
const { WeekActivityCard } = await import('../views/WeekActivityCard');
const { dailyPoints, isPenaltyEntry } = await import('@/lib/time/weeklyActivity');

const days = ['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02'];
const row = (id: string, amount: number, source: string, date: string): PointsEntry =>
  ({ id, amount, source, reason: '', timestamp: `${date}T10:00:00.000Z`, metadata: { date } }) as unknown as PointsEntry;

const history: PointsEntry[] = [
  row('focus_award_2026-11-29', 10, 'focus', days[3]),
  row('habit_missed_h1_2026-11-29', -2, 'habit_missed', days[3]),
  row('bad_habit_occurred_b1_2026-11-29', -3, 'bad_habit_occurred', days[3]),
  row('bad_habit_no_report_b2_2026-11-29', -5, 'bad_habit_no_report', days[3]),
  row('weekly_review_rev_2026-W48', -5, 'weekly_review', days[3]),
  row('admin_adjustment_2026-11-30', -7, 'admin_adjustment', days[4]),
  row('skill_award_2026-11-30', 10, 'skill', days[4]),
];

// Classification.
assert(isPenaltyEntry({ id: 'x', source: 'habit_missed' }), 'habit_missed is a penalty');
assert(isPenaltyEntry({ id: 'x', source: 'bad_habit_occurred' }), 'bad_habit_occurred is a penalty');
assert(isPenaltyEntry({ id: 'x', source: 'bad_habit_no_report' }), 'bad_habit_no_report is a penalty');
assert(!isPenaltyEntry({ id: 'weekly_review_rev_2026-W48', source: 'weekly_review' }), 'reflection take-back is not a penalty');
assert(!isPenaltyEntry({ id: 'admin_adjustment_2026-11-02', source: 'admin_adjustment' }), 'admin adjustment is not a penalty');
assert(isPenaltyEntry({ id: 'habit_missed_h1_2026-11-29', source: '' }), 'no source: a penalty id still counts');
assert(!isPenaltyEntry({ id: 'admin_adjustment_habits_2026-11-02', source: '' }), 'no source: other ids are not penalties');

const week = dailyPoints(history, days);
eq(week[3].earned, 10, 'Sun earned');
eq(week[3].lost, 10, 'Sun penalties = 2 + 3 + 5');
eq(week[3].takenBack, 5, 'Sun reflection take-back is taken back, not a penalty');
eq(week[4].lost, 0, 'Mon: admin adjustment is no penalty');
eq(week[4].takenBack, 7, 'Mon: admin adjustment is taken back');
eq(week[0].lost + week[0].takenBack, 0, 'empty day');

// Render: header and tooltips name each kind.
const root = createRoot(container());
flushSync(() => root.render(React.createElement(WeekActivityCard, { points: week, habits: [] })));
const header = find((el) => textOf(el).includes('in penalties') && el.tagName === 'SPAN' && !textOf(el).includes('earned'), 'header deduction text');
eq(textOf(header), '−10 pts in penalties · −12 pts taken back', 'header splits penalties from taken back');
const group = find((el) => el.getAttribute('role') === 'group', 'points chart');
const bars = findAll((el) => el.tagName === 'BUTTON' && group.contains(el));
const sun = String(bars[3].getAttribute('aria-label'));
assert(sun.endsWith('+10 pts · −10 pts in penalties · −5 pts taken back'), `Sun tooltip (${sun})`);
const mon = String(bars[4].getAttribute('aria-label'));
assert(mon.endsWith('+10 pts · −7 pts taken back') && !mon.includes('penalt'), `Mon tooltip has no penalty (${mon})`);

// Only take-backs: no "penalties" word anywhere.
const onlyBack = dailyPoints([row('admin_adjustment_2026-11-30', -7, 'admin_adjustment', days[4])], days);
flushSync(() => root.render(React.createElement(WeekActivityCard, { points: onlyBack, habits: [] })));
const backText = find((el) => el.tagName === 'SPAN' && textOf(el).includes('taken back') && !textOf(el).includes('earned'), 'taken-back header');
eq(textOf(backText), '−7 pts taken back', 'only a take-back: no penalty wording');

console.log('weekActivityPenaltyLabel: all checks passed');
(globalThis as unknown as { process: { exit: (code: number) => never } }).process.exit(0);
