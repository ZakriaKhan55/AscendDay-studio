import type { AppState } from '../../types';
import { calculateSeasonalTotal } from '../leagues/leagues';
import { getSeasonStart, leagueNow } from '../time/leagueTime';
import { timezoneWaitHoldsPreview } from '../time/useTimezoneWait';
import { dirtyMark } from './dirtyFlag';
import { hasPendingSyncOps } from './outbox';
import { applyRemoteChanges, isDayRowId, type RemoteChange } from './pull';

/**
 * Settles today's points with the server after a flush that sent rows which earn points
 * (LEDGER_SETTLE_EVENT). The app shows its own preview rows at once; the server writes the real
 * ones. The incremental pull and live events only add or change ids the server sends, so a preview
 * the server never wrote (it allocated a cap differently) stayed until the next full pull. The store
 * re-reads today's ledger (pullTodayLedger) once nothing is waiting and applies it here.
 *
 * Only today's day-module rows can go; earlier days and weekly, lesson and book rows are never touched.
 */

/** Wait after a flush before settling (live events of the same write land first), and between tries. */
export const LEDGER_SETTLE_DELAY_MS = 750;
/** Tries while a save or a send is still waiting; the next flush starts a new round. */
export const LEDGER_SETTLE_TRIES = 8;

/**
 * True while today's ledger must not be settled: ops are still waiting to be sent, a change is not
 * saved yet (the dirty flag: a tap's preview not yet queued), the device is offline, or a time zone
 * wait holds today's previews (the server awards nothing for that day yet).
 */
export function ledgerSettleBlocked(userId: string, day: string): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  return hasPendingSyncOps(userId) || dirtyMark(userId) !== null || timezoneWaitHoldsPreview(day);
}

/** The ids of this day's point rows the state holds. */
export function dayLedgerIds(state: AppState, day: string): Set<string> {
  const ids = new Set<string>();
  for (const entry of state.pointsHistory || []) if (entry.id && isDayRowId(entry.id, day)) ids.add(entry.id);
  return ids;
}

/**
 * Applies pullTodayLedger's changes. A row of the day the state did not hold when the read started
 * (`heldAtStart`) is a newer preview and stays; with `blocked` (a tap or a send happened during the
 * read) nothing is dropped at all, only the server's rows are merged in. Season totals follow the
 * ledger. Returns prev itself when nothing changes.
 */
export function applyTodayLedger(
  prev: AppState,
  changes: RemoteChange[],
  heldAtStart: Set<string>,
  blocked: boolean,
  userId?: string
): AppState {
  const guarded = changes.flatMap((change) => {
    if (!change.scopeDay) return [change];
    if (blocked) return [];
    const newer = Array.from(dayLedgerIds(prev, change.scopeDay)).filter((id) => !heldAtStart.has(id));
    return [{ ...change, serverOwnedLive: [...(change.serverOwnedLive || []), ...newer] }];
  });
  const next = applyRemoteChanges(prev, guarded, userId);
  if (next === prev || next.pointsHistory === prev.pointsHistory) return next;
  const seasonPoints = calculateSeasonalTotal(next.pointsHistory || [], getSeasonStart(leagueNow()));
  return { ...next, seasonPoints, totalPoints: seasonPoints };
}
