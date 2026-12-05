import type { AppState } from '../../types';
import { trustedNow, trustedNowMs } from '../time/clock';
import { supabase } from '../auth/supabase';
import {
  DELETED,
  acceptServerRows,
  clearRefusedRows,
  cursorKey,
  dropOpsForPurgedRows,
  hashRow,
  knownHashes,
  lastFullPullKey,
  pendingOpIds,
  refusedRowIds,
} from './outbox';
import { setTabSyncedHashes, tabSyncedHashes, type Baseline } from './tabVersions';
import { editTimeOf, type EditTimes } from './editTimes';
import { SYNCED_COLLECTIONS, itemsOf, rowIdOf, syncKeyOf, withItems, type SyncedCollection } from './syncedCollections';

/**
 * Relational sync, read side (DB normalization S3). Server rows are MERGED into
 * the state collection by id, never replace it: a local item the server lacks
 * stays (the outbox uploads it), a row with a pending local op is skipped, and a
 * soft-deleted row removes the local item. A local edit not yet in the outbox
 * (debounced save, offline) is kept over another device's row and uploaded next.
 */

export interface RemoteChange {
  key: string;
  id: string;
  /** null = the row is soft-deleted on the server. */
  item: { id: string } | null;
  /** The baseline already holds this exact row: add it only if the state lacks it, never overwrite a local copy. */
  missingOnly?: boolean;
  /** Baseline hash before this row was accepted: a local item matching neither it nor the row is an unsent edit. */
  baseHash?: string;
  /** Full pull only: every live server-owned id, so local copies the server never wrote are dropped. */
  serverOwnedLive?: string[];
  /**
   * With serverOwnedLive: the list covers only ids of this local day (`<prefix>_<day>`, see
   * pullTodayLedger), so only those local copies can be dropped; every other id is left alone.
   */
  scopeDay?: string;
  /** A local op for this row is still waiting to be sent (only collections that merge conflicts get these rows). */
  pending?: boolean;
  /**
   * This tab's version of the row (tabSyncedHashes) when it has one. A local copy still equal to it
   * is unchanged here, so the server row replaces it even where the shared baseline already held
   * that row (another tab pulled it); on a delete (`item` null) it limits the removal to that copy.
   */
  tabHash?: string;
}

/** Re-reads rows this close to the cursor, so a late-committing write is not skipped. */
const CURSOR_OVERLAP_MS = 60_000;

/**
 * The server removes soft-deleted rows this many days after their delete
 * (ascend_purge_soft_deleted_rows; keep the two values equal). A device whose last full pull
 * is older than that may have missed a delete whose row is now gone.
 */
const PURGE_AFTER_DAYS = 30;

/** True when this device has not read every table for close to the purge window. */
function missedPurgedDeletes(userId: string): boolean {
  const last = Date.parse(localStorage.getItem(lastFullPullKey(userId)) || '');
  // No record yet: the device predates the purge, which only removes deletes older than
  // 30 days, so it has synced since every delete it could have missed.
  if (!last) return false;
  return trustedNowMs() - last > (PURGE_AFTER_DAYS - 1) * 24 * 60 * 60 * 1000;
}

/**
 * Server rows -> state changes. Rows the device already holds produce nothing.
 * full: rows the baseline already knows still come back as missingOnly, because the
 * state can boot without them now that the blob no longer carries synced collections (S4).
 */
