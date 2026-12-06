/**
 * The one stack of open modals (Dialog and the full-screen celebration overlays) and the one page
 * scroll lock they share. Only the top-most modal handles keys, and the page stays locked until the
 * last modal closes, whatever order they close in.
 */
const stack: symbol[] = [];
let lockCount = 0;
let previousOverflow = '';

/** Adds a modal on top and locks page scroll; the returned function removes it and unlocks. */
export function openModalLayer(id: symbol): () => void {
  stack.push(id);
  if (lockCount === 0) {
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  lockCount++;
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    const idx = stack.indexOf(id);
    if (idx !== -1) stack.splice(idx, 1);
    lockCount--;
    if (lockCount === 0) document.body.style.overflow = previousOverflow;
  };
}

/** True when this modal is the top-most open one (the one that handles keys). */
export function isTopModalLayer(id: symbol): boolean {
  return stack[stack.length - 1] === id;
}
