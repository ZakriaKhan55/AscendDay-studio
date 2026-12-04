// Fixtures for server-owned bad-habit points: the app's copy of ascend_recompute_bad_habit_awards
// (20261019210100_bad_habit_resist_points.sql, 20261104*_bad_habit_penalties_all.sql, 20261124120000_rank_penalties.sql). Change both together.
import type { BadHabit, BadHabitLog, PointsEntry } from '@/types';
import {
  badHabitOccurredId,
  badHabitPenalty,
  badHabitResistId,
  badHabitResistPoints,
  computeBadHabitAwards,
} from '../points/badHabitAwards';

function assert(condition: boolean, msg: string) {
  if (!condition) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

const DAY = '2026-10-19';
/** Achiever (1400): the full penalty, as these fixtures had before the rank bands (missPenalty.ts). */
const FULL = 1400;
/** Starter (200): half, rounded up. */
const HALF = 200;
const START = new Date(`${DAY}T00:00:00`).getTime();
const NOW = START + 20 * 3600_000;
const at = (h: number) => new Date(START + h * 3600_000).toISOString();

const bh = (id: string, name: string, createdDay: number, isPreset?: boolean): BadHabit => ({
  id,
  name,
  createdAt: new Date(START - (30 - createdDay) * 86400_000).toISOString(),
  ...(isPreset ? { isPreset } : {}),
});
const log = (id: string, badHabitId: string, hour: number, status: BadHabitLog['status'] = 'resisted'): BadHabitLog => ({
  id,
  badHabitId,
  date: DAY,
  status,
  pointsAwardedOrDeducted: 0,
  createdAt: at(hour),
});
const resists = (entries: PointsEntry[]) =>
  Object.fromEntries(entries.filter((e) => e.source === 'bad_habit_resisted').map((e) => [e.metadata?.badHabitId, e.amount]));

// 1. Points per bad habit: library points only when chosen from the library.
{
  assert(badHabitResistPoints({ name: 'Porn', isPreset: true }) === 3, 'Porn 3');
  assert(badHabitResistPoints({ name: 'Doomscrolling', isPreset: true }) === 2, 'Doomscrolling 2');
  assert(badHabitResistPoints({ name: 'Junk food', isPreset: true }) === 1, 'Junk food 1');
  assert(badHabitResistPoints({ name: 'Porn' }) === 1, 'custom named Porn 1');
  assert(badHabitResistPoints({ name: 'Nail biting' }) === 1, 'custom 1');
}

// 2. Every active bad habit earns in log order until the 6 cap; the last gets what is left.
{
  const habits = [bh('p', 'Porn', 1, true), bh('d', 'Doomscrolling', 2, true), bh('x', 'Porn', 3), bh('s', 'Sugary drinks', 4, true), bh('k', 'Smoking / vaping', 5, true)];
  const r = resists(
    computeBadHabitAwards(habits, [log('l1', 'x', 1), log('l2', 'd', 2), log('l3', 'p', 3), log('l4', 's', 4)], [], DAY, START, NOW, FULL).entries
  );
  assert(r.x === 1 && r.d === 2 && r.p === 3 && !('s' in r), 'log order, cap 6');
  const r2 = resists(
    computeBadHabitAwards(habits, [log('l1', 'x', 1), log('l4', 's', 4), log('l5', 'k', 5)], [], DAY, START, NOW, FULL).entries
  );
  assert(r2.x === 1 && r2.s === 1 && r2.k === 3, 'room for all');
  const r3 = resists(
    computeBadHabitAwards(habits, [log('l3', 'p', 1), log('l2', 'd', 2), log('l5', 'k', 3)], [], DAY, START, NOW, FULL).entries
  );
  assert(r3.p === 3 && r3.d === 2 && r3.k === 1, 'partial last');
}

// 3. A resist that already earned goes first and keeps at least its amount (the switch day: +3 rows).
{
  const habits = [bh('a', 'doomscrolling', 1), bh('b', 'gaming', 2), bh('c', 'time waste', 3)];
  const earned = (id: string): PointsEntry => ({
    id: badHabitResistId(id, DAY), amount: 3, reason: '', source: 'bad_habit_resisted', timestamp: at(5), metadata: { badHabitId: id, date: DAY },
  });
  const r = resists(
    computeBadHabitAwards(habits, [log('lc', 'c', 1), log('la', 'a', 2), log('lb', 'b', 3)], [earned('a'), earned('b')], DAY, START, NOW, FULL).entries
  );
  assert(r.a === 3 && r.b === 3 && !('c' in r), 'earned rows kept first');
}

const slipsOf = (entries: PointsEntry[]) =>
  Object.fromEntries(entries.filter((e) => e.source === 'bad_habit_occurred').map((e) => [e.metadata?.badHabitId, e.amount]));
const dayLog = (id: string, badHabitId: string, date: string, status: BadHabitLog['status']): BadHabitLog => ({
  ...log(id, badHabitId, 1, status),
  date,
});
const before = (days: number) => {
  const d = new Date(START - days * 86400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// 4. Every active bad habit can lose points (no 2-oldest slots): a first slip = its resist points at 1x.
{
  // Added today, so no bad days before: 1x.
  const habits = [bh('e1', 'Porn', 30, true), bh('e2', 'Junk food', 30, true), bh('e3', 'Staying up late', 30, true)];
  const logs = [log('o1', 'e1', 1, 'occurred'), log('o3', 'e3', 2, 'occurred')];
  const { entries, logPoints } = computeBadHabitAwards(habits, logs, [], DAY, START, NOW, FULL);
  const s = slipsOf(entries);
  assert(s.e1 === -3 && s.e3 === -1 && !('e2' in s), 'third habit is charged too: Porn -3, Staying up late -1');
  assert(logPoints.get('o1') === -3 && logPoints.get('o3') === -1, 'logs carry their penalty');
}

// 5. A first slip costs exactly the resist points (no extra); custom bad habit (resist 1) is penalised: -1.
{
  assert(badHabitPenalty({ name: 'Porn', isPreset: true }, 1, FULL) === 3, 'Porn first slip 3');
  assert(badHabitPenalty({ name: 'Doomscrolling', isPreset: true }, 1, FULL) === 2, 'Doomscrolling first slip 2');
  assert(badHabitPenalty({ name: 'Junk food', isPreset: true }, 1, FULL) === 1, 'Junk food first slip 1');
  assert(badHabitPenalty({ name: 'Nail biting' }, 1, FULL) === 1, 'custom first slip 1');
  const { entries } = computeBadHabitAwards([bh('c', 'Nail biting', 30)], [log('oc', 'c', 1, 'occurred')], [], DAY, START, NOW, FULL);
  assert(slipsOf(entries).c === -1, 'custom slip -1');
}

// 6. Miss multiplier: 1x, 1.5x (round half up); Performer+ 2x, 2.5x. Positive product rounded, then negated
//    (Achiever and up: the full penalty).
{
  const porn = { name: 'Porn', isPreset: true };
  const junk = { name: 'Junk food', isPreset: true };
  assert(badHabitPenalty(porn, 1, FULL) === 3 && badHabitPenalty(porn, 2, FULL) === 5 && badHabitPenalty(porn, 3, FULL) === 5, 'Porn 3, 5 (4.5), 5');
  assert(badHabitPenalty(junk, 2, FULL) === 2, 'Junk food 1 x 1.5 = 1.5 -> 2');
  assert(badHabitPenalty({ name: 'Doomscrolling', isPreset: true }, 2, FULL) === 3, 'Doomscrolling 2 x 1.5 = 3');
  assert(badHabitPenalty(porn, 2, 2000) === 6 && badHabitPenalty(porn, 3, 2000) === 8, 'Performer Porn 6, 8 (7.5)');
  assert(badHabitPenalty(junk, 3, 2000) === 3, 'Performer Junk food 1 x 2.5 = 2.5 -> 3');
  // Added 29 days ago, never resisted: today is far past the 3rd bad day in a row.
  const habits = [bh('d', 'Doomscrolling', 1, true)];
  const logs = [dayLog('y2', 'd', before(2), 'occurred'), log('o', 'd', 3, 'occurred')];
  assert(slipsOf(computeBadHabitAwards(habits, logs, [], DAY, START, NOW, FULL).entries).d === -3, 'bad days in a row, 1.5x: -3');
  assert(slipsOf(computeBadHabitAwards(habits, logs, [], DAY, START, NOW, 2500).entries).d === -5, 'bad days in a row, Performer 2.5x: -5');
}

// 7. Five slips in one day: only the 4 largest penalties count, whatever the log order; the rest 0.
{
  const habits = [
    bh('j', 'Junk food', 30, true),
    bh('s', 'Sugary drinks', 30, true),
    bh('p', 'Porn', 30, true),
    bh('k', 'Smoking / vaping', 30, true),
    bh('g', 'Gaming too long', 30, true),
  ];
  // Cheap slips logged first (j, s at 1), then the expensive ones.
  const logs = [log('oj', 'j', 1, 'occurred'), log('os', 's', 2, 'occurred'), log('op', 'p', 3, 'occurred'), log('ok', 'k', 4, 'occurred'), log('og', 'g', 5, 'occurred')];
  const { entries, logPoints } = computeBadHabitAwards(habits, logs, [], DAY, START, NOW, FULL);
  const s = slipsOf(entries);
  assert(s.p === -3 && s.k === -3 && s.g === -2 && s.j === -1 && !('s' in s), 'top 4 by amount; tie -1/-1 goes to the earlier log');
  assert(logPoints.get('os') === 0, 'the 5th slip shows 0');
  // Undo the Porn slip: the Sugary drinks slip comes back.
  const undone = computeBadHabitAwards(habits, logs.filter((l) => l.id !== 'op'), entries, DAY, START, NOW, FULL);
  const u = slipsOf(undone.entries);
  assert(u.s === -1 && u.j === -1 && u.k === -3 && u.g === -2 && !('p' in u), 'a freed slot goes to the next largest');
}

// 8. A penalty already written today keeps its amount and its rank uses it; other days' rows are never returned.
{
  const habits = [bh('a', 'Junk food', 1, true), bh('b', 'Porn', 2, true)];
  const kept: PointsEntry = {
    id: badHabitOccurredId('a', DAY), amount: -5, reason: '', source: 'bad_habit_occurred', timestamp: at(1), metadata: { badHabitId: 'a', date: DAY, status: 'occurred' },
  };
  const yesterday: PointsEntry = {
    id: badHabitOccurredId('b', before(1)), amount: -5, reason: '', source: 'bad_habit_occurred', timestamp: at(-5), metadata: { badHabitId: 'b', date: before(1), status: 'occurred' },
  };
  const logs = [log('oa', 'a', 1, 'occurred'), log('ob', 'b', 2, 'occurred'), dayLog('yb', 'b', before(1), 'occurred')];
  const { entries } = computeBadHabitAwards(habits, logs, [kept, yesterday], DAY, START, NOW, FULL);
  const s = slipsOf(entries);
  assert(s.a === -5, 'old -5 row kept');
  assert(s.b === -5, 'new slip: Porn 3 x 1.5 = 4.5 -> -5');
  assert(entries.every((e) => e.metadata?.date === DAY), 'only today is recomputed; yesterday stays frozen');
}

// 9. Rank bands (ascend_miss_penalty): Beginner a flat 1 (2026-11-24), never more in a row; Starter to Trainer
//    half rounded up, the effective multiplier in the reason.
{
  const porn = { name: 'Porn', isPreset: true };
  const junk = { name: 'Junk food', isPreset: true };
  assert(badHabitPenalty(porn, 1, 0) === 1 && badHabitPenalty(porn, 3, 199) === 1 && badHabitPenalty(junk, 5, 0) === 1, 'Beginner: a flat 1');
  assert(badHabitPenalty({ name: 'Doomscrolling', isPreset: true }, 2, 199) === 1 && badHabitPenalty({ name: 'Nail biting' }, 3, 0) === 1, 'Beginner: 2-point and custom, in a row: 1');
  assert(badHabitPenalty(porn, 1, HALF) === 2 && badHabitPenalty(porn, 2, HALF) === 3 && badHabitPenalty(porn, 3, 1399) === 3, 'Starter-Trainer Porn 2 (1.5), 3 (2.25), 3');
  assert(badHabitPenalty(junk, 1, HALF) === 1 && badHabitPenalty(junk, 2, HALF) === 1, 'Starter Junk food 1 (0.5), 1 (0.75): never 0');
  const habits = [bh('p', 'Porn', 30, true), bh('j', 'Junk food', 30, true)];
  const logs = [log('op', 'p', 1, 'occurred'), log('oj', 'j', 2, 'occurred')];
  const beginner = computeBadHabitAwards(habits, logs, [], DAY, START, NOW, 0);
  const b = slipsOf(beginner.entries);
  assert(b.p === -1 && b.j === -1, 'Beginner slips: Porn -1, Junk food -1');
  assert(beginner.logPoints.get('op') === -1 && beginner.logPoints.get('oj') === -1, 'Beginner slips: logs carry -1');
  // The stored multiplier: 1 / resist points, 2 decimals, so never an "x" label above 1.
  const bReason = (id: string) => beginner.entries.find((e) => e.metadata?.badHabitId === id)?.reason ?? '';
  assert(bReason('p').startsWith('Bad habit occurred (0.33x penalty)') && bReason('j').startsWith('Bad habit occurred (1x penalty)'), `Beginner reasons: ${bReason('p')} | ${bReason('j')}`);
  // A 3rd bad day in a row is still -1 at Beginner (199).
  const days = [dayLog('y2p', 'p', before(2), 'occurred'), dayLog('y1p', 'p', before(1), 'occurred'), log('op3', 'p', 3, 'occurred')];
  assert(slipsOf(computeBadHabitAwards([bh('p', 'Porn', 30, true)], days, [], DAY, START, NOW, 199).entries).p === -1, 'Beginner 3rd bad day in a row: -1');
  const starter = computeBadHabitAwards(habits, logs, [], DAY, START, NOW, HALF);
  const s = slipsOf(starter.entries);
  assert(s.p === -2 && s.j === -1, 'Starter first slips: Porn -2, Junk food -1');
  const reason = starter.entries.find((e) => e.metadata?.badHabitId === 'p')?.reason ?? '';
  assert(reason.startsWith('Bad habit occurred (0.5x penalty)'), `effective multiplier in the reason, as the server: ${reason}`);
}

// 10. Resist -> undo -> resist again near the cap (2026-12-01, mode-a-habit-toggle-ledger): the server
// recomputes once per write, so the order of the undo and the re-log decides who keeps the points.
{
  const habits = [bh('d', 'Doomscrolling', 1, true), bh('ph', 'phone first hour', 2), bh('lt', 'late screen', 3), bh('jf', 'junk', 4), bh('p', 'Porn', 5, true)];
  const earned = (id: string, amount: number): PointsEntry => ({
    id: badHabitResistId(id, DAY), amount, reason: '', source: 'bad_habit_resisted', timestamp: at(1), metadata: { badHabitId: id, date: DAY },
  });
  const others = [earned('ph', 2), earned('lt', 1), earned('jf', 1)];
  const reLogged = [log('lph', 'ph', 1), log('llt', 'lt', 2), log('ljf', 'jf', 3), log('lp', 'p', 4), log('lB', 'd', 6)];
  // Undo first (what the device computes, and the server since the outbox sends deletes first):
  // Doomscrolling's row went with the undo, so Porn takes the 2 left under the cap and the re-log 0.
  const undoFirst = computeBadHabitAwards(habits, reLogged, others, DAY, START, NOW, FULL);
  const u = resists(undoFirst.entries);
  assert(u.p === 2 && !('d' in u) && u.ph === 2 && u.lt === 1 && u.jf === 1, `undo first: Porn 2, re-log 0 (got ${JSON.stringify(u)})`);
  assert(undoFirst.logPoints.get('lp') === 2 && undoFirst.logPoints.get('lB') === 0, 'undo first: the log stamps match the rows');
  // Re-log first (the old upsert-before-delete order): Doomscrolling still had its earned row, so it
  // kept 2 and Porn got 0, a different allocation from the device's.
  const reLogFirst = resists(computeBadHabitAwards(habits, reLogged, [...others, earned('d', 2)], DAY, START, NOW, FULL).entries);
  assert(reLogFirst.d === 2 && !('p' in reLogFirst), `re-log first: Doomscrolling keeps 2 (got ${JSON.stringify(reLogFirst)})`);
}

console.log('badHabitAwards fixtures: all passed');