export function prepareRemoteRows(
  userId: string,
  collection: SyncedCollection,
  rows: Array<Record<string, unknown>>,
  full = false,
  stale = false,
  held?: HeldPull
): RemoteChange[] {
  const pending = pendingOpIds(userId, collection.table);
  const key = syncKeyOf(collection);
  const known = knownHashes(userId, key);
  const tab = tabSyncedHashes(userId)[key] || {};
  const hashes: Record<string, string | null> = {};
  const changes: RemoteChange[] = [];

  for (const row of rows) {
    const id = typeof row.id === 'string' ? row.id : '';
    // A row with a pending local op is skipped, unless the collection merges the two (time tracker
    // days): then the merge replaces the pending op, so neither side's edits are lost.
    const isPending = Boolean(id) && pending.has(id);
    if (!id || (isPending && !collection.mergeConflict)) continue;
    if (row.deleted_at) {
      // A delete this device already applied: a local copy is a re-award or restore
      // not yet saved (the diff runs after the debounced save) and must not be removed.
      // Unless this tab never saw the delete (another tab applied it): its copy, while unchanged, goes.
      if (collection.revivable && known[id] === DELETED) {
        if (tab[id] !== undefined && tab[id] !== DELETED) changes.push({ key, id, item: null, tabHash: tab[id] });
        continue;
      }
      hashes[id] = null;
      changes.push({ key, id, item: null });
      continue;
    }
    const item = collection.fromRow(row) as { id: string };
    const hash = hashRow(collection.toRow(item as never));
    const tabHash = id in tab ? { tabHash: tab[id] } : {};
    if (known[id] === hash && !isPending) {
      // Another tab of this browser already took this row into the shared baseline: this tab still
      // needs it when its own version is older.
      const behind = id in tab && tab[id] !== hash;
      if (full || behind) changes.push({ key, id, item, missingOnly: true, ...(behind ? tabHash : {}) });
      continue;
    }
    hashes[id] = hash;
    changes.push({ key, id, item, baseHash: known[id], ...tabHash, ...(isPending ? { pending: true } : {}) });
  }

  // stale (full pull only): a row this device once synced that the server no longer has was
  // purged after a delete this device never saw, so its local copy goes too. Only ids the
  // baseline holds as synced count, so an item that never reached the server is kept.
  // A waiting op for such a row is dropped first when it edits the purged row (a revivable table
  // may bring a deleted row back, so its ops are kept); a new row's first upload is kept.
  if (full && stale) {
    const present = new Set(rows.map((row) => String(row.id)));
    const waitingGone: string[] = [];
    for (const [id, hash] of Object.entries(known)) {
      if (hash === DELETED || present.has(id) || collection.serverOwnedId?.(id)) continue;
      if (pending.has(id)) {
        if (!collection.revivable) waitingGone.push(id);
        continue;
      }
      hashes[id] = null;
      changes.push({ key, id, item: null });
    }
    for (const id of dropOpsForPurgedRows(userId, collection.table, waitingGone)) {
      hashes[id] = null;
      changes.push({ key, id, item: null });
    }
  }

  if (Object.keys(hashes).length > 0) {
    if (held) {
      // Kept back with the baseline hash each row had here, so the commit only writes rows no other
      // pull has moved since (commitHeldPull).
      const forKey = (held.rows[key] = held.rows[key] || {});
      for (const [id, hash] of Object.entries(hashes)) forKey[id] = [known[id], hash];
    } else {
      acceptServerRows(userId, key, hashes);
    }
  }
  if (full && collection.serverOwnedId) {
    const live = rows
      .filter((row) => !row.deleted_at && typeof row.id === 'string' && collection.serverOwnedId!(row.id))
      .map((row) => String(row.id));
    changes.push({ key, id: '', item: null, serverOwnedLive: live });
  }
  return changes;
}

/**
 * The local copy changed since the last sync and the change has not reached the outbox yet.
 * It is kept: the baseline now holds the server hash, so the next save uploads it as a local
 * edit (updatedAt = now). Without a baseline (or a known delete) the server row wins.
 * A copy equal to the shared baseline before this pull was synced, so it is never an edit, even
 * when this tab's stored version lags behind it (a cold boot from a cache whose versions were
 * stored before its last save's diff).
 */
function isUnsentEdit(collection: SyncedCollection, local: unknown, change: RemoteChange): boolean {
  const base = baseOf(change);
  if (!base || !change.item || collection.serverOwnedId?.(change.id)) return false;
  const localHash = hashRow(collection.toRow(local as never));
  return localHash !== base && !isSyncedCopy(localHash, change) && localHash !== hashRow(collection.toRow(change.item as never));
}

