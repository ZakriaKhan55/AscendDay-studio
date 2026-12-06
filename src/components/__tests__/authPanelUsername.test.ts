// AuthPanel username on sign-up / Save your progress (final audit 2026-12-06 L3-L5, L8). Source
// checks (the panel needs the whole auth flow to render; the hook itself is tested in
// auth/__tests__/usernameCheck.hook.test.ts):
//   L3 the rose "Not available" badge shows only for a taken name, never for a format problem;
//   L4 submit returns the live username problem first, and the live bubble waits while the form
//      shows a problem on another field (one bubble at a time);
//   L5 the username check at submit is under the same timeout as the Auth calls;
//   L8 the orphaned `checkedFor` comment is gone.
import src from '../ui/AuthPanel.tsx?raw';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}

assert(
  src.includes("(usernameCheck.state === 'available' || (usernameCheck.state === 'problem' && usernameCheck.kind === 'taken')) && ("),
  'the badge shows for Available or a taken name only'
);
assert(
  src.includes("if (isNewAccount && usernameCheck.state === 'problem') return { message: usernameCheck.message, field: 'auth-username' };"),
  'validateAuth returns the username problem'
);
const avatarRule = src.indexOf("return { message: 'Pick an avatar.', field: 'auth-avatar' }");
const usernameRule = src.indexOf("field: 'auth-username' };");
const passwordRule = src.indexOf("field: 'auth-password' }");
assert(avatarRule > 0 && avatarRule < usernameRule && usernameRule < passwordRule, 'username is checked in field order (after avatar, before password)');
assert(/if \(check\.state === 'problem' && !issue\) return <FieldErrorBubble message=\{check\.message\} \/>;/.test(src), 'the live bubble waits while the form shows a problem');
assert(src.includes('<UsernameMessage check={usernameCheck} />'), 'the username field uses UsernameMessage');
assert(!/await isUsernameAvailable\(/.test(src), 'no username check at submit without a timeout');
assert((src.match(/await withTimeout\(isUsernameAvailable\(/g) || []).length === 2, 'both submit checks (upgrade, sign-up) are timed');
assert(!src.includes('`checkedFor`'), 'the orphaned checkedFor comment is gone');

console.log('authPanelUsername: all checks passed');
