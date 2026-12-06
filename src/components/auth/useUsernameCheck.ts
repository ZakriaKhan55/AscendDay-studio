import { useEffect, useState } from 'react';
import { isUsernameAvailable } from '@/lib/auth/auth';
import { USERNAME_TAKEN, usernameFormatProblem } from '@/lib/auth/usernameRules';

/** What the line under a username field says: nothing yet, free, or why it can't be used (a badly
 *  formed name, or one the server says is taken). */
export type UsernameCheck =
  | { state: 'idle' }
  | { state: 'available' }
  | { state: 'problem'; message: string; kind: 'format' | 'taken' };

const IDLE: UsernameCheck = { state: 'idle' };
/** Typing pause before the server is asked. */
const CHECK_DELAY_MS = 300;

/**
 * Live username check for a field: the format rule at once, then the server's answer after a short
 * pause in typing. `formatAfterPause` holds the format rule back until the same pause too (sign-up,
 * where it shows as an error, not a hint). `skip` (the saved name, a field not on screen) answers
 * idle and asks nothing. The answer belongs to the exact name it was asked for, so a late reply never
 * lands on newer typing, and the field shows idle while a check runs. A server that can't answer
 * (offline, error) also gives idle: the server still refuses a taken name on save.
 */
export function useUsernameCheck(
  name: string,
  { userId, skip = false, formatAfterPause = false }: { userId?: string; skip?: boolean; formatAfterPause?: boolean } = {}
): UsernameCheck {
  const trimmed = name.trim();
  const formatProblem = !skip && trimmed ? usernameFormatProblem(trimmed) : null;
  const ask = !skip && Boolean(trimmed) && !formatProblem;
  // Waits for the pause: a server check, or a held-back format rule.
  const wait = ask || (formatAfterPause && Boolean(formatProblem));
  const key = `${userId ?? ''}\n${trimmed}`;
  const [answer, setAnswer] = useState<{ key: string; check: UsernameCheck } | null>(null);
  // A change of name, user or skip drops the last answer, so returning to an earlier name waits
  // for its fresh answer instead of showing the old one.
  const askKey = wait ? key : null;
  const [answeredFor, setAnsweredFor] = useState(askKey);
  if (answeredFor !== askKey) {
    setAnsweredFor(askKey);
    setAnswer(null);
  }

  useEffect(() => {
    if (!wait) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      if (formatProblem) {
        setAnswer({ key, check: { state: 'problem', message: formatProblem, kind: 'format' } });
        return;
      }
      const result = await isUsernameAvailable(trimmed, userId).catch(() => ({ available: true, unknown: true, reason: undefined }));
      if (cancelled) return;
      const check: UsernameCheck = result.unknown
        ? IDLE
        : result.available
          ? { state: 'available' }
          : { state: 'problem', message: result.reason || USERNAME_TAKEN, kind: 'taken' };
      setAnswer({ key, check });
    }, CHECK_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [wait, formatProblem, trimmed, userId, key]);

  if (skip || !trimmed) return IDLE;
  if (formatProblem && !formatAfterPause) return { state: 'problem', message: formatProblem, kind: 'format' };
  return answeredFor === askKey && answer?.key === key ? answer.check : IDLE;
}

/** The hint under the field: the problem, "Available.", or the field's usual line. */
export function usernameCheckHint(check: UsernameCheck, usual: string): string {
  return check.state === 'problem' ? check.message : check.state === 'available' ? 'Available.' : usual;
}