/** The local copy equals the shared baseline as it stood before this pull: it reached the server. */
function isSyncedCopy(localHash: string, change: RemoteChange): boolean {
  return change.baseHash !== undefined && localHash === change.baseHash;
}

/**
 * The version the local copy is compared with to tell an edit made here: this tab's own version
 * when it has one (another tab may have moved the shared baseline past it), else the baseline.
 */
function baseOf(change: RemoteChange): string | undefined {
  return change.tabHash !== undefined ? change.tabHash : change.baseHash;
}

/**
 * The server row for an item the device holds, for a collection that merges conflicts (time
 * tracker days). A local copy with its own unsent or pending change is merged with the row (the
 * result is uploaded when it differs from the row); an unchanged local copy (equal to this tab's
 * version or to the shared baseline) takes the row. With no
 * baseline, only a copy edited on this device since the merge model (it has an edit stamp) is merged.
 */
function mergedRemoteItem(collection: SyncedCollection, local: unknown, change: RemoteChange): unknown {
  const localHash = hashRow(collection.toRow(local as never));
  const remoteHash = hashRow(collection.toRow(change.item as never));
  if (localHash === remoteHash) return local;
  const edited = Boolean(collection.editTimestamp?.(local as never));
  const base = baseOf(change);
  const conflict = change.pending || (base ? localHash !== base && !isSyncedCopy(localHash, change) : edited);
  if (!conflict) return change.item;
  return collection.mergeConflict!(local as never, change.item as never, trustedNow().toISOString(), Boolean(change.pending));
}

/**
 * A live row event for a collection that drops older events, older than the copy this device holds
 * (the item's own updatedAt): a late echo of an earlier write, such as the details save's echo
 * arriving after the finish was already saved. The server keeps the newer row, so the event is not
 * taken (and its hash not accepted); a pull still reads the row as it stands. A delete is never
 * dropped (its updated_at is the delete time, not the item's).
 */
export function isOlderRowEvent(collection: SyncedCollection, local: unknown, row: Record<string, unknown>): boolean {
  if (!collection.dropsOlderEvents || !local || row.deleted_at) return false;
  const localAt = (local as { updatedAt?: unknown }).updatedAt;
  const rowAt = (collection.fromRow(row) as { updatedAt?: unknown }).updatedAt;
  return typeof localAt === 'string' && typeof rowAt === 'string' && rowAt < localAt;
}

/**
 * Returns prev itself when nothing changes, so no save is triggered. With userId, also records the
 * rows the result now holds as this tab's versions (noteHeldRows); without it, pure.
 * With editTimes (an account load from the device cache): a cached copy of a row the baseline
 * already holds, that this tab has no version for, is only kept when this device recorded an edit of
 * exactly that content (isUnrecordedCopy); any other copy is an old one and the server row replaces it.
 */
