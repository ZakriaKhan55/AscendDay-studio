import { useEffect, useState } from 'react';
import { isUsernameAvailable } from '@/lib/auth/auth';
import { USERNAME_TAKEN, usernameFormatProblem } from '@/lib/auth/usernameRules';

/** What the line under a username field says: nothing yet, free, or why it can't be used. */
export type UsernameCheck = { state: 'idle' } | { state: 'available' } | { state: 'problem'; message: string };

const IDLE: UsernameCheck = { state: 'idle' };
/** Typing pause before the server is asked. */
const CHECK_DELAY_MS = 300;

/**
 * Live username check for a field: the format rule at once, then the server's answer after a short
 * pause in typing. `skip` (the saved name, a field not on screen) answers idle and asks nothing.
 * The answer belongs to the exact name it was asked for, so a late reply never lands on newer
 * typing, and the field shows idle while a check runs. A server that can't answer (offline, error)
 * also gives idle: the server still refuses a taken name on save.
 */
export function useUsernameCheck(name: string, { userId, skip = false }: { userId?: string; skip?: boolean } = {}): UsernameCheck {
  const trimmed = name.trim();
  const formatProblem = !skip && trimmed ? usernameFormatProblem(trimmed) : null;
  const ask = !skip && Boolean(trimmed) && !formatProblem;
  const key = `${userId ?? ''}\n${trimmed}`;
  const [answer, setAnswer] = useState<{ key: string; check: UsernameCheck } | null>(null);
  // A change of name, user or skip drops the last answer, so returning to an earlier name waits
  // for its fresh answer instead of showing the old one.
  const askKey = ask ? key : null;
  const [answeredFor, setAnsweredFor] = useState(askKey);
  if (answeredFor !== askKey) {
    setAnsweredFor(askKey);
    setAnswer(null);
  }

  useEffect(() => {
    if (!ask) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const result = await isUsernameAvailable(trimmed, userId).catch(() => ({ available: true, unknown: true, reason: undefined }));
      if (cancelled) return;
      const check: UsernameCheck = result.unknown
        ? IDLE
        : result.available
          ? { state: 'available' }
          : { state: 'problem', message: result.reason || USERNAME_TAKEN };
      setAnswer({ key, check });
    }, CHECK_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [ask, trimmed, userId, key]);

  if (skip || !trimmed) return IDLE;
  if (formatProblem) return { state: 'problem', message: formatProblem };
  return answeredFor === askKey && answer?.key === key ? answer.check : IDLE;
}

/** The hint under the field: the problem, "Available.", or the field's usual line. */
export function usernameCheckHint(check: UsernameCheck, usual: string): string {
  return check.state === 'problem' ? check.message : check.state === 'available' ? 'Available.' : usual;
}
