import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react';
import { useAppState } from '@/lib/store/store';
import { useViewRoute } from '@/lib/app/useViewRoute';
import { useAuthPageKey } from '@/lib/app/useAuthPageKey';
import { confirmLeave } from '@/lib/ui/unsavedChanges';
import { authPathWithNext, DASHBOARD_PATH, nextFromSearch, pathForAuthRoute, pathForView, viewFromPath } from '@/lib/app/routes';
import { consumeSignOutByUser, logoutUser } from '@/lib/auth/auth';
import type { View } from '@/lib/app/views';
import { isSupabaseConfigured, storedAuthSession } from '@/lib/auth/supabase';
import { reloadOnceForStaleChunk } from '@/lib/app/chunkReload';
import { disablePushBeforeSignOut, syncPushSubscription } from '@/lib/app/push';
import { noteAppOpen } from '@/lib/app/install';
import { WEEK_PARAM } from '@/lib/time/weekParam';
import { setPendingFeedbackStart } from '@/lib/app/feedback';
import { isFeedbackView } from '@/components/nav/navConfig';
import { AppShell } from '@/components/AppShell';
import { FocusSessionProvider } from '@/components/pfc/FocusSessionProvider';
import {
  AccountabilityPartner,
  AddictionRecovery,
  BadHabitTracker,
  Dashboard,
  ExerciseTracker,
  HabitTracker,
  ImprovementPlans,
  Journal,
  Leagues,
  Lessons,
  Neuroplasticity,
  PrefrontalCortex,
  ProjectsGoalsView,
  ReadingHub,
  SendFeedbackView,
  SettingsView,
  SkillTracker,
  TierView,
  TimeTrackerView,
  WeeklyGoalsView,
  prefetchAllViewsWhenIdle,
  preloadView,
} from '@/components/views/lazyViews';
import { PageSkeleton } from '@/components/views/PageSkeleton';
import type { AuthPageProps, AuthScreen } from '@/components/auth/AuthPage';
import { loadedAuthPage, preloadAuthPage } from '@/components/auth/lazyAuthPage';
import { ConfirmDeleteModal } from '@/components/ui/ConfirmDeleteModal';
import { Button } from '@/components/ui/primitives';
import { AscendLoadingOverlay, OVERLAY_EXIT_MS } from '@/components/ui/AscendLoadingIndicator';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { BannerStack } from '@/components/ui/BannerStack';
import { DiscardChangesDialog } from '@/components/ui/DiscardChangesDialog';
import { LegalPage } from '@/components/legal/lazyLegalPage';

// Where a password-reset email lands; rarely visited, so its code loads only then.
const ResetPasswordPage = lazy(() =>
  import('@/components/auth/ResetPasswordPage').then((m) => ({ default: m.ResetPasswordPage }))
);

/** The query flag the "Quick log" home-screen shortcut opens with (`/dashboard?quick-log`). */
const QUICK_LOG_PARAM = 'quick-log';

