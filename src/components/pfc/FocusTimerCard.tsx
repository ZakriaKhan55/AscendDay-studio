import { useEffect, useReducer, useState } from 'react';
import { Bell, BellOff, Check, Coffee, Play, SkipForward, Square, X } from 'lucide-react';
import type { AppStore } from '@/lib/store/store';
import { Dialog, focusField, Input, NumberField, ProgressBar, Select } from '@/components/ui/primitives';
import { cx } from '@/components/ui/primitives/shared';
import { prefersReducedMotion } from '@/lib/ui/motion';
import { FOCUS_TASK_MAX } from '@/lib/focus/pfcLogEdits';
import { trustedNowMs } from '@/lib/time/clock';
import { FOCUS_DAILY_CAP, FOCUS_MIN_MINUTES, FOCUS_RULE_SHORT, focusDayGain, focusDayPoints, nextFocusReward, type FocusDayTally } from '@/lib/points/focusPoints';
import { focusDayTally } from '@/lib/points/focusAwards';
import { todayKey } from '@/lib/time/dates';
import { useOpenFor } from '@/lib/ui/useOpenFor';
import {
  CUSTOM_BREAK_MAX,
  CUSTOM_FOCUS_MAX,
  FOCUS_BREAK_AFTER_MINUTES,
  FOCUS_BREAK_GRACE_MINUTES,
  FOCUS_BREAK_MINUTES_TEXT,
  FOCUS_BREAK_MIN_LEFT_SECONDS,
  FOCUS_BREAKS_PER_SESSION,
  FOCUS_MIN_MINUTES_TO_SAVE,
  FOCUS_PRESETS,
  FOCUS_RESUME_WINDOW_MINUTES,
  activeMinutesAt,
  breakBlock,
  breakSecondsLeft,
  customLengthProblem,
  focusAlertsEnabled,
  focusFinishedPoints,
  formatClock,
  onBreak,
  remainingSeconds,
  resumeDeadlineMs,
  type FocusNotice,
  type FocusSession,
} from './focusSession';
import { useFocusCountdown, useFocusSession } from './FocusSessionProvider';
import { FocusBreakDialog } from './FocusBreakDialog';
import { notificationPermission, requestNotificationPermission } from './focusNotifications';
import { previewCapReachedText } from '@/lib/points/practicePreviews';
import { ptsText } from '@/lib/leagues/leagues';

/** Projects' "Start focus" hands its task title over once (the page clears it after its first render). */
function pendingTask(): string | null {
  try {
    if (sessionStorage.getItem('ascend_pending_pfc_timer_mode') === 'sync') return null;
    return sessionStorage.getItem('ascend_pending_focus_task');
  } catch {
    return null;
  }
}

const CAP_REACHED = `Today’s ${ptsText(FOCUS_DAILY_CAP)} are reached`;

/** Re-renders the caller once a second while `on` (pause countdown, points so far). */
function useSecondTick(on: boolean): number {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!on) return;
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [on]);
  return trustedNowMs();
}

/** A time of day on this device's clock ("10:25"). */
const clockTime = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/**
 * Points so far and the next one on a focus session, counted on top of today's saved sessions
 * (their minutes add up with this one's); on a break, when it ends; once it is over, the time left
 * to Continue; while paused after a logout, the time left to resume.
 */
function FocusProgressLine({ session, today }: { session: FocusSession; today: FocusDayTally }) {
  const nowMs = useSecondTick(true);
  const active = Math.min(activeMinutesAt(session, nowMs), session.focusMinutes);
  const earned = focusDayGain(active, today);
  const capFull = focusDayPoints(today) >= FOCUS_DAILY_CAP;
  const next = nextFocusReward(active, session.focusMinutes, today);
  const deadline = resumeDeadlineMs(session);
  const breakRunning = onBreak(session) && breakSecondsLeft(session, nowMs) > 0;
  return (
    <p className="text-center text-xs text-content-muted" aria-live="off">
      {breakRunning && (
        <>
          Break ends at <span className="figure text-content-primary">{clockTime(session.pauseEndsAt!)}</span>
          {' · '}
        </>
      )}
      {session.isPaused && deadline !== null && !breakRunning && (
        <>
          {onBreak(session) ? 'Break over. Continue within' : 'Resume within'}{' '}
          <span className="font-mono tabular-nums text-content-primary">{formatClock(Math.max(0, (deadline - nowMs) / 1000))}</span>
          {' · '}
        </>
      )}
      {capFull ? (
        <>{CAP_REACHED}</>
      ) : (
        <>
          <span className="figure text-success-text">{ptsText(earned)}</span> so far
        </>
      )}
      {next && next.points > 0 && (
        <>
          {' · '}
          next <span className="figure">+{next.points}</span> at{' '}
          <span className="figure">{next.atMinutes}</span> min
        </>
      )}
    </p>
  );
}

