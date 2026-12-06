import { useEffect, useRef, useState, type RefObject } from 'react';
import { isTopModalLayer, openModalLayer } from './primitives/modalLayer';

/** Length of the `.rankup-exit` fade (index.css). */
const EXIT_MS = 260;

/**
 * Dialog behaviour shared by the full-screen celebration overlays (RankUpCelebration,
 * LeagueResultsOverlay). The overlay joins Dialog's modal stack and shared scroll lock, so a dialog
 * under it ignores keys and closing that dialog never unlocks the page while the overlay is up.
 * Focus is held inside (Tab cycles the enabled buttons, the overlay itself when none is enabled
 * yet); Tab and Esc stop at the overlay, so no modal under it (a dialog, the notification panel,
 * the zone sheet) moves focus back behind it. Focus goes back where it was when the overlay leaves, if it was the top layer then. `close` plays the exit fade first (none under reduced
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
    const layerId = Symbol();
    const closeLayer = openModalLayer(layerId);
    rootRef.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      // A dialog opened over the overlay handles its own keys.
      if (!isTopModalLayer(layerId)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeRef.current();
      } else if (event.key === 'Tab') {
        event.preventDefault();
        event.stopImmediatePropagation();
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
      // Restore focus only when the overlay was the top layer, so a dialog above it keeps focus.
      const wasTop = isTopModalLayer(layerId);
      closeLayer();
      if (wasTop && previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
    // Once per overlay: it reads the latest close through closeRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { exiting, close };
}
