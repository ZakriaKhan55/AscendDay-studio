import { Fig, Gain, pts, type HowItWorksGuide } from '@/components/ui/HowItWorks';
import { WEEKLY_GOALS_POINTS, WEEKLY_REFLECTION_POINTS } from '@/lib/points/pointsConfig';

/**
 * Weekly Goals. Rules from lib/pointsConfig.ts WEEKLY_GOALS_POINTS / WEEKLY_REFLECTION_POINTS
 * (first goals reached by completion time), lib/weeklyAwards.ts reflectionWindow (Friday 06:00 to
 * the end of Monday, local), lib/linkedGoalMetrics.ts (habit, exercise, book, skill, one skill
 * count and a task (taskWeekState: done inside the week), the metrics and "any" items GoalFormDialog offers), GoalFormDialog ("Progress from"; a manual goal's
 * Target + Unit, default "times"; a weekly habit's target fixed at 1), GoalRow ("Ticks itself from linked activity";
 * manual goals tick or Update), CarryOverCard (recent weeks: carry over or dismiss; never task goals),
 * lib/items/weeklyGoalCarryOver.ts (an unfinished task goal moves into the new week by itself). Weeks run Monday to Sunday (lib/dates.ts).
 */
const G = WEEKLY_GOALS_POINTS;

export const weeklyGoalsGuide: HowItWorksGuide = {
  title: 'How weekly goals work',
  intro: 'Pick a few goals for this week, Monday to Sunday.',
  steps: [
    { title: 'Add a goal', text: 'A title, an optional note and a priority.' },
    {
      title: 'Progress from',
      text: 'Choose “I update it myself”, or link the goal to what you already log. A linked goal fills itself from this week’s logs and ticks itself at its target.',
    },
    {
      title: 'Linked goals',
      text: 'A habit: days ticked. Exercise: workouts, minutes, reps, sets or km, for one workout or any. A book: pages or chapters, for one book or any. A skill: minutes or sessions, for one skill or any, or one of its counts, like 15 LeetCode problems. A task: its subtasks done, and it ticks when you finish the task.',
    },
    {
      title: 'Your own goals',
      text: 'With “I update it myself”, set a target and a unit, like 2 job applications, then update the number or tick it when done.',
    },
    { title: 'Reflect', text: 'Write the week’s reflection from Friday 6:00 AM until the end of Monday.' },
  ],
  notes: [
    'A linked goal counts the whole week’s logs, including ones from before you added it.',
    'A weekly habit counts once a week, so its target is 1.',
    'Any goal, new or old, can follow a task: pick “A task” in Progress from. A task can have one goal at a time, this week or next. A task goal ticks only if you finish the task inside the goal’s week. Reopen the task and the goal unticks. Delete the task and the goal stays, updated by hand.',
    'Task not finished by the end of the week? Its goal moves into the new week by itself. The old week keeps its unticked goal.',
    'Other unfinished goals from recent weeks show up at the top. Carry one into this week or dismiss it.',
    'Tap Reorder to put a week’s goals in your own order. Past weeks keep theirs.',
  ],
  points: [
    <>
      Each goal you reach = <Gain>{pts(G.pointsPerGoal, true)}</Gain>. Only the first <Fig>{G.maxGoalsCounted}</Fig> you reach count, so up to{' '}
      <Fig>{pts(G.maxWeeklyPoints)}</Fig> a week.
    </>,
    <>
      The first reflection written in its window = <Gain>{pts(WEEKLY_REFLECTION_POINTS.awarded, true)}</Gain>.
    </>,
    'Linked and manual goals earn the same. A goal on a skill count earns like any other goal.',
    'Goals earn only during their own week, the reflection only inside its window.',
    'A goal or reflection that earned on an earlier day keeps its points if you untick or delete it later.',
  ],
};
