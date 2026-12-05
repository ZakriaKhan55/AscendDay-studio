// Hook test (real useAppState + in-process fake Supabase, see harness/): the "user signed out on
// purpose" flag (auth.ts logoutUser / consumeSignOutByUser) after a sign-out that errors.
//   SO1 the error ended the local session anyway (auth-js does this on most server errors): the
//       sign-out still reads as one the user asked for (plain /login).
//   SO2 the session survived the error: no sign-out happened, so the flag is cleared and a later
//       sign-out on its own (an expired session) does not read as user-initiated.
import { bootHook, story, until, eq, pass } from './harness/bootHook';

await story('signOutFlag.hook (logout that errors)', async () => {
  const h = await bootHook({ as: 'signedIn' });
  await until(h.loaded, 'signed in and loaded');
  const { logoutUser, consumeSignOutByUser } = await import('../auth/auth');
  const auth = h.supabase.auth;
  const realSignOut = auth.signOut.bind(auth);
  const failWith = (endSession: boolean) => {
    auth.signOut = (async (o?: Parameters<typeof realSignOut>[0]) => {
      if (endSession) await realSignOut(o);
      return { error: { message: 'fake sign-out error' } };
    }) as typeof auth.signOut;
  };
  const logoutError = async () => {
    try {
      await logoutUser({ scope: 'local' });
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  };

  // SO1
  failWith(true);
  eq(await logoutError(), 'fake sign-out error', 'SO1: the error is reported');
  await until(() => h.s().state.currentUser === null, 'SO1: signed out');
  eq(consumeSignOutByUser(), true, 'SO1: still a sign-out the user asked for');
  pass('SO1 a sign-out that errors but ends the session keeps the flag');

  // SO2
  auth.signOut = realSignOut;
  await h.signIn();
  await until(h.loaded, 'SO2: signed in again');
  failWith(false);
  eq(await logoutError(), 'fake sign-out error', 'SO2: the error is reported');
  eq(Boolean((await auth.getSession()).data.session), true, 'SO2: the session survived');
  eq(consumeSignOutByUser(), false, 'SO2: the flag is cleared');
  auth.signOut = realSignOut;
  pass('SO2 a sign-out that errors and keeps the session clears the flag');
}, 60_000);
