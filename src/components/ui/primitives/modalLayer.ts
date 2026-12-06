/**
 * The one stack of open modals (Dialog and the full-screen celebration overlays) and the one page
 * scroll lock they share. Only the top-most modal handles keys, and the page stays locked until the
 * last modal closes, whatever order they close in.
 */
interface Layer {
  id: symbol;
  /** Where focus goes when this layer closes on top. */
  restoreTo: HTMLElement | null;
  /** The layer's own element, read at close time. */
  getRoot: () => HTMLElement | null;
}

const stack: Layer[] = [];
let lockCount = 0;
let previousOverflow = '';

/**
 * Adds a modal on top and locks page scroll. `restoreTo` is the element focused before it opened.
 * The returned function removes it, unlocks, and returns the element to focus now: the layer's own
 * `restoreTo` when it was on top, else null. A layer closing under another hands its `restoreTo` to
 * the layer just above only when that layer's own target sits inside the closing layer.
 */
export function openModalLayer(
  id: symbol,
  restoreTo: HTMLElement | null = null,
  getRoot: () => HTMLElement | null = () => null,
): () => HTMLElement | null {
  stack.push({ id, restoreTo, getRoot });
  if (lockCount === 0) {
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  lockCount++;
  let closed = false;
  return () => {
    if (closed) return null;
    closed = true;
    const idx = stack.findIndex((layer) => layer.id === id);
    let focusNow: HTMLElement | null = null;
    if (idx !== -1) {
      const [layer] = stack.splice(idx, 1);
      if (idx === stack.length) focusNow = layer.restoreTo;
      else {
        const above = stack[idx];
        const root = layer.getRoot();
        if (above.restoreTo && root?.contains(above.restoreTo)) above.restoreTo = layer.restoreTo;
      }
    }
    lockCount--;
    if (lockCount === 0) document.body.style.overflow = previousOverflow;
    return focusNow?.isConnected ? focusNow : null;
  };
}

/** True when this modal is the top-most open one (the one that handles keys). */
export function isTopModalLayer(id: symbol): boolean {
  return stack[stack.length - 1]?.id === id;
}