export function applyRemoteChanges(prev: AppState, changes: RemoteChange[], userId?: string, editTimes?: EditTimes): AppState {
  const tombstones = new Set(prev.deletedEntityIds || []);
  const revived = new Set<string>();
  let next = prev;

  for (const collection of SYNCED_COLLECTIONS) {
    const key = syncKeyOf(collection);
    const forKey = changes.filter((c) => c.key === key);
    if (forKey.length === 0) continue;

    // Read from `next`: the time tracker's three collections share one state object.
    const current = itemsOf(collection, next);
    let items = current;
    for (const change of forKey) {
      if (change.serverOwnedLive) {
        const live = new Set(change.serverOwnedLive);
        const owned = collection.serverOwnedId;
        const inScope = (id: string) => change.scopeDay === undefined || isDayRowId(id, change.scopeDay);
        const kept = items.filter((item) => {
          const id = rowIdOf(collection, item);
          return !owned?.(id) || !inScope(id) || live.has(id);
        });
        if (kept.length !== items.length) items = kept;
        continue;
      }
      const index = items.findIndex((item) => rowIdOf(collection, item) === change.id);
      if (change.item === null) {
        const untouched = change.tabHash === undefined || (index !== -1 && hashOf(collection, items[index]) === change.tabHash);
        if (index !== -1 && untouched) items = items.filter((_, i) => i !== index);
      } else if (!tombstones.has(change.id) || collection.revivable) {
        // A revivable table only keeps a row alive over a delete when the revival is newer
        // (and a delete still in the outbox never gets here), so another device's re-award or
        // restore wins over this device's tombstone. Tombstones no longer sync between devices.
        if (tombstones.has(change.id)) revived.add(change.id);
        if (index === -1) items = [change.item, ...items];
        else if (!change.missingOnly && collection.mergeConflict) {
          const next = mergedRemoteItem(collection, items[index], change) as { id?: string };
          if (next !== items[index]) items = items.map((item, i) => (i === index ? next : item));
        } else if (!change.missingOnly && !isUnsentEdit(collection, items[index], change)) {
          items = items.map((item, i) => (i === index ? change.item! : item));
        } else if (change.missingOnly && change.tabHash !== undefined && isBehindCopy(collection, items[index], change)) {
          items = items.map((item, i) => (i === index ? change.item! : item));
        } else if (change.missingOnly && change.tabHash === undefined && editTimes && isUnrecordedCopy(collection, items[index], change, editTimes)) {
          items = items.map((item, i) => (i === index ? change.item! : item));
        }
      }
    }
    if (items !== current) next = withItems(collection, next, items);
  }

  if (revived.size > 0) {
    next = { ...next, deletedEntityIds: (next.deletedEntityIds || []).filter((id) => !revived.has(id)) };
  }
  if (userId) noteHeldRows(userId, next, changes);
  return next;
}

const hashOf = (collection: SyncedCollection, item: unknown): string => hashRow(collection.toRow(item as never));

/**
 * A point row of one local day: every day module's id ends with `_<YYYY-MM-DD>` (habit_award,
 * bad_habit_resist/occurred, workout/skill/focus/journal/reading_award, time_tracker, recovery_day).
 * Weekly (`_<YYYY>-W<nn>`), lesson (`_s<n>`) and book bonus ids never do.
 */
export function isDayRowId(id: string, day: string): boolean {
  return id.endsWith(`_${day}`);
}

/** A local copy still at this tab's older version of a row the baseline already holds newer. */
function isBehindCopy(collection: SyncedCollection, local: unknown, change: RemoteChange): boolean {
  const localHash = hashOf(collection, local);
  if (localHash === hashOf(collection, change.item)) return false;
  // The server's own rows always take its copy (isUnsentEdit never keeps one either).
  return localHash === change.tabHash || collection.serverOwnedId?.(change.id) === true;
}

/**
 * A local copy of a row the baseline already holds (missingOnly, no tab version) that differs from it
 * and has no edit recorded on this device: an old cached copy, not an unsent edit. Every state the tab
 * shows is scanned for edits before it is cached (noteEditTimes), so a real unsent edit has its edit
 * time; collections with their own edit stamp (time tracker days) are judged by that stamp, and the
 * server's own rows always take its copy.
 */
function isUnrecordedCopy(collection: SyncedCollection, local: unknown, change: RemoteChange, editTimes: EditTimes): boolean {
  if (collection.serverOwnedId?.(change.id)) return true;
  const localHash = hashOf(collection, local);
  if (localHash === hashOf(collection, change.item)) return false;
  if (collection.editTimestamp) return !collection.editTimestamp(local as never);
  return editTimeOf(editTimes, syncKeyOf(collection), change.id, localHash) === undefined;
}

/**
 * Records, as this tab's versions, the pulled rows its state now holds exactly (and deletes it
 * applied), so its next save compares them with what it really has. Safe to run twice.
 */
