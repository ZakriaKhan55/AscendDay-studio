// Focus custom length errors follow the Form-errors design rule (final audit 2026-12-06 L7). Source
// checks (the timer card needs the focus session provider to render):
//   - nothing shows while typing: the problem is set only by Start, and editing a field clears its own;
//   - the bubble is under the field at fault (its `error`, which links it with aria-invalid and
//     aria-describedby), never a loose bubble below both fields;
//   - Start focuses that field and scrolls it into view.
import src from '../pfc/FocusTimerCard.tsx?raw';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}

assert(!src.includes('customError'), 'the live customError state is gone');
assert((src.match(/setCustomIssue\(\{ message: problem, field \}\)/g) || []).length === 1, 'only Start sets a problem');
assert(src.includes("customLengthProblem(focusMinutes, 1) ? CUSTOM_FOCUS_FIELD : CUSTOM_BREAK_FIELD"), 'the problem names the field at fault');
assert(src.includes('error={customIssue?.field === CUSTOM_FOCUS_FIELD ? customIssue.message : undefined}'), 'focus field shows its own problem');
assert(src.includes('error={customIssue?.field === CUSTOM_BREAK_FIELD ? customIssue.message : undefined}'), 'break field shows its own problem');
assert(!/FieldErrorBubble/.test(src), 'no loose bubble under both fields');
assert(src.includes('focusField(el, { preventScroll: true });') && src.includes("el.scrollIntoView({ block: 'center'"), 'Start focuses and reveals the field');

console.log('focusCustomLengthError: all checks passed');