/** What the timer did on its own while the user was away. */
function FocusNoticeLine({ notice, onClose }: { notice: FocusNotice; onClose: () => void }) {
  const text =
    notice.kind === 'elsewhere'
      ? notice.reason === 'completed'
        ? 'Your session was completed on another device.'
        : 'Your session was discarded on another device.'
      : notice.kind === 'replaced'
        ? 'A session from another device was already running, so this one was not saved.'
        : notice.afterBreak
          ? `Your session ended at the start of your break: Continue was not pressed within ${FOCUS_BREAK_GRACE_MINUTES} min after it. Saved ${notice.minutes} min.`
          : notice.saved
            ? `Your session ended after a ${FOCUS_RESUME_WINDOW_MINUTES}-minute pause. Saved ${notice.minutes} min.`
            : `Your session ended after a ${FOCUS_RESUME_WINDOW_MINUTES}-minute pause. Not enough time to save (under ${FOCUS_MIN_MINUTES_TO_SAVE} min).`;
  return (
    <div className="flex items-start justify-between gap-2 rounded-xl bg-overlay-subtle px-3 py-2 text-xs text-content-secondary" role="status">
      <span>{text}</span>
      <button type="button" onClick={onClose} className="btn-ghost min-h-10 min-w-10 -my-2 -mr-2 text-content-muted" aria-label="Dismiss">
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

/** The timer card on the Focus tab (Follow schedule has its own tab: SchedulePanel). */
export function FocusTimerCard({ store }: { store: AppStore }) {
  const { session } = useFocusSession();
  const status = !session ? 'Ready' : session.mode === 'break' ? 'Break' : onBreak(session) ? 'On break' : session.isPaused ? 'Paused' : 'Running';

  return (
    <section className="card p-4 sm:p-6 space-y-5 border border-cyan-500/30" aria-label="Focus timer">
      <div className="flex items-center justify-between gap-3">
        <h2 className="section-title">Timer</h2>
        <span
          className={cx(
            'badge text-2xs px-2.5 py-1 shrink-0',
            status === 'Ready' ? 'bg-overlay-subtle text-content-tertiary' : status === 'Break' || status === 'On break' ? 'badge-emerald' : 'badge-cyan'
          )}
        >
          {status}
        </span>
      </div>
      <ManualTimer store={store} />
    </section>
  );
}

/** Follow schedule while the plain timer runs: a reminder line, so its end is no surprise. */
export function RunningTimerStrip({ session, onShow }: { session: FocusSession; onShow: () => void }) {
  const left = useFocusCountdown(session);
  const label = session.mode === 'break' ? 'Break' : onBreak(session) ? 'Focus timer on a break' : session.isPaused ? 'Focus timer paused' : 'Focus timer running';
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl bg-overlay-subtle px-3 py-2 text-xs">
      <span className="text-content-tertiary">
        {label} <span className="figure text-content-primary">{formatClock(left)}</span>
      </span>
      <button type="button" onClick={onShow} className="btn-ghost min-h-10 text-xs">
        Show timer
      </button>
    </div>
  );
}

/** Big countdown; the only part of the card that re-renders every second. */
function TimerDisplay({ session, readySeconds }: { session: FocusSession | null; readySeconds: number }) {
  const left = useFocusCountdown(session);
  const shown = session ? left : readySeconds;
  // On a break the clock shows the break; once it is over, the focus left (frozen until Continue).
  const breakRunning = Boolean(session && onBreak(session) && breakSecondsLeft(session) > 0);
  const resting = Boolean(session && (session.mode === 'break' || breakRunning));
  const total = session
    ? session.mode === 'break'
      ? session.breakMinutes * 60
      : breakRunning
        ? (session.pauseEndsAt! - (session.pausedAt ?? session.pauseEndsAt!)) / 1000
        : session.focusMinutes * 60
    : readySeconds;
  const done = session && total > 0 ? Math.min(100, Math.max(0, ((total - left) / total) * 100)) : 0;
  return (
    <div className="space-y-3">
      <div
        className={cx('font-mono tabular-nums text-6xl sm:text-7xl text-center', resting ? 'text-success-text' : 'text-content-primary')}
        role="timer"
        aria-live="off"
      >
        {formatClock(shown)}
      </div>
      {session && (
        <div className="max-w-sm mx-auto">
          <ProgressBar value={done} label={resting ? 'Break time passed' : 'Session time passed'} tone={resting ? 'success' : 'brand'} size="sm" />
        </div>
      )}
    </div>
  );
}

const CUSTOM_FOCUS_FIELD = 'pfc-custom-focus-mins';
const CUSTOM_BREAK_FIELD = 'pfc-custom-break-mins';

function ManualTimer({ store }: { store: AppStore }) {
  const { session, notice, start, takeBreak, resume, complete, stop, clearNotice } = useFocusSession();
  const skills = store.state.skills;

  // The last chosen length; a session already running sets it on first render.
  const [preset, setPreset] = useState<{ focus: number; brk: number; custom: boolean }>(() =>
    session && session.mode === 'focus'
      ? { focus: session.focusMinutes, brk: session.breakMinutes, custom: session.isCustom }
      : { focus: 25, brk: 5, custom: false }
  );
  // A custom session shorter than the minimum (started before it existed) is not offered again.
  const [customFocus, setCustomFocus] = useState(() => (preset.custom ? Math.max(FOCUS_MIN_MINUTES, preset.focus) : 25));
  const [customBreak, setCustomBreak] = useState(() => (preset.custom ? preset.brk : 5));
  // A custom length problem, shown on Start under the field it is about (design rules: Form errors).
  const [customIssue, setCustomIssue] = useState<{ message: string; field: string } | null>(null);
  const [taskName, setTaskName] = useState(() => pendingTask() || 'Deep Focus');
  const [skillId, setSkillId] = useState('');
  // Both confirms belong to the session they were opened for: one that ends or another that starts closes them.
  const [confirmStop, showConfirmStop, hideConfirmStop] = useOpenFor(session?.id);
  const [confirmComplete, showConfirmComplete, hideConfirmComplete] = useOpenFor(session?.id);
  const [pickBreak, setPickBreak] = useState(false);
  // Discard turns into Complete at 25 active minutes; re-checked each second while it runs.
  const nowMs = useSecondTick(Boolean(session && session.mode === 'focus'));
  const activeNow = session && session.mode === 'focus' ? activeMinutesAt(session, nowMs) : 0;
  const canComplete = activeNow >= FOCUS_MIN_MINUTES_TO_SAVE;
  const today = focusDayTally(store.state.focusLogs, todayKey());
  const todayCapFull = focusDayPoints(today) >= FOCUS_DAILY_CAP;
  const completePoints = session && session.mode === 'focus' ? focusDayGain(Math.min(activeNow, session.focusMinutes), today) : 0;
  const [permission, setPermission] = useState(notificationPermission);

  const focusMinutes = preset.custom ? customFocus : preset.focus;
  const breakMinutes = preset.custom ? customBreak : preset.brk;
  // A finished session of the chosen length adds this today (the chips show it on its own).
  const readyGain = focusDayGain(focusMinutes, today);

  // Re-read alert permission when the page comes back (it may have been changed in the browser).
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') setPermission(notificationPermission());
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  const handleStart = () => {
    const problem = preset.custom ? customLengthProblem(focusMinutes, breakMinutes) : null;
    if (problem) {
      // The focus length is checked first; with a break that can't be wrong, a problem left is the break's.
      const field = customLengthProblem(focusMinutes, 1) ? CUSTOM_FOCUS_FIELD : CUSTOM_BREAK_FIELD;
      setCustomIssue({ message: problem, field });
      const el = document.getElementById(field);
      if (el) {
        focusField(el, { preventScroll: true });
        el.scrollIntoView({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      }
      return;
    }
    setCustomIssue(null);
    start({ taskName, skillId: skillId || undefined, focusMinutes, breakMinutes, isCustom: preset.custom });
    // Asked in the same tap, without holding up the start.
    if (permission === 'default') void requestNotificationPermission().then(setPermission);
  };

  const skillName = (id?: string) => skills.find((s) => s.id === id)?.name;
  const isBreak = session?.mode === 'break';
  // Breaks: only sessions planned for 35+ min; the button stays (disabled) when none can be taken now.
  const breakNow = session ? breakBlock(session, nowMs) : 'short';
  const hasBreaks = breakNow !== 'short';
  const breaksLeft = Math.max(0, FOCUS_BREAKS_PER_SESSION - (session?.breakCount ?? 0));
  const breakHint =
    breakNow === 'early'
      ? `Break after ${FOCUS_BREAK_AFTER_MINUTES} min of focus.`
      : breakNow === 'used'
        ? 'No breaks left in this session.'
        : breakNow === 'ending'
          ? `No break in the last ${FOCUS_BREAK_MIN_LEFT_SECONDS / 60} min.`
          : null;

  return (
    <div className="space-y-5">
      {!session && (
        <div className="grid grid-cols-4 min-[480px]:grid-cols-5 gap-1.5 min-[480px]:gap-2" role="group" aria-label="Session length">
          {FOCUS_PRESETS.map((p) => {
            const active = !preset.custom && preset.focus === p.focus;
            return (
              <button
                key={p.focus}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setPreset({ focus: p.focus, brk: p.break, custom: false });
                  setCustomIssue(null);
                }}
                className={cx(
                  'min-h-11 min-w-0 rounded-xl border px-1 py-1.5 text-xs transition-colors flex flex-col items-center justify-center',
                  active ? 'badge-cyan border-cyan-500/40 font-semibold' : 'border-overlay-subtle text-content-muted hover:bg-overlay-subtle'
                )}
              >
                <span className="figure text-sm whitespace-nowrap">{p.focus} min</span>
                <span className="text-2xs opacity-80">{ptsText(focusFinishedPoints(p.focus))}</span>
              </button>
            );
          })}
          <button
            type="button"
            aria-pressed={preset.custom}
            onClick={() => setPreset({ focus: customFocus, brk: customBreak, custom: true })}
            className={cx(
              'col-span-4 min-[480px]:col-span-1 min-h-11 min-w-0 rounded-xl border px-1 py-1.5 text-xs transition-colors flex flex-col items-center justify-center',
              preset.custom ? 'badge-cyan border-cyan-500/40 font-semibold' : 'border-overlay-subtle text-content-muted hover:bg-overlay-subtle'
            )}
          >
            <span className="text-sm">Custom</span>
            <span className="text-2xs opacity-80">{preset.custom ? ptsText(focusFinishedPoints(customFocus)) : `${FOCUS_MIN_MINUTES}+ min`}</span>
          </button>
        </div>
      )}

      {!session && readyGain < focusFinishedPoints(focusMinutes) && (
        <p className="text-center text-xs text-content-muted">
          {todayCapFull ? (
            <>{previewCapReachedText(FOCUS_DAILY_CAP)}</>
          ) : (
            <>
              Today’s max <span className="figure text-success-text">{ptsText(readyGain)}</span>
            </>
          )}
        </p>
      )}

      {!session && preset.custom && (
        <div className="space-y-2 max-w-md mx-auto">
          <div className="grid grid-cols-2 gap-3">
            <NumberField
              id={CUSTOM_FOCUS_FIELD}
              label="Focus (min)"
              min={FOCUS_MIN_MINUTES}
              max={CUSTOM_FOCUS_MAX}
              value={customFocus}
              error={customIssue?.field === CUSTOM_FOCUS_FIELD ? customIssue.message : undefined}
              onValueChange={(v) => {
                setCustomFocus(Math.floor(v));
                setCustomIssue((issue) => (issue?.field === CUSTOM_FOCUS_FIELD ? null : issue));
              }}
              className="tabular-nums"
            />
            <NumberField
              id={CUSTOM_BREAK_FIELD}
              label="Break (min)"
              min={1}
              max={CUSTOM_BREAK_MAX}
              value={customBreak}
              error={customIssue?.field === CUSTOM_BREAK_FIELD ? customIssue.message : undefined}
              onValueChange={(v) => {
                setCustomBreak(Math.max(1, Math.floor(v)));
                setCustomIssue((issue) => (issue?.field === CUSTOM_BREAK_FIELD ? null : issue));
              }}
              className="tabular-nums"
            />
          </div>
          <p className="text-2xs text-content-muted">
            Focus {FOCUS_MIN_MINUTES} to {CUSTOM_FOCUS_MAX} min, break 1 to {CUSTOM_BREAK_MAX} min. {FOCUS_RULE_SHORT}.
          </p>
        </div>
      )}

      {notice && <FocusNoticeLine notice={notice} onClose={clearNotice} />}

      <TimerDisplay session={session} readySeconds={Math.max(0, focusMinutes) * 60} />

      {session && !isBreak && <FocusProgressLine session={session} today={today} />}

      {session ? (
        <p className="text-center text-xs text-content-muted break-words [overflow-wrap:anywhere]">
          {isBreak ? (
            <>Break after {session.focusMinutes} min on {session.taskName}. Breaks earn no points.</>
          ) : (
            <>
              <span className="text-content-secondary font-medium">{session.taskName}</span>
              {skillName(session.skillId) ? ` · ${skillName(session.skillId)}` : ''} · {session.focusMinutes} min planned
            </>
          )}
        </p>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-md mx-auto">
          <Input
            id="pfc-task-name"
            label="Task"
            value={taskName}
            onChange={(e) => setTaskName(e.target.value)}
            placeholder="What are you working on?"
            maxLength={FOCUS_TASK_MAX}
            autoComplete="off"
          />
          <Select id="pfc-tag-skill" label="Skill" optional value={skillId} onChange={(e) => setSkillId(e.target.value)}>
            <option value="">No skill</option>
            {skills.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </div>
      )}

      <div className="flex flex-col min-[420px]:flex-row items-center justify-center gap-2.5">
        {!session ? (
          <button type="button" onClick={handleStart} className="btn-primary w-full min-[420px]:w-auto min-h-11 px-6">
            <Play size={18} aria-hidden="true" />
            <span>Start focus</span>
          </button>
        ) : isBreak ? (
          <button type="button" onClick={stop} className="btn-primary w-full min-[420px]:w-auto min-h-11 px-6">
            <SkipForward size={18} aria-hidden="true" />
            <span>Skip break</span>
          </button>
        ) : (
          <>
            {session.isPaused ? (
              <button type="button" onClick={resume} className="btn-primary w-full min-[420px]:w-auto min-h-11 px-6">
                <Play size={18} aria-hidden="true" />
                <span>{onBreak(session) ? 'Continue' : 'Resume'}</span>
              </button>
            ) : (
              hasBreaks && (
                <button
                  type="button"
                  onClick={() => setPickBreak(true)}
                  disabled={breakNow !== null}
                  aria-describedby={breakHint ? 'pfc-break-hint' : undefined}
                  className="btn-primary w-full min-[420px]:w-auto min-h-11 px-6"
                >
                  <Coffee size={18} aria-hidden="true" />
                  <span>Break</span>
                </button>
              )
            )}
            {canComplete ? (
              <button type="button" onClick={showConfirmComplete} className="btn-secondary w-full min-[420px]:w-auto min-h-11 px-5">
                <Check size={16} aria-hidden="true" />
                <span>Complete</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={showConfirmStop}
                className="btn-ghost w-full min-[420px]:w-auto min-h-11 text-xs text-content-muted hover:text-rose-theme"
              >
                <Square size={14} aria-hidden="true" />
                <span>Discard session</span>
              </button>
            )}
          </>
        )}
      </div>

      <div className="space-y-1 text-center text-2xs text-content-muted">
        {session && !isBreak && breakHint && !session.isPaused && <p id="pfc-break-hint">{breakHint}</p>}
        {session && onBreak(session) && (
          <p>
            Press Continue when you are back. Not continued within {FOCUS_BREAK_GRACE_MINUTES} min after the break ends: the session
            ends at the break start and keeps your focus time. Break time never counts.
          </p>
        )}
        {session && !isBreak && !onBreak(session) && (
          <p>
            Keeps running if you switch pages, close the app or lock your phone.
            {hasBreaks &&
              ` Breaks: ${FOCUS_BREAK_MINUTES_TEXT} min after ${FOCUS_BREAK_AFTER_MINUTES} min of focus, ${FOCUS_BREAKS_PER_SESSION} per session.`}{' '}
            Logging out pauses it: resume within {FOCUS_RESUME_WINDOW_MINUTES} min, or it is saved from {FOCUS_MIN_MINUTES_TO_SAVE} min.
          </p>
        )}
        {isBreak && session && <p className="inline-flex items-center gap-1"><Coffee size={12} aria-hidden="true" /> Back to the timer when the break ends.</p>}
        <AlertsLine permission={permission} onAsk={() => void requestNotificationPermission().then(setPermission)} />
      </div>

      <FocusBreakDialog open={pickBreak && breakNow === null} onClose={() => setPickBreak(false)} breaksLeft={breaksLeft} onStart={takeBreak} />

      <Dialog
        open={confirmStop}
        onClose={hideConfirmStop}
        title="Discard focus session?"
        description={`The timer stops. Nothing is saved and no points are earned. From ${FOCUS_MIN_MINUTES_TO_SAVE} min a session is completed instead.`}
        footer={
          <>
            <button type="button" onClick={hideConfirmStop} className="btn-secondary">
              Keep going
            </button>
            <button
              type="button"
              onClick={() => {
                // A session that already ran out is ended (and logged) by the provider, not discarded;
                // from 25 active minutes the provider refuses to discard.
                if (session && remainingSeconds(session) > 0) stop();
                hideConfirmStop();
              }}
              className="btn-danger-solid"
            >
              Discard session
            </button>
          </>
        }
      >
        {null}
      </Dialog>

      <Dialog
        open={confirmComplete && Boolean(session) && !isBreak}
        onClose={hideConfirmComplete}
        title="Complete focus session?"
        description={
          todayCapFull
            ? `You focused ${activeNow} min. It is saved. ${CAP_REACHED}, so it adds no points.`
            : `You focused ${activeNow} min. It is saved with ${ptsText(completePoints)}.`
        }
        footer={
          <>
            <button type="button" onClick={hideConfirmComplete} className="btn-secondary">
              Keep going
            </button>
            <button
              type="button"
              onClick={() => {
                complete();
                hideConfirmComplete();
              }}
              className="btn-primary"
            >
              Complete
            </button>
          </>
        }
      >
        {null}
      </Dialog>
    </div>
  );
}

function AlertsLine({ permission, onAsk }: { permission: NotificationPermission | 'unsupported'; onAsk: () => void }) {
  if (permission === 'unsupported') return null;
  if (permission === 'denied') {
    return (
      <p className="inline-flex items-center gap-1">
        <BellOff size={12} aria-hidden="true" /> Alerts are blocked. Allow notifications for this site in your browser settings.
      </p>
    );
  }
  if (permission === 'default') {
    return (
      <button type="button" onClick={onAsk} className="btn-ghost min-h-10 text-2xs text-cyan-hierarchy">
        <Bell size={12} aria-hidden="true" /> Turn on alerts for when a session ends
      </button>
    );
  }
  if (!focusAlertsEnabled()) return <p>Focus alerts are off in Settings.</p>;
  return (
    <p className="inline-flex items-center gap-1">
      <Bell size={12} aria-hidden="true" /> Alerts on this device, while the app is open.
    </p>
  );
}