export function noteHeldRows(userId: string, state: AppState, changes: RemoteChange[]): void {
  const current = tabSyncedHashes(userId);
  let hashes: Baseline | null = null;
  for (const collection of SYNCED_COLLECTIONS) {
    const key = syncKeyOf(collection);
    const forKey = changes.filter((c) => c.key === key && c.id);
    if (forKey.length === 0) continue;
    const held = new Map(itemsOf(collection, state).map((item) => [rowIdOf(collection, item), item]));
    const tab = { ...(current[key] || {}) };
    for (const change of forKey) {
      const local = held.get(change.id);
      if (change.item === null) {
        if (!local) tab[change.id] = DELETED;
      } else if (local) {
        const hash = hashOf(collection, change.item);
        if (hashOf(collection, local) === hash) tab[change.id] = hash;
      }
    }
    hashes = { ...(hashes || current), [key]: tab };
  }
  if (hashes) setTabSyncedHashes(userId, hashes);
}

/**
 * A state another tab of this browser broadcast, made safe to show here. A row the sender still
 * held unchanged at an older version than the shared baseline (it saved before its pull caught up)
 * keeps this tab's copy (the baseline's row, or an edit made here); a synced row the sender never
 * had is kept from this tab, and so is an item made here that never reached the server (the sender
 * never had it and did not delete it); a row the sender holds that the baseline knows deleted is
 * dropped when this tab dropped it. Everything else is the sender's, as sent, and a copy equal to the
 * baseline takes the baseline's version (the sender's can lag its own last save). Returns the state to show and this
 * tab's versions for it. Without the sender's versions (an older app version) the state is taken
 * as sent and this tab's versions are cleared, so every difference counts as an edit, as before.
 */
export function adoptTabState(
  incoming: AppState,
  incomingHashes: Baseline | undefined,
  current: AppState,
  baseline: Baseline,
  currentHashes: Baseline = {}
): { state: AppState; tabHashes: Baseline } {
  if (!incomingHashes) return { state: incoming, tabHashes: {} };
  const tombstones = new Set(incoming.deletedEntityIds || []);
  let next = incoming;
  const tabHashes: Baseline = { ...incomingHashes };

  for (const collection of SYNCED_COLLECTIONS) {
    const key = syncKeyOf(collection);
    const sent = incomingHashes[key] || {};
    const known = baseline[key] || {};
    const mine = currentHashes[key] || {};
    const tab = { ...sent };
    const ours = new Map(itemsOf(collection, current).map((item) => [rowIdOf(collection, item), item]));
    const fresh = (id: string) => {
      const item = ours.get(id);
      return item !== undefined && known[id] !== undefined && known[id] !== DELETED && hashOf(collection, item) === known[id];
    };
    const incomingItems = itemsOf(collection, next);
    const seen = new Set<string>();
    let changed = false;
    const items: unknown[] = [];
    for (const item of incomingItems) {
      const id = rowIdOf(collection, item);
      seen.add(id);
      const behind = id in sent && sent[id] === hashOf(collection, item) && known[id] !== undefined && known[id] !== sent[id];
      if (behind && ours.has(id)) {
        items.push(ours.get(id));
        if (fresh(id)) tab[id] = known[id];
        else if (id in mine) tab[id] = mine[id];
        else delete tab[id];
        changed = true;
      } else if (behind && known[id] === DELETED && !ours.has(id)) {
        tab[id] = DELETED;
        changed = true;
      } else {
        items.push(item);
        // The sender's version can predate its own last save (it is updated by the next diff): a
        // copy equal to the shared baseline is in step with it, whatever version came with it.
        if (known[id] !== undefined && known[id] !== DELETED && hashOf(collection, item) === known[id]) tab[id] = known[id];
      }
    }
    for (const [id, item] of ours) {
      if (seen.has(id) || id in sent || tombstones.has(id)) continue;
      if (fresh(id)) {
        items.push(item);
        tab[id] = known[id];
        changed = true;
      } else if (known[id] === undefined && !collection.serverOwnedId?.(id)) {
        // An item made here that never reached the server (its save is still pending) and that the
        // sender never had: kept, so the save uploads it and it does not vanish from this tab.
        items.push(item);
        changed = true;
      }
    }
    if (changed) next = withItems(collection, next, items);
    tabHashes[key] = tab;
  }
  return { state: next, tabHashes };
}

