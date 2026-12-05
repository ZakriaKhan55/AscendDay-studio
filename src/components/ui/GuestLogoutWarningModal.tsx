import { AlertTriangle, LogOut } from 'lucide-react';
import { Dialog } from './primitives';
import { AscendLoadingIndicator } from './AscendLoadingIndicator';
import { usePendingGuestEmail } from '@/lib/auth/usePendingGuestEmail';

interface GuestLogoutWarningModalProps {
  open: boolean;
  onClose: () => void;
  onSaveProgressFirst: () => void;
  onLogoutAnyway: () => Promise<void> | void;
  isLoggingOut?: boolean;
}

export function GuestLogoutWarningModal({
  open,
  onClose,
  onSaveProgressFirst,
  onLogoutAnyway,
  isLoggingOut = false,
}: GuestLogoutWarningModalProps) {
  // "Save progress" sent a link that is not opened yet: logging out deletes this guest account, so
  // the link would save nothing afterwards.
  // No early return when closed: the Dialog stays mounted for its exit and keeps the last text.
  const pendingEmail = usePendingGuestEmail(open);

  return (
    <Dialog open={open} onClose={onClose} title="Before you log out" maxWidth="max-w-md" preventClose={isLoggingOut}>
      <div className="space-y-4">
        <div className="rounded-xl border border-warning/30 bg-warning/5 p-4 flex gap-3">
          <AlertTriangle size={18} className="text-warning-text shrink-0 mt-0.5" />
          <div className="space-y-1">
            <h3 className="text-base font-semibold leading-tight text-warning-text">Your guest progress will be lost</h3>
            <p className="text-xs text-content-tertiary leading-relaxed">
              {pendingEmail
                ? `You haven’t opened the link sent to ${pendingEmail} yet. Logging out now erases your habits, points, and league rank for good, and the link won’t save them afterwards. Open the link first.`
                : 'Logging out as a guest erases your habits, points, and league rank for good. Create an account first to keep them.'}
            </p>
          </div>
        </div>

        <div className="space-y-2 pt-1">
          <button
            type="button"
            disabled={isLoggingOut}
            onClick={() => {
              onClose();
              if (!pendingEmail) onSaveProgressFirst();
            }}
            className="btn-primary w-full min-h-11"
          >
            <span>{pendingEmail ? 'Stay logged in' : 'Create an account first'}</span>
          </button>

          <button
            type="button"
            disabled={isLoggingOut}
            onClick={async () => {
              await onLogoutAnyway();
            }}
            className="btn-danger w-full min-h-11"
          >
            {isLoggingOut ? (
              <>
                <AscendLoadingIndicator size="sm" />
                <span>Logging out…</span>
              </>
            ) : (
              <>
                <LogOut size={15} />
                <span>Log out and lose progress</span>
              </>
            )}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
