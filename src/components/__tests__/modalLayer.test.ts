// The shared modal stack and scroll lock (ui/primitives/modalLayer.ts), used by Dialog and the
// celebration overlays (M1, final audit 2026-12-06):
//   - the last opened modal is the top one (only it handles keys);
//   - the page stays locked until the last modal closes, in any closing order, so a dialog closed
//     under a rank-up overlay never unlocks the page while the overlay is up;
//   - after the last close the page gets back the overflow it had before; closing twice is a no-op.
import '../../lib/__tests__/harness/dom';
import { isTopModalLayer, openModalLayer } from '../ui/primitives/modalLayer';

function assert(condition: unknown, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const body = document.body as unknown as { style: Record<string, string> };
if (!body.style) body.style = {};
body.style.overflow = 'auto';

const dialog = Symbol('dialog');
const overlay = Symbol('overlay');
const closeDialog = openModalLayer(dialog);
assert(isTopModalLayer(dialog), 'a lone dialog is on top');
assert(body.style.overflow === 'hidden', 'opening locks the page');
const closeOverlay = openModalLayer(overlay);
assert(isTopModalLayer(overlay) && !isTopModalLayer(dialog), 'the overlay opened over the dialog is on top');

closeDialog();
assert(body.style.overflow === 'hidden', 'closing the dialog under the overlay keeps the page locked');
assert(isTopModalLayer(overlay), 'the overlay stays on top');
closeDialog();
assert(body.style.overflow === 'hidden', 'a second close of the same dialog changes nothing');

closeOverlay();
assert(body.style.overflow === 'auto', 'the last close gives the page back its own overflow');
assert(!isTopModalLayer(overlay), 'nothing is on top once all are closed');

// The usual order (overlay first, then the dialog under it) ends the same way.
const closeA = openModalLayer(dialog);
const closeB = openModalLayer(overlay);
closeB();
assert(isTopModalLayer(dialog) && body.style.overflow === 'hidden', 'dialog back on top, page still locked');
closeA();
assert(body.style.overflow === 'auto', 'page unlocked after both');


// A lower layer closing under an upper one hands over its focus target only when the upper
// layer's own target sits inside the closing layer; an unrelated target is kept.
{
  const inside = { isConnected: true } as unknown as HTMLElement;
  const elsewhere = { isConnected: true } as unknown as HTMLElement;
  const opener = { isConnected: true } as unknown as HTMLElement;
  const lowerRoot = { contains: (el: unknown) => el === inside } as unknown as HTMLElement;
  const closeLower = openModalLayer(Symbol('lower'), opener, () => lowerRoot);
  const closeUpper = openModalLayer(Symbol('upper'), inside);
  assert(closeLower() === null, 'a lower layer closing under another focuses nothing');
  assert(closeUpper() === opener, 'the upper layer takes over the lower layer\'s opener');
  const closeLower2 = openModalLayer(Symbol('lower'), opener, () => lowerRoot);
  const closeUpper2 = openModalLayer(Symbol('upper'), elsewhere);
  closeLower2();
  assert(closeUpper2() === elsewhere, 'an upper target outside the closed layer is kept');
}

console.log('modalLayer: all passed');
