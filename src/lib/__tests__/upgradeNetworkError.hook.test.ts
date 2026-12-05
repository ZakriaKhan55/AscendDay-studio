// Hook test (in-process fake Supabase, see harness/): a guest's "Save progress" whose email step
// fails on the network. Audit knowledge/full-audit-2026-12-05/recheck-lib-core.md R2: the failure
// does not prove the server refused, yet the old guest name was always put back; once the email was
// confirmed that old name stuck.
//   N1 the server took the email (the account shows new_email): the profile keeps the new name.
//   N2 the account shows no email: the profile has its old name and avatar again.
//   N3 the account cannot be read either: the profile keeps the new name.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { bootHook, story, until, eq, assert, pass, server, UID } from './harness/bootHook';
import { USER } from './harness/fakeSupabase';

// The email step (PUT /auth/v1/user) fails on the network. GET /auth/v1/user answers the guest
// before that step and `account` after it (null: that read fails on the network too). Installed
// before the app creates its client.
const realFetch = (globalThis as any).fetch;
let failEmailStep = false;
const guest = { ...USER, email: '', new_email: undefined, is_anonymous: true };
let account: Record<string, unknown> | null = guest;
let putFailed = false;
(globalThis as any).fetch = async (input: any, init?: any) => {
  const req = input instanceof Request ? input : new Request(input, init);
  if (failEmailStep && new URL(req.url).pathname === '/auth/v1/user') {
    if (req.method === 'PUT') {
      putFailed = true;
      throw new TypeError('fetch failed (connection dropped)');
    }
    const answer = putFailed ? account : guest;
    if (!answer) throw new TypeError('fetch failed (still offline)');
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return realFetch(req);
};

await story('upgradeNetworkError.hook (guest upgrade email step fails on the network)', async () => {
  const h = await bootHook({ as: 'signedIn' });
  await until(() => h.loaded(), 'account loaded');
  const { upgradeAnonymousUser } = await import('../auth/auth');
  const profile = () => (server.g('profiles') as any[]).find((p) => p.id === UID);
  const shown = () => ({ username: profile().username, avatar: profile().avatar });
  const attempt = async (email: string, name: string, avatar: string) => {
    putFailed = false;
    let threw = false;
    try {
      await upgradeAnonymousUser(email, 'Password123!', name, avatar);
    } catch {
      threw = true;
    }
    assert(threw, `${name}: the failed save throws`);
  };
  failEmailStep = true;

  // N1
  account = { ...guest, new_email: 'taken-by-server@test.local' };
  await attempt('taken-by-server@test.local', 'servername', '🦊');
  eq(shown(), { username: 'servername', avatar: '🦊' }, 'N1: the profile keeps the name the server may hold');
  pass('N1 email taken by the server keeps the new name');

  // N2
  account = guest;
  const before = shown();
  await attempt('lost@test.local', 'lostname', '🐼');
  eq(shown(), before, 'N2: the profile has its old name and avatar');
  pass('N2 no email on the account puts the profile back');

  // N3
  account = null;
  await attempt('unknown@test.local', 'unknownname', '🐯');
  eq(shown(), { username: 'unknownname', avatar: '🐯' }, 'N3: the profile keeps the new name');
  pass('N3 unreadable account keeps the new name');
});
