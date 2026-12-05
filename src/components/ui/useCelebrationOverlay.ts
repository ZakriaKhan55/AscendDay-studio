import { useEffect, useRef, useState, type RefObject } from 'react';

/** Length of the `.rankup-exit` fade (index.css). */
const EXIT_MS = 260;

/**
 * Dialog behaviour shared by the full-screen celebration overlays (RankUpCelebration,
 * LeagueResultsOverlay): page scroll locked, focus held inside (Tab cycles the enabled buttons, the
 * overlay itself when none is enabled yet), Esc closes before any dialog under it, and focus goes
 * back where it was when the overlay leaves. `close` plays the exit fade first (none under reduced
 * motion); the fade's timer is dropped if the overlay unmounts during it.
 */
export function useCelebrationOverlay(rootRef: RefObject<HTMLElement>, onClose: () => void, reduced: boolean) {
  const [exiting, setExiting] = useState(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const exitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const close = () => {
    if (exiting) return;
    if (reduced) return onCloseRef.current();
    setExiting(true);
    exitTimer.current = setTimeout(() => onCloseRef.current(), EXIT_MS);
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    rootRef.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeRef.current();
      } else if (event.key === 'Tab') {
        event.preventDefault();
        const buttons = Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
        if (!buttons.length) return rootRef.current?.focus();
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
        // From the overlay itself (no button focused yet) Tab goes to the first button, Shift+Tab to the last.
        if (at === -1) return buttons[event.shiftKey ? buttons.length - 1 : 0].focus();
        const step = event.shiftKey ? -1 : 1;
        buttons[(at + step + buttons.length) % buttons.length].focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (exitTimer.current) clearTimeout(exitTimer.current);
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
    // Once per overlay: it reads the latest close through closeRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { exiting, close };
}
