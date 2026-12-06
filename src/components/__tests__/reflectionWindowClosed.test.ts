// Weekly reflection editor when the window closes while it is open (final audit 2026-12-06 L6).
// Source checks (the card re-renders on the minute tick; rendering it needs the whole store):
//   - both editors (new and edit) show the reason above their actions while the window is closed;
//   - Save stays off then; Cancel sends focus to the section heading (Write/Edit are gone), else
//     back to the button that opened the editor.
import src from '../weekly/ReflectionsCard.tsx?raw';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}

assert(src.includes('const closedNote = !status.open ? ('), 'the closed note shows only while the window is closed');
assert(src.includes('The window closed at the end of Monday, so this can’t be saved.'), 'the note says why Save is off');
assert((src.match(/\{closedNote\}/g) || []).length === 2, 'both editors show the note');
assert((src.match(/disabled=\{!status\.open\}/g) || []).length === 2, 'both Saves are off while closed');
assert(src.includes("focusNext(status.open ? openerId : 'reflection-heading')"), 'Cancel falls back to the heading when closed');
assert(src.includes('<h2 id="reflection-heading" tabIndex={-1}'), 'the heading can take focus');
assert(src.includes("focusAfterClose('write-reflection')") && src.includes('focusAfterClose(`edit-reflection-${ref.id}`)'), 'both Cancels use the fallback');

console.log('reflectionWindowClosed: all checks passed');
