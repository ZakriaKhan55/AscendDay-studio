// Reading Hub tabs (audit 2026-12-05 M1): like every other page with Reorder, a tab change goes
// through confirmLeave (unsaved Reorder moves ask "Discard changes?") and turns both Reorder modes
// off, so coming back opens the list, not a stale Reorder. A tap on the tab already open does
// nothing (recheck N1). Source check (the page needs the store).
import src from '../views/ReadingHub.tsx?raw';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}

const changeTab = src.match(/const changeTab = \(tab: ReadingHubTab\) =>([^]*?)\}\);/)?.[1] ?? '';
assert(changeTab.length > 0, 'changeTab found');
assert(/^\s*\{\s*if \(tab === activeTab\) return;\s*confirmLeave\(\(\) => \{/.test(changeTab), 'same tab does nothing; a tab change asks confirmLeave first');
assert(changeTab.includes('setReordering(false)'), 'To read Reorder turns off on tab change');
assert(changeTab.includes('setReorderingReading(false)'), 'Reading Reorder turns off on tab change');
assert(/setReordering\(false\)[^]*setActiveTab\(tab\)/.test(changeTab), 'Reorder resets inside the confirmed change');
assert(!/onChange=\{\(id\) => setActiveTab/.test(src), 'no tab control bypasses changeTab');

console.log('readingHubLeaveGuard: all checks passed');
