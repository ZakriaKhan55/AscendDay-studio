// The data-loss prompt's Cancel and Save act on the state on screen now, not on the snapshot taken
// when the guard fired. Audit knowledge/full-audit-2026-12-05/lib-core.md M3: putting the whole
// snapshot back turned rows pulled while the prompt was open into older copies, which the next save
// uploaded as edits over the other device's newer rows.
//   G1 Cancel: the dropped items come back (tombstones lifted); a row pulled newer meanwhile and a
//      row new from a pull stay; a row the server deleted meanwhile (not part of the drop) stays gone.
//   G2 Save: the dropped items go (with the drop's tombstones); the pulled rows stay.
//   G3 nothing dropped: Cancel returns the state on screen as it is.
import { DEFAULT_STATE, type AppState } from '@/types';
import { applyConfirmedDrop, restoreDroppedItems } from '../store/stateMerger';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}
const T1 = ['2026', '11', '01'].join('-') + 'T00:00:00.000Z';
const T2 = ['2026', '11', '02'].join('-') + 'T00:00:00.000Z';
function journal(id: string, content = id, updatedAt = T1) {
  return { id, content, createdAt: T1, updatedAt } as unknown as AppState['journalEntries'][number];
}
const state = (overrides: Partial<AppState>): AppState => ({ ...DEFAULT_STATE, ...overrides }) as AppState;
const view = (s: AppState) =>
  (s.journalEntries || []).map((j) => `${j.id}:${(j as unknown as { content: string }).content}`).sort().join(',');

// Snapshot when the guard fired: a..f kept; the drop lost b, c, d (tombstoned in `dropping`).
const kept = state({ journalEntries: ['a', 'b', 'c', 'd', 'f'].map((id) => journal(id)) });
const dropping = state({ journalEntries: [journal('a'), journal('f')], deletedEntityIds: ['b', 'c', 'd'] });
// On screen now: a pulled newer from another device, e new from a pull, f deleted on the server.
const onScreen = state({ journalEntries: [journal('a', 'a-newer', T2), journal('e')] });

// G1
const cancelled = restoreDroppedItems(onScreen, kept, dropping);
assert(view(cancelled) === 'a:a-newer,b:b,c:c,d:d,e:e', `G1: dropped items back, pulled rows kept (got ${view(cancelled)})`);
assert(!(cancelled.deletedEntityIds || []).some((id) => ['b', 'c', 'd'].includes(id)), 'G1: no tombstone left for the items brought back');
console.log('  ok  G1 Cancel restores only the dropped items onto the state on screen');

// G2
const confirmed = applyConfirmedDrop(state({ ...onScreen, journalEntries: [...onScreen.journalEntries, journal('b')] }), kept, dropping);
assert(view(confirmed) === 'a:a-newer,e:e', `G2: dropped items gone, pulled rows kept (got ${view(confirmed)})`);
assert(['b', 'c', 'd'].every((id) => (confirmed.deletedEntityIds || []).includes(id)), 'G2: the drop\'s tombstones kept');
console.log('  ok  G2 Save removes only the dropped items from the state on screen');

// G3
assert(restoreDroppedItems(onScreen, kept, kept) === onScreen, 'G3: nothing dropped, same state');
console.log('  ok  G3 nothing dropped leaves the state as it is');
