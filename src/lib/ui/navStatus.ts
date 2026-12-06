import type { AppState, Habit } from '@/types';
import type { View } from '@/lib/app/views';
import { todayKey } from '@/lib/time/dates';
import { dayProgress } from '@/lib/timeTracker/timeTracker';
import { getActiveBadHabitsOrdered } from '@/lib/points/badHabitEligibility';
import { habitsDueToday } from '@/lib/time/weeklyActivity';
import { trustedNow } from '../time/clock';
import { recoveryCheckinBlock } from '@/lib/points/recoveryAwards';

/** done = today's part is finished; pending = still open; risk = still open late in the day. */
export type NavStatusTone = 'done' | 'pending' | 'risk';

export interface NavStatus {
  tone: NavStatusTone;
  /** Short mono note beside the page name ("2 left", "3/5"). */
  meta?: string;
  /** Spoken to screen readers after the page name. */
  label: string;
}

export type NavStatuses = Partial<Record<View, NavStatus>>;

/** From this hour, a daily item still open turns to risk (its day is about to close). */
const RISK_HOUR = 20;

/**
 * Today's status for each page that has a clear daily task. Pages without one get no entry
 * (no status is better than a made-up one). Pure and computed on every render, never cached.
 *
 * Keep in sync with ascend_send_daily_reminder (supabase/migrations/20261205160000_daily_reminder_weekly_habits_due_rule.sql):
 * the 20:00 reminder lists exactly the pages this marks pending or risk, on the profile zone's day.
 * Change both together (src/lib/ui/__tests__/navReminderParity.test.ts checks the shared fixtures).
 */
export function getNavStatuses(
  state: AppState,
  isHabitDone: (habit: Habit, date: Date) => boolean,
  now: Date = trustedNow()
): NavStatuses {
  const today = todayKey(now);
  // Done flags read on the same instant as `today`, so a caller's `now` decides both.
  const habitDone = (habit: Habit) => isHabitDone(habit, now);
  const late = now.getHours() >= RISK_HOUR;
  const statuses: NavStatuses = {};

  // Habits: the habits due today, the same set the Dashboard and Habits rings count (habitsDueToday):
  // every daily habit, and a weekly habit once it is done this week or on Sunday, the last day of its
  // week. An open weekly habit earlier in the week holds up nothing today, so it is not counted here
  // (and the evening reminder does not list it). No habit due today (only weekly ones, none done, not
  // Sunday) -> no status, like the rings' 0/0.
  const dueHabits = habitsDueToday(state.habits ?? [], habitDone, today);
  if (dueHabits.length > 0) {
    const open = dueHabits.filter((h) => !habitDone(h));
    if (open.length === 0) {
      // Done shows the tick (no meta), like Journal/Exercise/Reading.
      statuses.habits = { tone: 'done', label: 'all habits done' };
    } else {
      // Every open habit here is due today (a weekly one only on Sunday, the night its week ends).
      statuses.habits = {
        tone: late ? 'risk' : 'pending',
        meta: `${open.length} left`,
        label: `${open.length} ${open.length === 1 ? 'habit' : 'habits'} left today`,
      };
    }
  }

  // Bad habits: every active one reported (resisted or occurred) for today.
  const activeBad = getActiveBadHabitsOrdered(state.badHabits ?? []);
  if (activeBad.length > 0) {
    const reported = new Set(
      (state.badHabitLogs ?? []).filter((l) => l.date === today && l.status !== 'no_report').map((l) => l.badHabitId)
    );
    const unreported = activeBad.filter((h) => !reported.has(h.id)).length;
    statuses['bad-habits'] =
      unreported === 0
        ? { tone: 'done', label: 'all reported today' }
        : { tone: late ? 'risk' : 'pending', meta: `${unreported} to report`, label: `${unreported} to report today` };
  }

  // Journal: today's entry saved; open once any entry is in state, like Exercise (Zakria 2026-12-05:
  // a user who never wrote one gets no status, and no nightly reminder for it).
  const journalEntries = state.journalEntries ?? [];
  if (journalEntries.some((e) => e.date === today)) {
    statuses.journal = { tone: 'done', label: "today's entry written" };
  } else if (journalEntries.length > 0) {
    statuses.journal = { tone: late ? 'risk' : 'pending', label: "today's entry not written yet" };
  }

  // Time tracker: today's blocks resolved (completed or skipped).
  const blocks = state.timeTracker?.dailyLogs?.[today] ?? [];
  if (blocks.length > 0) {
    const day = dayProgress(blocks);
    const label = `${day.done} done${day.skipped > 0 ? `, ${day.skipped} skipped` : ''} of ${day.total} blocks today`;
    // All blocks resolved -> the tick (no meta); while any is open -> the "3/5" count.
    statuses['time-tracker'] =
      day.open === 0 ? { tone: 'done', label } : { tone: 'pending', meta: `${day.done}/${day.total}`, label };
  }

  // Exercise: a workout logged today; open once any workout is in state. Never risk: rest days
  // are normal. Only state.workouts tells (no lasting "has exercised" flag), so a user who
  // deleted or cleared every workout gets no status again.
  const workouts = state.workouts ?? [];
  if (workouts.some((w) => w.date === today)) {
    statuses.exercise = { tone: 'done', label: 'workout logged today' };
  } else if (workouts.length > 0) {
    statuses.exercise = { tone: 'pending', label: 'no workout today' };
  }

  // Reading: pages logged today; open only while a book is being read.
  if ((state.readingLogs ?? []).some((l) => l.date === today && l.pagesRead > 0)) {
    statuses.reading = { tone: 'done', label: 'read today' };
  } else if ((state.libraryBooks ?? []).some((b) => b.status === 'reading')) {
    statuses.reading = { tone: 'pending', label: 'not read today' };
  }

  // Skills: a practice session logged today; open once a skill exists.
  if ((state.skillLogs ?? []).some((l) => l.date === today)) {
    statuses.skills = { tone: 'done', label: 'practised today' };
  } else if ((state.skills ?? []).length > 0) {
    statuses.skills = { tone: 'pending', label: 'not practised today' };
  }

  // Focus / PFC: a focus session saved today (any length, points or not); open once any session is
  // in state. Never risk, like Exercise. Decision and emotion logs do not count (Zakria 2026-11-29).
  const focusLogs = state.focusLogs ?? [];
  if (focusLogs.some((l) => l.date === today)) {
    statuses.prefrontal = { tone: 'done', label: 'focus session today' };
  } else if (focusLogs.length > 0) {
    statuses.prefrontal = { tone: 'pending', label: 'no focus session today' };
  }

  // Recovery: today's check-in saved (its id is the local day key); open only while a tracker exists
  // and today can take a check-in. On the first day and on the day the streak restarted (a slip or a
  // reset) there is no Clean today button, so no status (Zakria 2026-11-16).
  if (state.addictionTracker) {
    if ((state.recoveryCheckins ?? []).some((c) => c.id === today)) {
      statuses.recovery = { tone: 'done', label: 'checked in today' };
    } else if (!recoveryCheckinBlock(state.addictionTracker, today)) {
      statuses.recovery = { tone: late ? 'risk' : 'pending', label: 'not checked in today' };
    }
  }

  return statuses;
}
