// Linked section names (audit 2026-12-05 L6/L7): a category's section shows as its page calls it
// ("Focus", "Reading Hub"), old stored names ('Prefrontal Cortex', 'Skill Mastery', 'Addiction
// Recovery') read as their current section everywhere (labels, the category form, Follow schedule
// lines), and a name that opens no section (old 'Journal') shows as Not linked in the form.
import { canonicalModule, moduleLabel } from '../views/timeTracker/dayMeta';
import { getBlockContextualMessage, getEarlyCompletionContextualMessage, getSkipContextualMessage } from '../pfc/scheduleMessages';
import activityModalSrc from '../views/timeTracker/ActivityModal.tsx?raw';
import activeBlockSrc from '../pfc/schedule/ScheduleActiveBlock.tsx?raw';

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
assert(/\{moduleLabel\(activity\.ascendModule\)\}/.test(activeBlockSrc), 'Follow schedule shows the section label, not the stored name');

console.log('timeTrackerSectionNames: all checks passed');