/**
 * Another tab's row versions after its save (SYNC_VERSIONS_EVENT), taken for the rows this tab holds
 * with exactly that content: the copy is in step with what that tab synced, so it is never sent again
 * as an edit here. Rows held with other content keep this tab's own version. Returns `mine` itself
 * when nothing changes.
 */
export function takePeerVersions(current: AppState, mine: Baseline, peer: Baseline): Baseline {
  let next: Baseline | null = null;
  for (const collection of SYNCED_COLLECTIONS) {
    const key = syncKeyOf(collection);
    const theirs = peer[key];
    if (!theirs) continue;
    let tab: Record<string, string> | null = null;
    for (const item of itemsOf(collection, current)) {
      const id = rowIdOf(collection, item);
      const hash = theirs[id];
      if (!id || hash === undefined || hash === DELETED || mine[key]?.[id] === hash) continue;
      if (hashOf(collection, item) !== hash) continue;
      tab = tab || { ...(mine[key] || {}) };
      tab[id] = hash;
    }
    if (tab) next = { ...(next || mine), [key]: tab };
  }
  return next || mine;
}

/**
 * The API returns at most PAGE_SIZE rows per request, so larger tables are read page by page, each
 * page after the last id of the one before (keyset). Offset pages skipped a row whenever a row on an
 * earlier page was hard-deleted between two reads (the purge job), and a stale full pull then took
 * that live row for a purged one.
 */
const PAGE_SIZE = 1000;

/** Every row of the user's table (changed since `since` when given); null when a read fails. */
async function fetchRows(
  table: string,
  userId: string,
  since: string | null
): Promise<Array<Record<string, unknown>> | null> {
  const rows: Array<Record<string, unknown>> = [];
  let afterId: string | null = null;
  for (;;) {
    let query = supabase.from(table).select('*').eq('user_id', userId);
    if (since) query = query.gt('server_updated_at', since);
    if (afterId !== null) query = query.gt('id', afterId);
    const { data, error } = await query.order('id').limit(PAGE_SIZE);
    if (error || !data) {
      console.error(`[SYNC PULL] ${table} failed, keeping local data:`, error?.message);
      return null;
    }
    rows.push(...data);
    if (data.length < PAGE_SIZE) return rows;
    afterId = String(data[data.length - 1].id);
  }
}

/** Ids whose row this tab holds at a different version than the shared baseline. */
function behindIds(userId: string, collection: SyncedCollection): string[] {
  const key = syncKeyOf(collection);
  const known = knownHashes(userId, key);
  const tab = tabSyncedHashes(userId)[key] || {};
  return Object.keys(tab).filter((id) => known[id] !== undefined && known[id] !== tab[id]);
}

const ID_CHUNK = 100;

/** The user's rows with these ids; null when a read fails. */
async function fetchRowsById(
  table: string,
  userId: string,
  ids: string[]
): Promise<Array<Record<string, unknown>> | null> {
  const rows: Array<Record<string, unknown>> = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const { data, error } = await supabase
      .from(table)
      .select('*')
      .eq('user_id', userId)
      .in('id', ids.slice(i, i + ID_CHUNK));
    if (error || !data) {
      console.error(`[SYNC PULL] ${table} catch-up failed, keeping local data:`, error?.message);
      return null;
    }
    rows.push(...data);
  }
  return rows;
}

/**
 * Today's ledger as the server holds it (ledgerSettle.ts): the point rows of `day`, live and deleted,
 * merged like a full pull (rows this device lacks come back) plus one change that drops this day's
 * local point rows the server does not hold live. Earlier days and weekly, lesson and book rows are
 * never touched. null when the read fails or another account is signed in: nothing changes then.
 */
