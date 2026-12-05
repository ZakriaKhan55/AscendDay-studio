// The data-loss guard counts every synced module whose rows a save can delete (ARCHITECTURE_MAP §5).
// Audit knowledge/full-audit-2026-12-05/lib-core.md L8: recovery check-ins (removals mirrored to the
// server) were not counted. List orders and the time tracker stay out on purpose (dataWeight.ts).
import { DEFAULT_STATE, type AppState } from '@/types';
import { computeStateDataWeight, isGuardedKey } from '../store/dataWeight';
import { SYNCED_COLLECTIONS } from '../sync/syncedCollections';

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`);
}

const checkins = [{ id: 'd1' }, { id: 'd2' }] as unknown as AppState['recoveryCheckins'];
const weight = computeStateDataWeight({ ...DEFAULT_STATE, recoveryCheckins: checkins } as AppState);
assert(weight.itemCount === 2 && weight.arrayBreakdown.recoveryCheckins === 2, 'recovery check-ins counted');
assert(isGuardedKey('recoveryCheckins'), 'recovery check-ins guarded');

// Every collection that mirrors removals (a missing item deletes its row) is guarded, unless the
// server owns every row (the points ledger: the app never deletes one).
const mirrored = SYNCED_COLLECTIONS.filter((c) => c.mirrorRemovals && c.serverOwnedId?.('x') !== true);
for (const c of mirrored) assert(isGuardedKey(c.stateKey), `${c.stateKey} mirrors removals and is guarded`);
assert(!isGuardedKey('listOrders') && !isGuardedKey('timeTracker'), 'list orders and time tracker left out on purpose');
console.log(`  ok  guard keys cover the ${mirrored.length} collection(s) that mirror removals`);
