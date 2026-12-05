import { useState } from 'react';
import type { AppStore } from '@/lib/store/store';
import { toUserMessage } from '@/lib/app/userMessage';
import { useToast } from './Toast';
import { GuestLogoutWarningModal } from './GuestLogoutWarningModal';
import { LogoutConfirmModal } from './LogoutConfirmModal';

/**
 * The one log-out flow (AppShell's account menu and Settings): a member confirms "Log out?", a
 * guest sees the progress-loss warning first. A failure keeps the dialog open and says so in a
 * toast, so the user can try again (the store's own failure toasts, such as an unsaved change or a
 * guest account that couldn't be deleted, still come from the store).
 */
export function useLogoutFlow(store: AppStore) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [guestWarningOpen, setGuestWarningOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const { showErrorToast } = useToast();

  const fail = (err: unknown) => {
    console.error('Logout failed:', err);
    showErrorToast("Couldn't log out", toUserMessage(err, 'Try again.'));
  };

  /** "Log out" pressed: asks first (the guest warning for a guest). */
  const start = () => {
    if (store.state.currentUser?.isAnonymous) setGuestWarningOpen(true);
    else setConfirmOpen(true);
  };

  const confirmLogout = async () => {
    setIsLoggingOut(true);
    try {
      await store.logout();
      setConfirmOpen(false);
    } catch (err) {
      fail(err);
    } finally {
      setIsLoggingOut(false);
    }
  };

  const guestLogoutAnyway = async () => {
    setIsLoggingOut(true);
    try {
      // False: the guest account could not be deleted (the store showed why); the warning stays.
      if (await store.logoutGuest()) setGuestWarningOpen(false);
    } catch (err) {
      fail(err);
    } finally {
      setIsLoggingOut(false);
    }
  };

  return {
    start,
    isLoggingOut,
    confirmOpen,
    guestWarningOpen,
    closeConfirm: () => setConfirmOpen(false),
    closeGuestWarning: () => setGuestWarningOpen(false),
    confirmLogout,
    guestLogoutAnyway,
  };
}

export type LogoutFlow = ReturnType<typeof useLogoutFlow>;

/** Both log-out dialogs for a `useLogoutFlow`. */
export function LogoutDialogs({ flow, onSaveProgressFirst }: { flow: LogoutFlow; onSaveProgressFirst: () => void }) {
  return (
    <>
      <GuestLogoutWarningModal
        open={flow.guestWarningOpen}
        onClose={flow.closeGuestWarning}
        onSaveProgressFirst={onSaveProgressFirst}
        onLogoutAnyway={flow.guestLogoutAnyway}
        isLoggingOut={flow.isLoggingOut}
      />
      <LogoutConfirmModal
        open={flow.confirmOpen}
        onClose={flow.closeConfirm}
        onConfirm={flow.confirmLogout}
        isLoggingOut={flow.isLoggingOut}
      />
    </>
  );
}