export async function pullTodayLedger(userId: string, day: string): Promise<RemoteChange[] | null> {
  const { data } = await supabase.auth.getSession();
  if (data.session?.user.id !== userId) return null;
  const collection = SYNCED_COLLECTIONS.find((c) => c.table === 'point_entries');
  if (!collection) return null;
  try {
    // like '%<day>' (no '_' in the pattern: it is a LIKE wildcard); the exact suffix is checked below.
    const { data: rows, error } = await supabase.from('point_entries').select('*').eq('user_id', userId).like('id', `%${day}`);
    if (error || !rows) {
      console.error('[SYNC PULL] point_entries (today) failed, keeping local data:', error?.message);
      return null;
    }
    const dayRows = (rows as Array<Record<string, unknown>>).filter((row) => typeof row.id === 'string' && isDayRowId(row.id, day));
    return prepareRemoteRows(userId, collection, dayRows, true).map((change) =>
      change.serverOwnedLive ? { ...change, scopeDay: day } : change
    );
  } catch (err) {
    console.error('[SYNC PULL] point_entries (today) failed, keeping local data:', err);
    return null;
  }
}

export interface PullResult {
  changes: RemoteChange[];
  /** Every table answered (false: some kept their device copy this time). */
  everyTableRead: boolean;
  /** hold: what the pull would have written, for commitLoadedRows. */
  held?: HeldPull;
}

/**
 * A held pull's writes (pullSyncedRows `hold`): kept back until the state built from the pull is
 * applied, so a load thrown away (generation guard, timeout) leaves the shared baseline, the
 * cursors and this tab's versions as they were.
 */
export interface HeldPull {
  /** collection key -> id -> [baseline hash when pulled, server hash (null = deleted)]. */
  rows: Record<string, Record<string, [string | undefined, string | null]>>;
  /** table -> cursor to store. */
  cursors: Record<string, string>;
  /** Every table was read in full at this time (lastFullPullKey). */
  fullPullAt?: string;
}

/**
 * Writes a held pull's rows into the shared baseline, a row only while the baseline still holds what
 * it held when pulled (another tab's newer pull is never undone; this tab's version, noteHeldRows,
 * then tells its copy is not an edit), and stores its cursors. One table failing (storage full) does
 * not stop the others; its rows are read again next time.
 */
function commitHeldPull(userId: string, held: HeldPull): void {
  for (const [key, rows] of Object.entries(held.rows)) {
    try {
      const known = knownHashes(userId, key);
      const hashes: Record<string, string | null> = {};
      for (const [id, [before, hash]] of Object.entries(rows)) {
        if (known[id] === before) hashes[id] = hash;
      }
      if (Object.keys(hashes).length > 0) acceptServerRows(userId, key, hashes);
    } catch (err) {
      console.error(`[SYNC PULL] ${key} baseline not stored:`, err);
    }
  }
  for (const [table, cursor] of Object.entries(held.cursors)) {
    try {
      localStorage.setItem(cursorKey(userId, table), cursor);
    } catch {
      /* storage full: the cursor stays, so these rows are read again next time */
    }
  }
  if (held.fullPullAt) {
    try {
      localStorage.setItem(lastFullPullKey(userId), held.fullPullAt);
    } catch {
      /* storage full: the next full pull records it */
    }
  }
}

/**
 * An account load is applied: its held pull is written (commitHeldPull), the versions it ran on
 * become this tab's own, and the pulled rows `state` holds exactly are recorded as this tab's
 * versions (noteHeldRows). Call it only for the state that is shown, never for a load thrown away.
 */
export function commitLoadedRows(userId: string, pull: PullResult, state: AppState): void {
  if (pull.held) commitHeldPull(userId, pull.held);
  setTabSyncedHashes(userId, tabSyncedHashes(userId));
  noteHeldRows(userId, state, pull.changes);
}

