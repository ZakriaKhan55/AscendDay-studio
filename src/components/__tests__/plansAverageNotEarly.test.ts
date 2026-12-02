// The Plans hero's average % (ImprovementPlans.tsx → planMeta.averageFinishPercent) reads 100 only
// once every milestone and target plan is complete, the app's percentOf rule (audit 2026-12-02, A).
// Mutation proof: with the old `Math.round(avg share * 100)`, a plan at 199/200 next to a finished
// one rounds to 100 and the "one plan not done" checks fail.
import '../../lib/__tests__/harness/dom';
import type { ImprovementPlan } from '@/types';
const { averageFinishPercent } = await import('../plans/planMeta');

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const eq = (got: unknown, want: unknown, msg: string) => assert(got === want, `${msg}: got ${String(got)}, expected ${String(want)}`);

const target = (currentProgress: number, targetValue: number) =>
  ({ id: `t${currentProgress}`, title: 'T', planType: 'target_goal', currentProgress, targetValue, steps: [], createdAt: '' }) as unknown as ImprovementPlan;
const milestone = (done: number, total: number) =>
  ({
    id: `m${done}${total}`,
    title: 'M',
    planType: 'milestone',
    steps: Array.from({ length: total }, (_, i) => ({ id: `s${i}`, title: 's', orderIndex: i, completed: i < done })),
    createdAt: '',
  }) as unknown as ImprovementPlan;
const journey = { id: 'j', title: 'J', planType: 'habit_journey', steps: [], createdAt: '' } as unknown as ImprovementPlan;

eq(averageFinishPercent([]), null, 'no plans: no average');
eq(averageFinishPercent([journey]), null, 'only a journey (no finish line): no average');
eq(averageFinishPercent([target(199, 200)]), 99, 'one plan at 199/200 reads 99');
eq(averageFinishPercent([target(199, 200), target(200, 200)]), 99, 'one plan at 199/200 + one done reads 99, not 100');
eq(averageFinishPercent([milestone(199, 200), milestone(3, 3)]), 99, 'milestones 199/200 + 3/3 read 99');
eq(averageFinishPercent([target(200, 200), milestone(3, 3)]), 100, 'every plan complete reads 100');
eq(averageFinishPercent([target(300, 200), milestone(2, 2), journey]), 100, 'over target counts as complete; journeys are left out');
eq(averageFinishPercent([target(100, 200), milestone(0, 4)]), 25, '50% and 0% average 25');
eq(averageFinishPercent([target(0, 200)]), 0, 'nothing yet reads 0');
eq(averageFinishPercent([milestone(1, 3), milestone(1, 3), milestone(1, 3)]), 33, 'three plans at 1/3 read 33');

console.log('plansAverageNotEarly: all checks passed');
