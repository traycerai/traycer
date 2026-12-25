import type { Query, QueryCache, QueryClient } from "@tanstack/react-query";

/*
 * How new the cached reads of an environment are, against the revision the
 * service moves by one on every committed change to it. A read counts as new
 * as the newest revision that was known when it began, and only once that same
 * read has answered: a failed or cancelled read, and data a caller wrote into
 * the cache, leave an entry as old as it was.
 */

/** The newest revision of each environment that an answer of the service proved. */
type KnownRevisions = ReadonlyMap<string, bigint>;

/** Every change after `from`, up to `to`, is an item save this app made. */
interface OwnItemSaves {
  readonly from: bigint;
  readonly to: bigint;
  /** The last of them that saved a connector's item; `from` for none. */
  readonly connectors: bigint;
}

interface RevisionReads {
  known: KnownRevisions;
  /** What was known when each entry's last read began. The keys are queries. */
  readonly began: WeakMap<object, KnownRevisions>;
  /** What was known when the read began that gave each entry its last answer. */
  readonly answered: WeakMap<object, KnownRevisions>;
  readonly ownItemSaves: Map<string, OwnItemSaves>;
  /** The newest revision each environment's reads were asked again for. */
  readonly rounds: Map<string, bigint>;
  /** The revision each entry was asked again for after its read failed. */
  readonly retried: WeakMap<Query, bigint>;
  /** The last status move each piece of a computer's re-reading was done for. */
  readonly statusMoves: Map<string, string>;
}

const readsOfCache = new WeakMap<QueryCache, RevisionReads>();

function revisionReads(queries: QueryClient): RevisionReads {
  const cache = queries.getQueryCache();
  const held = readsOfCache.get(cache);
  if (held !== undefined) return held;
  const reads: RevisionReads = {
    known: new Map(),
    began: new WeakMap(),
    answered: new WeakMap(),
    ownItemSaves: new Map(),
    rounds: new Map(),
    retried: new WeakMap(),
    statusMoves: new Map(),
  };
  readsOfCache.set(cache, reads);
  cache.subscribe((event) => {
    if (event.type !== "updated") return;
    const { query, action } = event;
    if (action.type === "fetch") {
      reads.began.set(query, reads.known);
    } else if (action.type === "success" && action.manual !== true) {
      const began = reads.began.get(query);
      if (began !== undefined) reads.answered.set(query, began);
    }
  });
  return reads;
}

function raiseKnown(
  reads: RevisionReads,
  environmentId: string,
  revision: bigint,
): void {
  const known = reads.known.get(environmentId);
  if (known !== undefined && known >= revision) return;
  reads.known = new Map(reads.known).set(environmentId, revision);
}

/** The newest revision of the environment the app has proof of; null for none. */
export function knownRevision(
  queries: QueryClient,
  environmentId: string,
): bigint | null {
  return revisionReads(queries).known.get(environmentId) ?? null;
}

/** The revision check answered `revision`. */
export function noteCheckedRevision(
  queries: QueryClient,
  environmentId: string,
  revision: bigint,
): void {
  const reads = revisionReads(queries);
  raiseKnown(reads, environmentId, revision);
  const own = reads.ownItemSaves.get(environmentId);
  if (own !== undefined && own.to >= revision) return;
  reads.ownItemSaves.set(environmentId, {
    from: revision,
    to: revision,
    connectors: revision,
  });
}

/**
 * An item save of this app was answered: `movedTo` is the revision that save,
 * and nothing else, moved the environment to; null when its answer proves none.
 */
export function noteItemSaved(
  queries: QueryClient,
  item: { readonly environmentId: string; readonly kind: string },
  movedTo: number | null,
): void {
  if (movedTo === null) return;
  const reads = revisionReads(queries);
  const revision = BigInt(movedTo);
  raiseKnown(reads, item.environmentId, revision);
  const own = reads.ownItemSaves.get(item.environmentId);
  if (own === undefined || revision !== own.to + 1n) return;
  reads.ownItemSaves.set(item.environmentId, {
    from: own.from,
    to: revision,
    connectors: item.kind === "mcp_server" ? revision : own.connectors,
  });
}

/**
 * A change of this app was stored whose answer names no revision: the service
 * moved past the one known when it was sent (`knownWhenSent`, that moment's
 * {@link knownRevision}). Only for an answer that proves the change was made by
 * this very request, not that it had been made before.
 */
export function noteStored(
  queries: QueryClient,
  environmentId: string,
  knownWhenSent: bigint | null,
): void {
  if (knownWhenSent === null) return;
  raiseKnown(revisionReads(queries), environmentId, knownWhenSent + 1n);
}

/**
 * An item delete was {@link noteStored stored}. One that named no revision of
 * the row may have found nothing to remove.
 */
export function noteItemDeleted(
  queries: QueryClient,
  item: { readonly environmentId: string; readonly revision: number | null },
  knownWhenSent: bigint | null,
): void {
  if (item.revision === null) return;
  noteStored(queries, item.environmentId, knownWhenSent);
}

/**
 * How new the entry's answer is, or the answer it is waiting for. A failed read
 * leaves its entry marked, and one marked answers for nothing.
 */
function readRevision(
  reads: RevisionReads,
  query: Query,
  environmentId: string,
): bigint | null {
  const { fetchStatus, isInvalidated } = query.state;
  if (fetchStatus !== "idle")
    return reads.began.get(query)?.get(environmentId) ?? null;
  if (isInvalidated) return null;
  return reads.answered.get(query)?.get(environmentId) ?? null;
}

/** Which changes an environment's list can show. */
export type ListMovedBy = "any change" | "all but items" | "connector items";

/** Whether the entry's answer, or the one it is waiting for, holds the environment at `revision`. */
export function readsAtRevision(
  queries: QueryClient,
  query: Query,
  at: { readonly environmentId: string; readonly revision: bigint },
  movedBy: ListMovedBy,
): boolean {
  const reads = revisionReads(queries);
  const read = readRevision(reads, query, at.environmentId);
  if (read === null) return false;
  if (movedBy === "any change") return read >= at.revision;
  const own = reads.ownItemSaves.get(at.environmentId);
  if (own === undefined || own.to < at.revision) return false;
  if (movedBy === "all but items") return read >= own.from;
  // Nothing proves what the range's first revision changed, and a read begun
  // right after a server's change can miss it.
  return own.from < at.revision && read >= own.connectors;
}

/** Whether `revision` still has to be asked for; it counts as asked from then on. */
export function beginRound(
  queries: QueryClient,
  environmentId: string,
  revision: bigint,
): boolean {
  const { rounds } = revisionReads(queries);
  const asked = rounds.get(environmentId);
  if (asked !== undefined && asked >= revision) return false;
  rounds.set(environmentId, revision);
  return true;
}

/** Whether the entry has not been retried for `revision`; it counts as retried from then on. */
export function beginRetry(
  queries: QueryClient,
  query: Query,
  revision: bigint,
): boolean {
  const { retried } = revisionReads(queries);
  if (retried.get(query) === revision) return false;
  retried.set(query, revision);
  return true;
}

/** Whether `work` is still to be done for the status move `move`; it counts as done from then on. */
export function beginStatusMove(
  queries: QueryClient,
  work: string,
  move: string,
): boolean {
  const { statusMoves } = revisionReads(queries);
  if (statusMoves.get(work) === move) return false;
  statusMoves.set(work, move);
  return true;
}
