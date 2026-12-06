// Node has no window/localStorage; the browser pieces push.ts reads are stubbed here.
// Push turned off while the browser keeps its subscription (audit 2026-12-05 recheck-lib-core R3):
// the server row was removed but the owner stayed, so the next start saved the subscription again
// and pushes came back; the next account here was never offered the card either.
//   P1 off with a failed unsubscribe: status off, owner cleared, the card offered again.
//   P2 the next start does not save it again and retries the unsubscribe.
//   P3 turning push on again saves it and clears the mark.
//   P4 the server removal fails: the owner stays (unchanged).
//   P5 disablePushBeforeSignOut (every sign-out path, the loader buttons too): never throws, works
//      when in time, and a deadline that hits first lets the sign-out go ahead.
import { disablePush, disablePushBeforeSignOut, enablePush, getPushStatus, shouldOfferPush, syncPushSubscription } from '../app/push';
import { supabase } from '../auth/supabase';

function assert(condition: boolean, msg: string) {
  if (!condition) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

const g = globalThis as unknown as Record<string, unknown>;
const store = new Map<string, string>();
g.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};

const calls: string[] = [];
let rpcFails = false;
(supabase as unknown as { rpc: (fn: string) => Promise<{ error: unknown }> }).rpc = async (fn: string) => {
  calls.push(fn);
  return { error: rpcFails ? { message: 'network' } : null };
};

let subscribed = true;
let unsubscribeWorks = false;
const subscription = {
  endpoint: 'https://push.test/ep1',
  toJSON: () => ({ keys: { p256dh: 'k', auth: 'a' } }),
  unsubscribe: async () => {
    calls.push('unsubscribe');
    if (unsubscribeWorks) subscribed = false;
    return unsubscribeWorks;
  },
};
const registration = {
  pushManager: {
    getSubscription: async () => (subscribed ? subscription : null),
    subscribe: async () => {
      subscribed = true;
      return subscription;
    },
  },
};
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { userAgent: 'test', serviceWorker: { ready: Promise.resolve(registration) } },
});
g.window = { isSecureContext: true, PushManager: class {}, Notification: class {} };
g.Notification = { permission: 'granted', requestPermission: async () => 'granted' };

async function main() {
  // P1
  store.set('ascend_push_owner', 'account-a');
  store.set('ascend_push_prompt_done', '1');
  await disablePush();
  assert(calls.includes('remove_push_subscription'), 'P1: the server row is removed');
  assert(subscribed, 'P1: the browser kept the subscription (unsubscribe failed)');
  assert((await getPushStatus('account-a')) === 'off', 'P1: status is off for the account that turned it off');
  assert(!store.has('ascend_push_owner'), 'P1: the owner is cleared');
  assert(await shouldOfferPush(), 'P1: the next account here is offered the card');

  // P2
  calls.length = 0;
  await syncPushSubscription('account-a');
  assert(!calls.includes('save_push_subscription'), 'P2: the next start does not save the subscription again');
  assert(calls.includes('unsubscribe') && !store.has('ascend_push_owner'), 'P2: it retries the unsubscribe, nobody claims it');
  unsubscribeWorks = true;
  await syncPushSubscription('account-b');
  assert(!subscribed && !store.has('ascend_push_turned_off'), 'P2: once the unsubscribe works the mark is cleared');
  await syncPushSubscription('account-b');
  assert(!calls.includes('save_push_subscription'), 'P2: no subscription left, nothing saved');

  // P3
  unsubscribeWorks = false;
  subscribed = true;
  store.set('ascend_push_owner', 'account-a');
  await disablePush();
  assert(store.has('ascend_push_turned_off'), 'P3: off again, kept subscription marked');
  assert((await enablePush('account-b')) === 'on', 'P3: turned on again');
  assert(store.get('ascend_push_owner') === 'account-b' && !store.has('ascend_push_turned_off'), 'P3: owner set, mark cleared');
  assert((await getPushStatus('account-b')) === 'on', 'P3: status on');

  // P4
  rpcFails = true;
  let failed = false;
  await disablePush().catch(() => (failed = true));
  assert(failed && store.get('ascend_push_owner') === 'account-b', 'P4: a failed server removal keeps the owner');
  assert(!store.has('ascend_push_turned_off'), 'P4: and does not mark it turned off');

  // P5
  const never = new Promise<never>(() => undefined);
  await disablePushBeforeSignOut(never); // P4's failing rpc: logged, not thrown
  assert(store.get('ascend_push_owner') === 'account-b', 'P5: a failed removal before sign-out keeps the owner, no throw');
  rpcFails = false;
  unsubscribeWorks = true;
  await disablePushBeforeSignOut(never);
  assert(!store.has('ascend_push_owner') && !subscribed, 'P5: in time, push is off and the owner cleared before sign-out');
  subscribed = true;
  store.set('ascend_push_owner', 'account-b');
  (supabase as unknown as { rpc: () => Promise<{ error: unknown }> }).rpc = () => new Promise(() => undefined);
  await disablePushBeforeSignOut(Promise.reject(new Error('deadline')));
  assert(store.get('ascend_push_owner') === 'account-b', 'P5: a deadline that hits first resolves and keeps the owner');

  console.log('pushTurnedOff fixtures: all passed');
}

// An assertion that throws rejects this promise; Node then exits non-zero (unhandled rejection).
void main();
