// CR-03-7: a server check that was on its way when the device went offline does not flip the
// banner back to "online/restored" when its answer lands afterwards; a check started after coming
// back online still shows "restored". Renders useConnectionStatus with react-dom in the harness DOM.
import { doc, installOnline, setOnline } from '../../lib/__tests__/harness/dom';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}

installOnline();
const pending: ((ok: boolean) => void)[] = [];
(globalThis as unknown as Record<string, unknown>).fetch = () =>
  new Promise((resolve) => pending.push((ok) => resolve({ ok, status: ok ? 200 : 503 })));

const React = await import('react');
const { createRoot } = await import('react-dom/client');
const { useConnectionStatus } = await import('../ui/OfflineBanner');

const seen: string[] = [];
function Probe() {
  const status = useConnectionStatus();
  if (seen[seen.length - 1] !== status) seen.push(status);
  return null;
}
const tick = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check: () => boolean, label: string) => {
  for (let i = 0; i < 300 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert(check(), label);
};
const status = () => seen[seen.length - 1];

const root = createRoot((doc.createElement as () => Element)());
root.render(React.createElement(Probe));
await until(() => pending.length === 1, `the first check is on its way (${pending.length})`);

// The device drops off the network while that check is still out.
setOnline(false);
await until(() => status() === 'offline', `offline shows at once (${seen.join(', ')})`);
// The old check's server answer lands now: it no longer describes the connection.
pending.shift()!(true);
await tick();
assert(status() === 'offline', `a check answered after going offline does not show online (${seen.join(', ')})`);

// Back online: a fresh check runs and its answer shows "restored".
setOnline(true);
await until(() => pending.length === 1, `back online starts a fresh check (${pending.length})`);
pending.shift()!(true);
await until(() => status() === 'restored', `a check started after coming back shows restored (${seen.join(', ')})`);

// Full audit 2026-12-05 #8: dropping off and coming back within the 4 s gets a full 4 s of
// "restored" again; the first return's timer no longer cuts the second one short.
await tick(2000);
setOnline(false);
await until(() => status() === 'offline', `offline again (${seen.join(', ')})`);
setOnline(true);
await until(() => pending.length === 1, `the second return starts a check (${pending.length})`);
pending.shift()!(true);
await until(() => status() === 'restored', `the second return shows restored (${seen.join(', ')})`);
await tick(2600);
assert(status() === 'restored', `still restored 4.6 s after the first return (${seen.join(', ')})`);
await until(() => status() === 'online', `restored ends 4 s after the second return (${seen.join(', ')})`);

root.unmount();
console.log('offlineBannerStale: all passed');
(globalThis as unknown as { process: { exit: (code: number) => never } }).process.exit(0);