/**
 * full: every row (app boot), so the device converges even if a delta was missed.
 * Otherwise only rows changed since the last pull (reconnect, tab focus).
 * hold (an account load): the baseline, cursor and full-pull writes are returned in `held` instead of
 * stored; commitLoadedRows stores them once the load's state is applied.
 */
export async function pullSyncedRows(userId: string, full: boolean, hold = false): Promise<PullResult> {
  const { data } = await supabase.auth.getSession();
  if (data.session?.user.id !== userId) return { changes: [], everyTableRead: false };

  const held: HeldPull | undefined = hold ? { rows: {}, cursors: {} } : undefined;
  const stale = full && missedPurgedDeletes(userId);
  let everyTableRead = true;
  const perTable = await Promise.all(
    SYNCED_COLLECTIONS.map(async (collection) => {
      try {
        const cursor = localStorage.getItem(cursorKey(userId, collection.table));
        const since = cursor && !full ? new Date(Date.parse(cursor) - CURSOR_OVERLAP_MS).toISOString() : null;
        // Rows the server refused to store from this device's upserts: their server copy did not
        // change, so it can sit behind the cursor. Read by id below (a full pull reads them anyway).
        const refused = refusedRowIds(userId, collection.table);
        const rows = await fetchRows(collection.table, userId, since);
        if (!rows) {
          everyTableRead = false;
          return [];
        }
        let refusedRead = true;
        // Rows another tab already pulled past this tab's version sit behind the shared cursor:
        // read them by id, so this tab catches up too.
        if (since) {
          const fetched = new Set(rows.map((row) => String(row.id)));
          const behind = Array.from(new Set([...behindIds(userId, collection), ...refused])).filter((id) => !fetched.has(id));
          const extra = behind.length > 0 ? await fetchRowsById(collection.table, userId, behind) : [];
          if (!extra) {
            everyTableRead = false;
            refusedRead = false;
          } else {
            rows.push(...extra);
          }
        }
        if (refusedRead) clearRefusedRows(userId, collection.table, refused);

        // Read before prepareRemoteRows, which skips the rows these ops are waiting to replace.
        const waiting = collection.mergeConflict ? new Set<string>() : pendingOpIds(userId, collection.table);
        const changes = prepareRemoteRows(userId, collection, rows, full, stale, held);
        let latest = rows.reduce<number>(
          (max, row) => Math.max(max, Date.parse(String(row.server_updated_at)) || 0),
          cursor ? Date.parse(cursor) : 0
        );
        // A skipped row stays ahead of the cursor: if the server then refuses the waiting op as older
        // (keep-newer returns no error), the next pull still reads the row instead of passing it.
        for (const row of rows) {
          const at = Date.parse(String(row.server_updated_at));
          if (at && waiting.has(String(row.id))) latest = Math.min(latest, at - 1);
        }
        if (latest > 0 && held) {
          held.cursors[collection.table] = new Date(latest).toISOString();
        } else if (latest > 0) {
          try {
            localStorage.setItem(cursorKey(userId, collection.table), new Date(latest).toISOString());
          } catch {
            // Storage full: the cursor stays, so these rows are read again next time. The changes
            // are still returned: the baseline already took them, and dropping them would hide the rows.
          }
        }
        return changes;
      } catch (err) {
        // A throw (device storage full while this table's baseline was written) must not reject the
        // whole pull and throw away every other table's changes. This table keeps its cursor.
        console.error(`[SYNC PULL] ${collection.table} failed, keeping local data:`, err);
        everyTableRead = false;
        return [];
      }
    })
  );
  if (full && everyTableRead && held) {
    held.fullPullAt = new Date(trustedNowMs()).toISOString();
  } else if (full && everyTableRead) {
    try {
      localStorage.setItem(lastFullPullKey(userId), new Date(trustedNowMs()).toISOString());
    } catch {
      /* storage full: the next full pull records it */
    }
  }
  return { changes: perTable.flat(), everyTableRead, ...(held ? { held } : {}) };
}
