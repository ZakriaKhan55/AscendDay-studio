import { useState } from 'react';
import { StaticTabPanel, Tabs } from '@/components/ui/primitives';
import { BarChart } from '@/components/ui/charts';
import { CountUp } from '@/components/ui/Motion';
import { formatWeekdayDate as fullDay, formatWeekdayShort as weekday } from '@/lib/time/dates';
import { habitDayPercent, type DayHabits, type DayPoints } from '@/lib/time/weeklyActivity';
import { ptsText } from '@/lib/leagues/leagues';

type Metric = 'points' | 'habits';

const METRIC_TABS = [
  { id: 'points', label: 'Points' },
  { id: 'habits', label: 'Habits' },
];

interface WeekActivityCardProps {
  /** Last 7 days, oldest first, today last. */
  points: DayPoints[];
  habits: DayHabits[];
}

/**
 * The last seven days at a glance: points (everything that earns, across modules) or daily
 * habits (consistency). Today is the highlighted bar.
 */
export function WeekActivityCard({ points, habits }: WeekActivityCardProps) {
  const [metric, setMetric] = useState<Metric>('points');
  const todayIndex = points.length - 1;

  const earned = points.reduce((sum, d) => sum + d.earned, 0);
  const lost = points.reduce((sum, d) => sum + d.lost, 0);
  const takenBack = points.reduce((sum, d) => sum + d.takenBack, 0);
  const habitsDone = habits.reduce((sum, d) => sum + d.done, 0);
  const habitsTotal = habits.reduce((sum, d) => sum + d.total, 0);
  const habitRate = habitsTotal > 0 ? Math.round((habitsDone / habitsTotal) * 100) : 0;

  return (
    <section aria-labelledby="dash-week" className="lg:flex lg:h-full lg:flex-col">
      {/* Same header as the Today and Leagues blocks, so the three cards start on one line */}
      <div className="mb-3 flex min-h-10 items-center justify-between gap-3">
        <h2 id="dash-week" className="section-title">Last 7 days</h2>
        <Tabs
          idBase="week-activity"
          items={METRIC_TABS}
          value={metric}
          onChange={(id) => setMetric(id as Metric)}
          size="sm"
          ariaLabel="Last 7 days chart"
        />
      </div>

      <div className="card p-4 lg:flex lg:flex-1 lg:flex-col">
        <StaticTabPanel idBase="week-activity" value={metric} className="space-y-4 lg:flex lg:flex-1 lg:flex-col lg:justify-between">
          {metric === 'points' ? (
            <>
              <div className="flex items-baseline gap-1.5">
                <CountUp value={earned} className="text-4xl font-medium leading-none text-content-primary tabular-nums" />
                <span className="text-sm text-content-muted">{earned === 1 ? 'pt' : 'pts'} earned</span>
                {(lost > 0 || takenBack > 0) && (
                  <span className="figure ml-auto text-right text-xs text-warning-text">
                    {[lost > 0 && `${ptsText(-lost)} in penalties`, takenBack > 0 && `${ptsText(-takenBack)} taken back`].filter(Boolean).join(' · ')}
                  </span>
                )}
              </div>
              <BarChart
                data={points.map((d) => ({ label: weekday(d.day), value: d.earned }))}
                label={`Points earned per day, last 7 days: ${earned} total`}
                highlightIndex={todayIndex}
                formatTooltip={(datum, i) => {
                  const penalty = points[i].lost > 0 ? ` · ${ptsText(-points[i].lost)} in penalties` : '';
                  const back = points[i].takenBack > 0 ? ` · ${ptsText(-points[i].takenBack)} taken back` : '';
                  return `${fullDay(points[i].day)}: ${ptsText(datum.value, true)}${penalty}${back}`;
                }}
              />
            </>
          ) : habitsTotal === 0 ? (
            <p className="py-8 text-center text-sm text-content-muted lg:my-auto">Add a daily habit to see your week here.</p>
          ) : (
            <>
              <div className="flex items-baseline gap-1.5">
                <CountUp value={habitRate} className="text-4xl font-medium leading-none text-content-primary tabular-nums" />
                <span className="text-sm text-content-muted">% of daily habits done</span>
              </div>
              <BarChart
                data={habits.map((d) => ({ label: weekday(d.day), value: habitDayPercent(d) }))}
                label={`Daily habits done per day, last 7 days: ${habitRate}% overall`}
                tone="success"
                highlightIndex={todayIndex}
                max={100}
                formatTooltip={(_, i) => {
                  const d = habits[i];
                  return d.total > 0 ? `${fullDay(d.day)}: ${d.done}/${d.total} habits` : `${fullDay(d.day)}: no daily habits`;
                }}
              />
            </>
          )}
        </StaticTabPanel>
      </div>
    </section>
  );
}
