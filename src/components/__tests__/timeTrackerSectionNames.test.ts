// Linked section names (audit 2026-12-05 L6/L7): a category's section shows as its page calls it
// ("Focus", "Reading Hub"), old stored names ('Prefrontal Cortex', 'Skill Mastery', 'Addiction
// Recovery') read as their current section everywhere (labels, the category form, Follow schedule
// lines), and a name that opens no section (old 'Journal') shows as Not linked in the form.
import type { TimeTrackerActivity, TimeTrackerBlock } from '@/types';
import { canonicalModule, launchModules, moduleLabel } from '../views/timeTracker/dayMeta';
import { getBlockContextualMessage, getEarlyCompletionContextualMessage, getSkipContextualMessage } from '../pfc/scheduleMessages';
import activityModalSrc from '../views/timeTracker/ActivityModal.tsx?raw';
import activeBlockSrc from '../pfc/schedule/ScheduleActiveBlock.tsx?raw';
import activitiesTabSrc from '../views/timeTracker/ActivitiesTab.tsx?raw';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}

assert(moduleLabel('Deep Focus') === 'Focus', 'Deep Focus shows as Focus (page title)');
assert(moduleLabel('Prefrontal Cortex') === 'Focus', 'old PFC name shows as Focus');
assert(moduleLabel('Skill Mastery') === 'Skills', 'old Skill Mastery shows as Skills');
assert(moduleLabel('Addiction Recovery') === 'Recovery', 'old Addiction Recovery shows as Recovery');
assert(moduleLabel('Reading') === 'Reading Hub', 'Reading shows as Reading Hub');
assert(canonicalModule('Prefrontal Cortex') === 'Deep Focus', 'old PFC name is the Deep Focus option');
assert(canonicalModule('Journal') === '', 'Journal opens nothing: Not linked');
assert(canonicalModule(undefined) === '', 'no link: Not linked');

const legacy = { name: 'Coding', ascendModule: 'Prefrontal Cortex' };
const current = { name: 'Coding', ascendModule: 'Deep Focus' };
assert(getBlockContextualMessage(legacy) === getBlockContextualMessage(current), 'legacy name gets the section line');
assert(getEarlyCompletionContextualMessage(legacy) === getEarlyCompletionContextualMessage(current), 'legacy early line');
assert(getSkipContextualMessage(legacy) === getSkipContextualMessage(current), 'legacy skip line');
assert(getBlockContextualMessage({ name: 'Lift', ascendModule: 'Skill Mastery' }) === 'Practice with intent.', 'Skill Mastery line');

assert(/setAscendModule\(canonicalModule\(editingActivity\.ascendModule\)\)/.test(activityModalSrc), 'form prefills the current option');
assert(!activityModalSrc.includes("label: 'Deep Focus'"), 'form option reads Focus');
assert(/\{moduleLabel\(mainModule\)\}/.test(activeBlockSrc), 'Follow schedule shows the section label, not the stored name');
assert(/const mainModule = canonicalModule\(activity\?\.ascendModule\)/.test(activeBlockSrc), 'Follow schedule links only a section that opens (recheck N5)');
assert(/const secModule = canonicalModule\(sec\.ascendModule\)/.test(activeBlockSrc), 'extra categories link only a section that opens');
assert(/canonicalModule\(act\.ascendModule\) \? `Opens/.test(activitiesTabSrc), 'list shows Not linked for Journal, like the form');

// Block buttons (recheck N5): an old name opens once under its current name; Journal gets no button.
const cat = (id: string, ascendModule?: string) => ({ id, name: id, ascendModule }) as TimeTrackerActivity;
const map = new Map([cat('a', 'Prefrontal Cortex'), cat('b', 'Deep Focus'), cat('c', 'Journal'), cat('d', 'Reading')].map((a) => [a.id, a]));
const block = { activityId: 'a', secondaryActivityIds: ['b', 'c', 'd'] } as TimeTrackerBlock;
const mods = launchModules(block, map).map((m) => m.moduleId);
assert(JSON.stringify(mods) === JSON.stringify(['Deep Focus', 'Reading']), `one Open Focus, no Open Journal (got ${mods.join(',')})`);
assert(launchModules({ activityId: 'c' } as TimeTrackerBlock, map).length === 0, 'Journal-only block: no Open button');

console.log('timeTrackerSectionNames: all checks passed');
