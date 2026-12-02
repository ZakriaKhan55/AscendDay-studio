import { useCallback, useState } from 'react';

export type ChartTone = 'brand' | 'success' | 'warning' | 'purple' | 'cyan';

/** Tone as a text colour: SVG strokes/fills and HTML fills read it through currentColor. */
export const toneText: Record<ChartTone, string> = {
  brand: 'text-primary-500',
  success: 'text-success-text',
  warning: 'text-warning-text',
  // Module identity colours (Skills purple, Projects cyan).
  purple: 'text-purple-500',
  cyan: 'text-cyan-500',
};

/**
 * Which data point the pointer (or keyboard focus) is on. Touch taps set it too, so the
 * tooltip works without hover; leaving the chart clears it.
 */
export function useChartHover() {
  const [active, setActive] = useState<number | null>(null);
  const clear = useCallback(() => setActive(null), []);
  return { active, setActive, clear };
}

/** Height of an empty bar (value 0), so the week's shape still reads. */
export const EMPTY_BAR_PX = 3;
/** Least height of a bar with any value, so a small day never looks like an empty one. */
export const MIN_BAR_PX = 8;

/** CSS height of one bar: its share of `max`, at least MIN_BAR_PX when above 0, else EMPTY_BAR_PX. */
export function barHeight(value: number, max: number): string {
  const percent = Math.min(100, Math.max(0, (value / (max || 1)) * 100));
  return `max(${percent}%, ${value > 0 ? MIN_BAR_PX : EMPTY_BAR_PX}px)`;
}
