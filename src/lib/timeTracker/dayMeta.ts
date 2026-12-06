import { useEffect, useState } from 'react';
import type { AppState, TimeTrackerActivity, TimeTrackerBlock } from '@/types';
import { trustedNow } from '@/lib/time/clock';
import { calculateTimeTrackerDailyPoints, TIME_TRACKER_POINTS } from '@/lib/points/pointsConfig';
import { timeTrackerAwardId } from '@/lib/points/timeTrackerAwards';
import { blockName as savedBlockName, formatTime12h, timeStringToMinutes } from '@/lib/timeTracker/timeTracker';
import { ptsText } from '@/lib/leagues/leagues';

/**
 * A block's name: its own title, else its category's. With no category left it reads
 * "Deleted category", or `fallback` where the screen says something fitting ("Next block").
 */
export function blockName(
  block: Pick<TimeTrackerBlock, 'customTitle'>,
  activity: Pick<TimeTrackerActivity, 'name'> | null | undefined,
  fallback?: string
): string {
  return fallback && !block.customTitle && !activity?.name ? fallback : savedBlockName(block, activity ?? undefined);
}

/** "9:00 AM–10:00 AM", the one way a block's times are written (Time Tracker and Follow schedule). */
export function blockRange(block: Pick<TimeTrackerBlock, 'startTime' | 'endTime'>): string {
  return `${formatTime12h(block.startTime)}–${formatTime12h(block.endTime)}`;
}

/** A day's points as the server recorded them (the ledger row), 0 when there is none. */
export function ledgerDayPoints(state: Pick<AppState, 'pointsHistory'>, dateKey: string): number {
  const entry = (state.pointsHistory || []).find((e) => e?.id === timeTrackerAwardId(dateKey));
  return Math.max(0, entry?.amount ?? 0);
}

/** What ticking more blocks would earn today ("2 more blocks for 5 pts"). */
export function nextTierHint(blocks: TimeTrackerBlock[]): string {
  if (blocks.length === 0) return 'Plan blocks to earn points.';
  const now = calculateTimeTrackerDailyPoints(blocks);
  if (now.pointsAwarded >= TIME_TRACKER_POINTS.dailyCap) return 'Top score for today.';
  const open = blocks.filter((b) => !b.completed && !b.skipped).length;
  for (let k = 1; k <= open; k++) {
    const ratio = ((now.completedCount + k) / Math.max(1, now.effectiveDenominator)) * 100;
    const tier =
      ratio >= TIME_TRACKER_POINTS.tiers.high.minPercent
        ? TIME_TRACKER_POINTS.tiers.high.points
        : ratio >= TIME_TRACKER_POINTS.tiers.medium.minPercent
          ? TIME_TRACKER_POINTS.tiers.medium.points
          : 0;
    if (tier > now.pointsAwarded) return `${k} more block${k === 1 ? '' : 's'} for ${ptsText(tier)}.`;
  }
  return 'No open blocks left today.';
}

/** The trusted time, refreshed every `intervalMs` and as soon as the tab is shown again. */
export function useNowTick(intervalMs = 15000): Date {
  const [now, setNow] = useState<Date>(() => trustedNow());
  useEffect(() => {
    const tick = () => setNow(trustedNow());
    const id = setInterval(tick, intervalMs);
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [intervalMs]);
  return now;
}

/**
 * Sections a block can open: its category's and its extra categories' linked sections, by their
 * current name (so an old name and its new one open once), never one that opens no section.
 */
export function launchModules(
  block: TimeTrackerBlock,
  activityMap: Map<string, TimeTrackerActivity>
): { moduleId: string; activityId: string }[] {
  const out: { moduleId: string; activityId: string }[] = [];
  for (const id of [block.activityId, ...(block.secondaryActivityIds || [])]) {
    const act = activityMap.get(id);
    const moduleId = canonicalModule(act?.ascendModule);
    if (act && moduleId && !out.some((m) => m.moduleId === moduleId)) {
      out.push({ moduleId, activityId: act.id });
    }
  }
  return out;
}

/** A category's linked section as stored now; old names are read as their current one. */
const MODULE_ALIASES: Record<string, string> = {
  'Prefrontal Cortex': 'Deep Focus',
  'Skill Mastery': 'Skills',
  'Addiction Recovery': 'Recovery',
};

/** Section names as the pages call them (stored value → page title). */
export const MODULE_LABELS: Record<string, string> = {
  'Deep Focus': 'Focus',
  Exercise: 'Exercise',
  Reading: 'Reading Hub',
  Habits: 'Habits',
  Skills: 'Skills',
  Recovery: 'Recovery',
};

/** The current stored name of a linked section; '' when it opens no section (old 'Journal'). */
export function canonicalModule(module: string | undefined): string {
  const name = module ? (MODULE_ALIASES[module] ?? module) : '';
  return MODULE_LABELS[name] ? name : '';
}

/** A linked section's name as its page calls it ('Prefrontal Cortex' → 'Focus'). */
export function moduleLabel(module: string | undefined): string {
  return MODULE_LABELS[canonicalModule(module)] || module || '';
}

/** Minutes since midnight a block ends at; a block ending at 00:00 ends at 1440 (midnight). */
export const blockEndMinutes = (b: TimeTrackerBlock) => {
  const start = timeStringToMinutes(b.startTime);
  const end = timeStringToMinutes(b.endTime);
  return end === 0 && start > 0 ? 1440 : end;
};

/**
 * The part of a free gap (minutes since midnight) that can still be planned. Today it starts at
 * now rounded up to 5 minutes; `null` once less than `minMinutes` of it is left, so a tap never
 * pre-fills an empty or backwards block.
 */
export function plannableGap(
  start: number,
  end: number,
  nowMinutes: number | undefined,
  minMinutes: number
): { start: number; end: number } | null {
  const from = nowMinutes === undefined ? start : Math.max(start, Math.ceil(nowMinutes / 5) * 5);
  return end - from >= minMinutes ? { start: from, end } : null;
}

/** Today's block that has ended without being done or skipped ("Not done"). */
export const isMissedBlock = (b: TimeTrackerBlock, nowMinutes: number) => !b.completed && !b.skipped && nowMinutes >= blockEndMinutes(b);
