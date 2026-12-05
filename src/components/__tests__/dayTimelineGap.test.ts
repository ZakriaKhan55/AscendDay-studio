// Time Tracker day timeline (audit 2026-12-05 M2): a free gap today is offered only from now on
// (rounded up to 5 min) and only while 15+ minutes of it are left, so a tap never pre-fills an
// empty (10:00–10:00) or backwards (10:05–10:02, read as a 23h overnight) block, and the row shows
// the time still free, not the whole gap.
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import type { TimeTrackerActivity, TimeTrackerBlock } from '@/types';
import { plannableGap } from '../views/timeTracker/dayMeta';
import { DayTimeline } from '../views/timeTracker/DayTimeline';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const textOf = (html: string) => html.replace(/<!-- -->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

// plannableGap: 09:00–10:00 gap.
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
assert(eq(plannableGap(540, 600, undefined, 15), { start: 540, end: 600 }), 'future day: whole gap');
assert(eq(plannableGap(540, 600, 500, 15), { start: 540, end: 600 }), 'before the gap: whole gap');
assert(eq(plannableGap(540, 600, 581, 15), { start: 585, end: 600 }), 'inside: from now rounded up to 5');
assert(plannableGap(540, 600, 586, 15) === null, 'under 15 min left: not offered');
assert(plannableGap(540, 600, 597, 15) === null, 'now 9:57, block at 10:00: no 10:00–10:00 prefill');
assert(plannableGap(540, 602, 601, 15) === null, 'now 10:01, block at 10:02: no backwards prefill');
assert(plannableGap(1380, 1440, 1437, 15) === null, 'end of day at 23:57: no 24:00 start');

const activity = { id: 'a1', name: 'Work', color: '#10b981', icon: 'Briefcase' } as unknown as TimeTrackerActivity;
const block = (id: string, startTime: string, endTime: string) =>
  ({ id, activityId: 'a1', date: '2026-12-05', startTime, endTime, completed: false, skipped: false }) as unknown as TimeTrackerBlock;
const noop = () => {};
const render = (nowMinutes: number) =>
  textOf(
    renderToString(
      createElement(DayTimeline, {
        items: [{ block: block('b1', '08:00', '09:00') }, { block: block('b2', '10:00', '11:00') }],
        activityMap: new Map([['a1', activity]]),
        theme: 'dark',
        mode: 'today',
        nowMinutes,
        onToggleDone: noop,
        onSkip: noop,
        onUndoSkip: noop,
        onEdit: noop,
        onDelete: noop,
        onOpenModule: noop,
        onAddInGap: noop,
      })
    )
  );

const at940 = render(580);
assert(at940.includes('Free · 20m'), `remaining free time shown at 9:40: ${at940}`);
assert(!at940.includes('Free · 1h '), 'not the whole 9:00–10:00 gap');
const at950 = render(590);
assert(!at950.includes('Free · 10m') && !at950.includes('9:50 AM Free'), `9:50: the 10-minute rest is not offered: ${at950}`);

console.log('dayTimelineGap: all checks passed');
