// useUsernameCheck (auth/useUsernameCheck.ts), the one live username check behind sign-up, Save your
// progress, profile setup and Settings (full audit 2026-12-05, #16): the format rule shows at once
// with no request; a new name shows nothing until its own answer lands (never the last name's
// "Available."); a taken name shows the server's reason; `skip` and a server error answer idle;
// `formatAfterPause` (sign-up) holds the format rule back until the typing pause. A problem says
// whether it is the format rule or a taken name (final audit 2026-12-06 L3: only taken reads "Not available").
// Rendered with react-dom in the harness DOM; the server's answers come from a held fetch stub.
import { doc } from '../../../lib/__tests__/harness/dom';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 200 && !check(); i++) await wait();
  assert(check(), what);
}

type Held = { name: string; answer: (status: number, body: unknown) => void };
const held: Held[] = [];
(globalThis as unknown as Record<string, unknown>).fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!url.includes('/rpc/ascend_username_available')) return new Response('{}', { status: 404 });
  const body = JSON.parse(String(init?.body ?? '{}')) as { p_username?: string };
  return new Promise<Response>((resolve) => {
    held.push({
      name: body.p_username ?? '',
      answer: (status, value) => resolve(new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })),
    });
  });
};

const React = await import('react');
const { createRoot } = await import('react-dom/client');
const { flushSync } = await import('react-dom');
const { useUsernameCheck, usernameCheckHint } = await import('../useUsernameCheck');
const { USERNAME_TAKEN, USERNAME_FORMAT_RULE } = await import('@/lib/auth/usernameRules');

let shown = '';
let kind = '';
function Probe({ name, skip, formatAfterPause }: { name: string; skip?: boolean; formatAfterPause?: boolean }) {
  const check = useUsernameCheck(name, { userId: 'u1', skip, formatAfterPause });
  shown = usernameCheckHint(check, 'usual');
  kind = check.state === 'problem' ? check.kind : '';
  return null;
}
const root = createRoot((doc.createElement as () => Element)());
const render = (name: string, skip?: boolean, formatAfterPause?: boolean) =>
  flushSync(() => root.render(React.createElement(Probe, { name, skip, formatAfterPause })));

// The format rule at once, and no request for it.
render('ab');
assert(shown === USERNAME_FORMAT_RULE, `format rule at once (${shown})`);
assert(kind === 'format', `the format rule is a format problem (${kind})`);
await wait(400);
assert(held.length === 0, 'no request for a name that breaks the format rule');

// A good name: nothing until its answer, then Available.
render('alice');
assert(shown === 'usual', `checking shows the usual line (${shown})`);
await until(() => held.length === 1, 'a check for alice is on its way');
assert(held[0].name === 'alice', `asked for the trimmed name (${held[0].name})`);
held.shift()!.answer(200, true);
await until(() => shown === 'Available.', `alice shows Available. (${shown})`);

// A new name never shows the old name's answer while its own check runs.
render('bob_x ');
assert(shown === 'usual', `a new name drops the last answer at once (${shown})`);
await until(() => held.length === 1, 'a check for bob_x is on its way');
assert(held[0].name === 'bob_x', `bob_x is asked trimmed (${held[0].name})`);
held.shift()!.answer(200, false);
await until(() => shown === USERNAME_TAKEN, `a taken name shows why (${shown})`);
assert(kind === 'taken', `a taken name is a taken problem (${kind})`);

// A late answer for a name that was replaced is never shown.
render('carol');
await until(() => held.length === 1, 'a check for carol is on its way');
const carol = held.shift()!;
render('carol2');
carol.answer(200, true);
await wait(100);
assert(shown === 'usual', `carol's late answer does not land on carol2 (${shown})`);
await until(() => held.length === 1, 'a check for carol2 is on its way');

// The server can't answer: idle, the server decides on save.
held.shift()!.answer(500, { code: 'XX000', message: 'boom' });
await wait(100);
assert(shown === 'usual', `a server error shows the usual line (${shown})`);

// skip (the saved name): idle and no request.
render('dave', true);
assert(shown === 'usual', `skip shows the usual line (${shown})`);
await wait(400);
assert(held.length === 0, 'no request while skipped');

// Back to an earlier name (alice → alice2 → alice): its old answer is not reused; it waits for a fresh one.
render('alice');
await until(() => held.length === 1, 'a check for alice is on its way');
held.shift()!.answer(200, true);
await until(() => shown === 'Available.', `alice shows Available. (${shown})`);
render('alice2');
assert(shown === 'usual', `alice2 drops alice's answer (${shown})`);
render('alice');
assert(shown === 'usual', `back on alice, the old answer is not reused (${shown})`);
await until(() => held.length >= 1 && held[held.length - 1].name === 'alice', 'a fresh check for alice is on its way');
const fresh = held.splice(0);
fresh[fresh.length - 1].answer(200, false);
await until(() => shown === USERNAME_TAKEN, `alice's fresh answer lands (${shown})`);

// formatAfterPause: the format rule waits for the typing pause, with no request, and newer typing restarts the wait.
render('e', false, true);
assert(shown === 'usual', `held-back format rule shows nothing on the first key (${shown})`);
await wait(150);
render('ed', false, true);
await wait(200);
assert(shown === 'usual', `typing again restarts the pause (${shown})`);
await until(() => shown === USERNAME_FORMAT_RULE, `the format rule shows after the pause (${shown})`);
assert(kind === 'format', `the held-back rule is a format problem too (${kind})`);
assert(held.length === 0, 'no request for a held-back format rule');
// From a held-back rule to a good name: the old rule goes at once, the name waits for its own answer.
render('eddie', false, true);
assert(shown === 'usual', `a good name drops the held-back rule at once (${shown})`);
await until(() => held.length === 1, 'a check for eddie is on its way');
held.shift()!.answer(200, true);
await until(() => shown === 'Available.', `eddie shows Available. (${shown})`);

root.unmount();
console.log('usernameCheck: all checks passed');
// A handle stays open after the checks (the process never exits on its own); end it like the other DOM tests.
(globalThis as unknown as { process: { exit: (code: number) => never } }).process.exit(0);
