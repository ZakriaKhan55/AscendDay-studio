// Hook test (in-process fake Supabase, see harness/): a guest's "Save progress" writes the new
// username and avatar to the profile before the email step. Audit
// knowledge/full-audit-2026-12-05/lib-core.md L3: when the email step was refused, the profile kept a
// name the guest never finished saving.
//   U1 the auth update is refused: upgradeAnonymousUser throws and the profile has its old name and
//      avatar again.
//   U2 the auth update is accepted: the profile has the new name and avatar.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { bootHook, story, until, eq, assert, pass, fake, server, UID } from './harness/bootHook';

await story('upgradeRefused.hook (guest upgrade refused at the email step)', async () => {
  const h = await bootHook({ as: 'signedIn' });
  await until(() => h.loaded(), 'account loaded');
  const { upgradeAnonymousUser } = await import('../auth/auth');
  const profile = () => (server.g('profiles') as any[]).find((p) => p.id === UID);
  const before = { username: profile().username, avatar: profile().avatar };

  // U1
  fake.fail('auth/user', 422, ['PUT']);
  let refused = false;
  try {
    await upgradeAnonymousUser('taken@test.local', 'Password123!', 'newname', '🦊');
  } catch {
    refused = true;
  }
  assert(refused, 'U1: the refused upgrade throws');
  eq({ username: profile().username, avatar: profile().avatar }, before, 'U1: the profile has its old name and avatar');
  pass('U1 a refused email step puts the profile back');

  // U2
  fake.unfail('auth/user');
  await upgradeAnonymousUser('new@test.local', 'Password123!', 'newname', '🦊');
  eq({ username: profile().username, avatar: profile().avatar }, { username: 'newname', avatar: '🦊' }, 'U2: the profile has the new name and avatar');
  pass('U2 an accepted upgrade keeps the new profile');
});
