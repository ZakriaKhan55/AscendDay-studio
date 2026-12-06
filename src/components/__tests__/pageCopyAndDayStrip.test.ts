// Page copy and the Time Tracker week strip (audit 2026-12-06 L1–L4, I1):
//   L1 template merge toast says "1 block ... (it overlaps)" with the blocks() unit
//   L2 duplicate category names show "made Dec 3" (US order, like the rest of the app)
//   L3 week strip: aria-current="date" only on today, aria-pressed on the selected day
//   L4 Habits lead "To do" counts what is due today (the ring's rule); an open weekly habit
//      Mon–Sat leaves "All clear for today." showing and is named in the hint
//   I1 Reading "Last 7 days" says "1 page"
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import type { Habit, TimeTrackerActivity } from '@/types';
import { DEFAULT_TIME_TRACKER_STATE } from '@/types';
import { habitsDoneToday } from '@/lib/time/weeklyActivity';
import { categoryDisplayNames } from '../views/timeTracker/categoryNames';
import { WeekStrip } from '../views/timeTracker/WeekStrip';
import timeTrackerSrc from '../views/TimeTrackerView.tsx?raw';
import habitsSrc from '../views/HabitTracker.tsx?raw';
import readingSrc from '../views/ReadingHub.tsx?raw';

function assert(condition: unknown, msg: string): void {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}

// L1
assert(
  timeTrackerSrc.includes("`${blocks(result.added)} added, ${result.rejected} left out (${result.rejected === 1 ? 'it overlaps' : 'they overlap'}).`"),
  'merge toast uses blocks() and one-block wording'
);

// L2 (this year's dates carry no year)
const year = new Date().getFullYear();
const cat = (id: string, createdAt: string) => ({ id, name: 'Deep work', color: '#10b981', icon: 'Briefcase', createdAt }) as unknown as TimeTrackerActivity;
const names = categoryDisplayNames([cat('a', `${year}-12-03T08:00:00Z`), cat('b', `${year}-12-04T08:00:00Z`)]);
assert(names.get('a') === 'Deep work · made Dec 3', `US date order (${names.get('a')})`);
assert(names.get('b') === 'Deep work · made Dec 4', `US date order (${names.get('b')})`);

// L3
const strip = renderToString(
  createElement(WeekStrip, { timeTracker: DEFAULT_TIME_TRACKER_STATE, today: '2026-12-02', selectedDateKey: '2026-12-04', onSelect: () => {} })
);
const buttonFor = (label: string) => strip.match(new RegExp(`<button[^>]*aria-label="${label}[^"]*"[^>]*>`))?.[0] ?? '';
const todayBtn = buttonFor('Wednesday, December 2');
const selectedBtn = buttonFor('Friday, December 4');
const otherBtn = buttonFor('Monday, November 30');
assert(todayBtn.includes('aria-current="date"') && todayBtn.includes('aria-pressed="false"'), `today is the current date (${todayBtn})`);
assert(!selectedBtn.includes('aria-current') && selectedBtn.includes('aria-pressed="true"'), `selected day is pressed (${selectedBtn})`);
assert(!otherBtn.includes('aria-current') && otherBtn.includes('aria-pressed="false"'), `other day plain (${otherBtn})`);
assert((strip.match(/aria-current=/g) || []).length === 1, 'one current date');

// L4: Wednesday, daily habit done, weekly habit open → ring 1/1, lead 0, hint names the weekly one.
const habit = (id: string, frequency: 'daily' | 'weekly') => ({ id, name: id, frequency }) as unknown as Habit;
const habits = [habit('walk', 'daily'), habit('review', 'weekly')];
const isDone = (h: Habit) => h.id === 'walk';
const wed = habitsDoneToday(habits, isDone, '2026-12-02');
assert(wed.due === 1 && wed.done === 1, 'Wednesday: weekly habit not due');
const sun = habitsDoneToday(habits, isDone, '2026-12-06');
assert(sun.due === 2 && sun.done === 1, 'Sunday: weekly habit due');
assert(habitsSrc.includes('const openToday = ring.due - ring.done;'), 'lead counts what is due today');
assert(habitsSrc.includes('value: <CountUp value={openToday} />'), 'lead value is openToday');
assert(habitsSrc.includes(': openToday === 0'), '"All clear" follows the ring');
assert(habitsSrc.includes('{toDo.length > 0 && ('), 'weekly habits still listed under To do');

// I1
assert(readingSrc.includes("<CountUp value={pagesThisWeek} /> {pagesThisWeek === 1 ? 'page' : 'pages'}"), 'one page is singular');

console.log('pageCopyAndDayStrip: all checks passed');