function App() {
  const store = useAppState();
  // Page changes wait for the page's code first, so the view transition never shows a fallback.
  const { view, pendingView, auth, legal, search, navigationKind, startedOnUnknownPath, navigate: setView, goToPath } =
    useViewRoute(preloadView);

  // The last ordinary page: feedback starts out about it ("Which page?").
  const [feedbackFromView, setFeedbackFromView] = useState<View>(view);
  if (!isFeedbackView(view) && view !== feedbackFromView) setFeedbackFromView(view);

  // ---- Sign-in pages (/login, /signup) ------------------------------------------------------
  // Signed out: every page goes to /login?next=<page>. A guest (anonymous account) on /login or
  // /signup gets /signup in save-progress mode. Signed in: the sign-in pages go to `next`.
  // Without Supabase (local-only mode) there is no sign-in at all: the app opens on local data.
  const currentUser = store.state.currentUser;
  const isGuest = Boolean(currentUser?.isAnonymous);
  const authReady = !store.isAuthChecking;
  const authGate = isSupabaseConfigured;
  // A sign-in whose account is not on screen yet: still loading, or its first load failed (the
  // loader then offers Retry). Neither shows the sign-in page nor the app.
  const sessionPending = store.isSessionLoading || store.firstLoadFailed;
  const authPageKey = useAuthPageKey(sessionPending, Boolean(currentUser));

  // The success screen holds the page it started on (the user changes under it) until it is done.
  const [authHold, setAuthHold] = useState<AuthScreen | null>(null);
  // Set when a sign-in, sign-up or guest start finishes: the page goes to `next` as soon as the
  // account is loaded (a new guest too, who would otherwise get the save-progress page).
  const [leavingAuth, setLeavingAuth] = useState(false);
  if (leavingAuth && !auth) setLeavingAuth(false);
  // /reset-password is shown to anyone (signed in by its link or not) and never redirected; so are
  // the legal pages (/privacy, /terms).
  const onResetPassword = auth === 'reset-password';
  let routeScreen: AuthScreen | null = null;
  if (authReady && authGate) {
    if (onResetPassword || legal) routeScreen = null;
    else if (auth) routeScreen = !currentUser ? auth : isGuest && !leavingAuth ? 'upgrade' : null;
    // A sign-in still loading its data shows the session loader, not the sign-in page.
    else if (!currentUser && !sessionPending) routeScreen = 'login';
  }
  const authScreen = authHold ?? routeScreen;

  // Redirects, before paint (the page shown above already matches where they go).
  const hadUserRef = useRef(false);
  useLayoutEffect(() => {
    if (!authReady) return;
    const wasSignedIn = hadUserRef.current;
    hadUserRef.current = Boolean(currentUser);
    if (authHold) return;
    let target: string | null = null;
    // A Supabase hash (#access_token=…, #error=…) rides along on redirects to the sign-in pages.
    const authHash = window.location.hash.startsWith('#/') ? '' : window.location.hash;
    if (legal) {
      // Stays put: the page links back to the app.
    } else if (!authGate) {
      if (auth) target = DASHBOARD_PATH;
    } else if (onResetPassword) {
      // Stays put: the page itself offers the way on (sign in, new link, the app).
    } else if (auth) {
      if (currentUser && (!isGuest || leavingAuth)) target = nextFromSearch(search);
      else if (isGuest && auth === 'login') target = pathForAuthRoute('signup') + search + authHash;
    } else if (!currentUser && !sessionPending) {
      // Logging out lands on a plain /login; a signed-out visit or an expired session returns to
      // its page after signing in.
      const plain = wasSignedIn && consumeSignOutByUser();
      target = plain ? pathForAuthRoute('login') : authPathWithNext('login', pathForView(view) + search) + authHash;
    }
    if (target) goToPath(target, { replace: true });
  }, [authReady, authGate, authHold, leavingAuth, auth, legal, onResetPassword, currentUser, isGuest, search, view, sessionPending, goToPath]);

  // The sign-in page's code (preloaded behind the splash by main.tsx).
  const [AuthPageView, setAuthPageView] = useState<ComponentType<AuthPageProps> | null>(() => loadedAuthPage());
  const needsAuthPage = authScreen !== null;
  // Set when that code could not load and no reload was started (offline, or already reloaded once):
  // the loader then says so and offers Retry instead of waiting forever.
  const [authPageFailed, setAuthPageFailed] = useState(false);
  useEffect(() => {
    if (!needsAuthPage || AuthPageView) return;
    let cancelled = false;
    preloadAuthPage().then(
      (component) => {
        if (!cancelled) setAuthPageView(() => component);
      },
      () => {
        if (!reloadOnceForStaleChunk() && !cancelled) setAuthPageFailed(true);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [needsAuthPage, AuthPageView]);

  // Blocking loader: the initial session check (and the sign-in page's code if it is somehow not
  // here yet), then any later sign-in that is still loading the user's data once the success
  // screen is done (never an empty guest view), or that failed its first load (Retry). It stays
  // mounted for its exit animation, revealing the app beneath; state is derived during render so
  // the app never shows a frame without it.
  const showLoader =
    store.isAuthChecking ||
    (needsAuthPage && !AuthPageView) ||
    (sessionPending && !authHold);
  const [loaderShown, setLoaderShown] = useState(showLoader);
  const [loaderExiting, setLoaderExiting] = useState(false);
  const [loaderKind, setLoaderKind] = useState<'boot' | 'session'>('boot');
  if (loaderShown !== showLoader) {
    setLoaderShown(showLoader);
    setLoaderExiting(loaderShown);
    if (showLoader) setLoaderKind(store.isAuthChecking ? 'boot' : 'session');
  }
  useEffect(() => {
    if (!loaderExiting) return;
    const timer = setTimeout(() => setLoaderExiting(false), OVERLAY_EXIT_MS);
    return () => clearTimeout(timer);
  }, [loaderExiting]);

  // The boot check is still waiting on this device's saved sign-in and the network is not answering:
  // offer a fresh try (a reload starts a new attempt) or, for a real account, signing in afresh.
  // A guest is never offered that: dropping its sign-in would lose the guest account.
  const bootOffline = store.storedSessionWait === 'failed';
  // The loader's sign-out buttons: push off first (best effort, at most 5 s, like store.logout),
  // so the next person on this device gets no pushes for this account; then the local sign-out.
  // Device cache and outbox stay: they may hold unsent changes.
  const [loaderSigningOut, setLoaderSigningOut] = useState(false);
  const signOutFromLoader = useCallback(async () => {
    setLoaderSigningOut(true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Push removal timed out after 5s')), 5000);
    });
    await disablePushBeforeSignOut(deadline);
    clearTimeout(timer);
    await logoutUser({ scope: 'local' }).catch(() => undefined);
    setLoaderSigningOut(false);
  }, []);
  const authPageOffline = !bootOffline && authPageFailed && needsAuthPage && !AuthPageView;
  // The account's first load failed and this device has no copy of it: Retry runs the load again;
  // a real account can sign out (a guest never: that would lose the guest account).
  const firstLoadFailed = store.firstLoadFailed && !bootOffline && !authPageOffline;
  const offlineActions = firstLoadFailed ? (
    <>
      <Button onClick={store.retryFirstLoad}>Retry</Button>
      {!storedAuthSession()?.isAnonymous && (
        <Button variant="ghost" size="sm" loading={loaderSigningOut} onClick={signOutFromLoader}>
          Sign out
        </Button>
      )}
    </>
  ) : authPageOffline ? (
    <Button onClick={() => window.location.reload()}>Retry</Button>
  ) : bootOffline && (
    <>
      <Button onClick={() => window.location.reload()}>Retry</Button>
      {!storedAuthSession()?.isAnonymous && (
        <Button variant="ghost" size="sm" loading={loaderSigningOut} onClick={signOutFromLoader}>
          Sign in with another account
        </Button>
      )}
    </>
  );

  // Rendered beside the app (not instead of it), so it is not remounted when it starts exiting.
  const loaderOverlay = (showLoader || loaderExiting) && (
    <AscendLoadingOverlay
      message={
        firstLoadFailed
          ? "Couldn't load your data"
          : bootOffline || authPageOffline
            ? "Can't reach AscendDay"
            : loaderKind === 'boot'
              ? 'Starting up…'
              : 'Loading your workspace…'
      }
      submessage={
        firstLoadFailed
          ? 'Check your connection and try again.'
          : bootOffline
            ? "Check your connection. You're still signed in."
            : authPageOffline
              ? 'Check your connection and try again.'
              : loaderKind === 'boot'
                ? 'Checking your account'
                : 'Loading your data'
      }
      entrance={loaderKind === 'boot' ? 'boot' : 'fade'}
      exiting={!showLoader}
      actions={offlineActions || undefined}
    />
  );

  // Once the app is on screen, fetch the other pages' code in idle moments. Not behind a sign-in
  // page: a signed-out visitor may never get in, so the download would be wasted.
  const appVisible = !store.isAuthChecking && authScreen === null && !auth && !legal;
  useEffect(() => {
    if (appVisible) prefetchAllViewsWhenIdle();
  }, [appVisible]);

  // Push on this device: once per signed-in start (and account), save the browser's subscription to
  // the account again, or subscribe afresh if the browser dropped it while push is on here. The
  // service worker asks again when the browser replaces the subscription (pushsubscriptionchange).
  const pushUserId = authReady && !sessionPending ? currentUser?.id : undefined;
  useEffect(() => {
    if (!pushUserId) return;
    void syncPushSubscription(pushUserId);
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      if ((event.data as { type?: unknown } | null)?.type === 'ascend:push-subscription-changed') {
        void syncPushSubscription(pushUserId);
      }
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [pushUserId]);

  // Browser or installed app: recorded once per account per UTC day (app_open_days), on each
  // signed-in start and on coming back to the tab (a long-open app crossing midnight).
  useEffect(() => {
    if (!pushUserId) return;
    void noteAppOpen(pushUserId);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void noteAppOpen(pushUserId);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [pushUserId]);

  // In-app sign-in buttons: a guest saves progress on /signup, anyone else signs in on /login;
  // both come back to this page afterwards. Unsaved typing asks "Discard changes?" first, like any
  // page change. Local-only mode has no sign-in, so no buttons.
  const openAuth = authGate
    ? () =>
        confirmLeave(() => goToPath(authPathWithNext(currentUser ? 'signup' : 'login', pathForView(view) + search)))
    : undefined;

  // The app itself: not while a sign-in page is up, nor for the one frame a redirect away from
  // a sign-in page takes (signed in, or local-only mode), nor under the loader for an account that
  // never loaded (its first load failed, or its Retry is still loading).
  const showApp =
    authReady && !authScreen && !auth && !legal && !store.firstLoadFailed && !(store.isSessionLoading && !currentUser);

  // The home-screen shortcut "Quick log" (public/manifest.json) opens `/dashboard?quick-log`. Once the app
  // and the account's data are on screen (a signed-out launch first signs in: `next` keeps the
  // query), the shell opens Quick log and the flag leaves the address, so a refresh, back, or a
  // later sign-in redirect never opens it again.
  const quickLogLaunch = showApp && !sessionPending && new URLSearchParams(search).has(QUICK_LOG_PARAM);
  useEffect(() => {
    if (!quickLogLaunch) return;
    const params = new URLSearchParams(search);
    params.delete(QUICK_LOG_PARAM);
    const rest = params.toString();
    goToPath(pathForView(view) + (rest ? `?${rest}` : '') + window.location.hash, { replace: true });
  }, [quickLogLaunch, search, view, goToPath]);

  // Weekly Goals took `?week=` (lib/weekParam): it leaves the address in place, so a reload or
  // back never opens that week again; the rest of the query and the hash stay.
  const clearWeekParam = useCallback(() => {
    const params = new URLSearchParams(window.location.search);
    if (!params.has(WEEK_PARAM)) return;
    params.delete(WEEK_PARAM);
    const rest = params.toString();
    goToPath(window.location.pathname + (rest ? `?${rest}` : '') + window.location.hash, { replace: true });
  }, [goToPath]);

  // A notification tapped while Ascend is open: public/sw.js focuses this window and posts the
  // notification's url (a push's page, the focus timer's PFC page); open that page here, query
  // included (`/weekly-goals?week=2026-W46`; on the page already on show it is handed over in
  // place). With no window open, the service worker opens the url itself.
  useEffect(() => {
    if (!showApp || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; url?: unknown } | null;
      if (data?.type !== 'ascend:navigate' || typeof data.url !== 'string') return;
      let url: URL;
      try {
        url = new URL(data.url, window.location.origin);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return;
      const target = viewFromPath(url.pathname);
      if (target) setView(target, url.search);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [showApp, setView]);

  return (
    <>
      {authReady && (
        <ToastProvider>
          <DiscardChangesDialog />
          <UnknownPageNotice show={startedOnUnknownPath && !showLoader} />
          {/* One column: the banner slot in flow, then the sign-in page or the shell filling the rest
              (so a banner never covers the header and never pushes the desktop shell off screen). */}
          <div className="flex flex-col min-h-dvh lg:h-dvh">
          <BannerStack />
          {authScreen && AuthPageView && (
            <AuthPageView
              key={authPageKey}
              screen={authScreen}
              search={search}
              guestState={store.state}
              onAuthSuccess={() => setAuthHold(authScreen)}
              onDone={() => {
                setAuthHold(null);
                setLeavingAuth(true);
              }}
              onNavigate={(path) => goToPath(path)}
            />
          )}
          {authGate && onResetPassword && (
            <Suspense fallback={null}>
              <ResetPasswordPage
                signedIn={Boolean(currentUser && !isGuest)}
                onNavigate={(path, replace) => goToPath(path, { replace })}
              />
            </Suspense>
          )}
          {legal && (
            <ErrorBoundary>
              <Suspense fallback={null}>
                <LegalPage page={legal} onNavigate={(path) => goToPath(path)} />
              </Suspense>
            </ErrorBoundary>
          )}
          {showApp && (
            <FocusSessionProvider store={store} onOpenFocus={() => setView('prefrontal')}>
            <AppShell
              currentView={view}
              navigationKind={navigationKind}
              pendingView={pendingView}
              onViewChange={setView}
              store={store}
              onOpenAuth={openAuth}
              openQuickLog={quickLogLaunch}
            >
              <ErrorBoundary
                resetKey={view}
                onReport={(note) => {
                  setPendingFeedbackStart({ kind: 'bug', note });
                  setView('report-bug');
                }}
              >
                <Suspense fallback={<PageSkeleton />}>
                  {view === 'dashboard' && <Dashboard store={store} onViewChange={setView} onOpenAuth={openAuth} />}
                  {view === 'habits' && <HabitTracker store={store} />}
                  {view === 'time-tracker' && <TimeTrackerView store={store} onNavigate={setView} />}
                  {view === 'weekly-goals' && (
                    <WeeklyGoalsView store={store} onNavigate={setView} search={search} onWeekParamHandled={clearWeekParam} />
                  )}
                  {view === 'projects-goals' && (
                    <ProjectsGoalsView
                      store={store}
                      onStartFocusSession={(taskTitle) => {
                        sessionStorage.setItem('ascend_pending_focus_task', taskTitle);
                        setView('prefrontal');
                      }}
                    />
                  )}
                  {view === 'journal' && <Journal store={store} />}
                  {view === 'exercise' && <ExerciseTracker store={store} />}
                  {view === 'reading' && <ReadingHub store={store} />}
                  {view === 'skills' && <SkillTracker store={store} onNavigate={setView} />}
                  {view === 'bad-habits' && <BadHabitTracker store={store} />}
                  {view === 'recovery' && <AddictionRecovery store={store} />}
                  {view === 'prefrontal' && <PrefrontalCortex store={store} onNavigate={setView} />}
                  {view === 'plans' && <ImprovementPlans store={store} />}
                  {view === 'partner' && <AccountabilityPartner store={store} onNavigate={setView} />}
                  {view === 'tiers' && <TierView store={store} />}
                  {view === 'leagues' && <Leagues store={store} onOpenAuth={openAuth} />}
                  {view === 'lessons' && <Lessons store={store} />}
                  {view === 'neuroplasticity' && <Neuroplasticity store={store} onViewChange={setView} />}
                  {view === 'settings' && <SettingsView store={store} onOpenAuth={openAuth} onNavigate={setView} />}
                  {/* One form, three addresses: /report-bug and /suggest-idea open it on that choice. */}
                  {isFeedbackView(view) && (
                    <SendFeedbackView
                      key={view}
                      initialKind={view === 'report-bug' ? 'bug' : view === 'suggest-idea' ? 'idea' : null}
                      store={store}
                      fromView={feedbackFromView}
                      onNavigate={setView}
                    />
                  )}
                </Suspense>
              </ErrorBoundary>
            </AppShell>
            </FocusSessionProvider>
          )}
          </div>

          <ConfirmDeleteModal
            open={Boolean(store.destructiveWipeModal?.open)}
            onClose={store.handleCancelDestructiveWipe}
            onConfirm={store.handleConfirmDestructiveWipe}
            title={store.destructiveWipeModal?.title || 'Confirm data removal'}
            description={store.destructiveWipeModal?.description}
            confirmText="Yes, save changes"
            isDeleting={store.isSavingDestructiveWipe}
          />
        </ToastProvider>
      )}
      {loaderOverlay}
    </>
  );
}

/** Once per load, when the app opened at an address that names no page (shown once the loader is gone). */
function UnknownPageNotice({ show }: { show: boolean }) {
  const { showInfoToast } = useToast();
  const shownRef = useRef(false);
  useEffect(() => {
    if (!show || shownRef.current) return;
    shownRef.current = true;
    showInfoToast("That page doesn't exist");
  }, [show, showInfoToast]);
  return null;
}

export default App;

