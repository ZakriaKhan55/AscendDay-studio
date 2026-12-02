// BarChart bar heights (2026-12-02): an empty day keeps a 3px sliver, any day above 0 gets at least
// 8px so a small day never looks empty, in every chart that uses BarChart.
// Mutation proof: with the old `max(${percent}%, 3px)` for every bar, the tiny-value checks fail.
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { BarChart } from '../ui/charts/BarChart';
import { barHeight, EMPTY_BAR_PX, MIN_BAR_PX } from '../ui/charts/chartShared';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const eq = (got: string, want: string, msg: string) => assert(got === want, `${msg}: got ${got}, expected ${want}`);

assert(EMPTY_BAR_PX === 3 && MIN_BAR_PX === 8 && MIN_BAR_PX > EMPTY_BAR_PX, 'non-zero minimum is taller than empty');
eq(barHeight(0, 20), 'max(0%, 3px)', 'zero keeps the sliver');
eq(barHeight(2, 60), `max(${(2 / 60) * 100}%, 8px)`, 'tiny value gets the 8px minimum');
eq(barHeight(0.1, 100), 'max(0.1%, 8px)', 'fraction above 0 gets the minimum');
eq(barHeight(20, 20), 'max(100%, 8px)', 'full bar');
eq(barHeight(40, 20), 'max(100%, 8px)', 'over max is clamped to 100%');
eq(barHeight(-5, 20), 'max(0%, 3px)', 'negative counts as empty');
eq(barHeight(5, 0), 'max(100%, 8px)', 'max 0 does not divide by zero');

const html = renderToString(
  createElement(BarChart, {
    data: [
      { label: 'Mon', value: 0 },
      { label: 'Tue', value: 1 },
      { label: 'Wed', value: 60 },
    ],
    label: 'Test chart',
  })
);
assert(html.includes('height:max(0%, 3px)'), 'rendered empty bar at 3px');
assert(html.includes(`height:max(${(1 / 60) * 100}%, 8px)`), 'rendered tiny bar at 8px minimum');
assert(html.includes('height:max(100%, 8px)'), 'rendered full bar');
console.log('barChart: all checks passed');
