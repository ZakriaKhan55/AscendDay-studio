// The automatic repair runs at most once a minute. Its mark is a device-clock elapsed mark
// (elapsedMark/isMarkOlderThan), so a mark left in the future (stored before the trusted clock
// anchored, or a device clock moved back) does not block repairs for that long (L10, 2026-12-05).
import { doc, win } from './harness/dom';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}

const g = globalThis as unknown as Record<string, unknown>;
g.caches = { keys: async () => [], delete: async () => true };
doc.querySelector = () => null;
(win.location as unknown as Record<string, unknown>).reload = () => undefined;
const KEY = 'ascend_asset_recovery_at';
const storage = g.sessionStorage as Storage;
// eslint-disable-next-line no-restricted-syntax -- the test sets device-clock marks
const now = () => Date.now();

const { repairBuildFiles } = await import('../app/assetRecovery');

assert(repairBuildFiles({ automatic: true }), 'first automatic repair runs');
assert(!repairBuildFiles({ automatic: true }), 'a second one within the minute is skipped');
storage.setItem(KEY, String(now() - 61_000));
assert(repairBuildFiles({ automatic: true }), 'runs again after a minute');
storage.setItem(KEY, String(now() + 60 * 60_000));
assert(repairBuildFiles({ automatic: true }), 'a mark an hour in the future does not block it');
assert(repairBuildFiles({ automatic: false }), 'Repair app always runs');

console.log('assetRecoveryGuard: all passed');
