// Skills "Clear older logs" never clears a log inside the Last 7 days window, the local days the
// Skills chart and its total read from live logs (audit 2026-12-02, B). Earlier logs still go, and
// their minutes still move to the skill's clearedMinutes so hours and level hold.
// The action itself moves the cut back to the window's first day, so even a later `beforeDate`
// (the old caller passed this week's Monday; here today) can't empty a day the chart shows.
// Mutation proof: without the clamp in useSkillActions.clearSkillLogsBefore, the logs of 1-6 days
// ago are cleared and the "kept" checks fail.
import './harness/dom';
import type { AppState, Skill, SkillSessionLog } from '@/types';
const { createElement } = await import('react');
const { renderToString } = await import('react-dom/server');
const { useSkillActions } = await import('../actions/useSkillActions');
const { addDays, todayKey } = await import('../time/dates');
const { lastDayKeys, sumPerDay } = await import('../time/weeklyActivity');

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const eq = (got: unknown, want: unknown, msg: string) => assert(got === want, `${msg}: got ${String(got)}, expected ${String(want)}`);

const today = todayKey();
const skill = { id: 'sk', name: 'Guitar', level: 'beginner', createdAt: '2026-01-01T00:00:00.000Z', clearedMinutes: 5 } as unknown as Skill;
const log = (daysAgo: number, mins: number): SkillSessionLog =>
  ({ id: `l${daysAgo}`, skillId: 'sk', date: addDays(today, -daysAgo), durationMinutes: mins, pointsAwarded: 0, createdAt: '' }) as unknown as SkillSessionLog;
const logs = [log(0, 30), log(1, 31), log(3, 33), log(6, 36), log(7, 37), log(20, 40)];

let state = { skills: [skill], skillLogs: logs, deletedEntityIds: [], weeklyGoals: [], pointsHistory: [] } as unknown as AppState;
const setState = ((updater: AppState | ((prev: AppState) => AppState)) => {
  state = typeof updater === 'function' ? updater(state) : updater;
  return undefined;
}) as never;

let actions: ReturnType<typeof useSkillActions> | null = null;
function Grab() {
  actions = useSkillActions(setState, () => state);
  return null;
}
renderToString(createElement(Grab));
assert(actions !== null, 'actions captured');

const window7 = lastDayKeys(7);
const chartBefore = sumPerDay(state.skillLogs, window7, (l) => l.durationMinutes);

// A cut later than the window's first day (today) still keeps every log of the last 7 days.
actions!.clearSkillLogsBefore(today);
const ids = new Set(state.skillLogs.map((l) => l.id));
for (const kept of ['l0', 'l1', 'l3', 'l6']) assert(ids.has(kept), `${kept} (inside the Last 7 days) kept`);
assert(!ids.has('l7') && !ids.has('l20'), 'logs older than the last 7 days cleared');
eq(state.skills[0].clearedMinutes, 5 + 37 + 40, 'cleared minutes move to clearedMinutes (hours and level hold)');
const tombs = state.deletedEntityIds || [];
assert(tombs.includes('l7') && tombs.includes('l20'), 'cleared logs tombstoned');
assert(!tombs.includes('l6'), 'a kept log is not tombstoned');

// The chart and its header total read the same as before the clear.
const chartAfter = sumPerDay(state.skillLogs, window7, (l) => l.durationMinutes);
eq(chartAfter.join(','), chartBefore.join(','), 'Last 7 days bars unchanged');
eq(chartAfter.reduce((a, b) => a + b, 0), 30 + 31 + 33 + 36, 'Last 7 days total unchanged');

// An earlier cut than the window is used as given (only older logs go).
state = { ...state, skills: [{ ...skill, clearedMinutes: 0 }], skillLogs: [log(2, 10), log(10, 11), log(30, 12)], deletedEntityIds: [] } as unknown as AppState;
actions!.clearSkillLogsBefore(addDays(today, -15));
eq(state.skillLogs.map((l) => l.id).sort().join(','), 'l10,l2', 'an earlier cut clears only what is before it');
eq(state.skills[0].clearedMinutes, 12, 'only the cleared log adds to clearedMinutes');

console.log('skillClearKeepsWeek: all checks passed');
(globalThis as unknown as { process: { exit: (code: number) => never } }).process.exit(0);
