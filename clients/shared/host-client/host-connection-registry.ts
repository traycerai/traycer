import {
  leaseEquals,
  type HostLeaseSnapshot,
} from "../host-selection/selection-authority-contract";
import {
  createHostReconnectEngine,
  type HostReconnectEngine,
} from "./host-connection-reconnect-engine";
import type { TimerHandle } from "../host-transport/timer-handle";
import type { Disposable } from "../platform/uri-callback";
import type { HostDirectoryEntry } from "./host-directory";
import { admittedHostKeyIdentity } from "./host-key-pin";
import {
  hostUnavailability,
  isRelayFuseRecoveryCandidate,
  isRemoteHostDirectoryEntry,
} from "./remote-fetcher";

/**
 * The connection registry is scoped to the window. Session stores and
 * transports need directory rows and lease status outside React providers.
 * Keep this independent of the GUI host barrel that suites mock wholesale.
 *
 * `HostRuntime` installs the source on `start()` and clears it on `dispose()`.
 * Without a source, row and lease reads return `null`. Subscriptions can
 * still be registered before installation.
 *
 * WHAT THIS OWNS, and why it is here rather than on `HostClient`:
 *
 *  - **The per-host "row changed" signal.** `HostClient.createRequesterForHostId`
 *    re-reads its row on every property access, so a row that ARRIVES late is
 *    picked up with nothing to re-resolve - but a React consumer still has to
 *    be told to look again when that host's row changes.
 *  - **Lease reads**, projected from the ONE authority the engine publishes -
 *    never a second copy. The registry holds no lease state of its own; it
 *    reads through {@link HostConnectionLeaseSource} so there is exactly one
 *    lease vocabulary in the app.
 *  - **Ref-counted acquisition with a keep-warm linger** for every host kind
 *    applies to leases. Local unary calls still need isolated per-RPC dials.
 */

/** Where the registry reads directory rows from, and how it hears they moved. */
export interface HostConnectionDirectorySource {
  readonly findById: (hostId: string) => HostDirectoryEntry | null;
  /** The directory's list-wide change event; the registry does the per-host part. */
  readonly onDirectoryChanged: (listener: () => void) => Disposable;
}

/**
 * The authority alone produces lease status. Read through it so the
 * registry cannot introduce a second interpretation.
 */
export interface HostConnectionLeaseSource {
  readonly leaseFor: (hostId: string) => HostLeaseSnapshot | null;
  readonly onLeasesChanged: (listener: () => void) => Disposable;
}

export interface HostConnectionRegistrySource {
  readonly directory: HostConnectionDirectorySource;
  /** `null` in shells with no selection authority attached (tests, previews). */
  readonly leases: HostConnectionLeaseSource | null;
}

/**
 * A consumer's hold on one host's connection. Ref-counted: `release()` drops
 * THIS consumer's reference, and the registry keeps the host warm for
 * {@link HOST_CONNECTION_LINGER_MS} after the last one lets go.
 */
export interface HostConnectionLease {
  readonly hostId: string;
  /** The authority's verdict, or `null` before any lease has been published. */
  readonly status: () => HostLeaseSnapshot | null;
  /** This host's directory row, or `null` while unresolved. */
  readonly entry: () => HostDirectoryEntry | null;
  /** Fires when this host's row or lease moves. */
  readonly onChanged: (listener: () => void) => () => void;
  /**
   * Stream owners on the same host share one reconnect policy per lease.
   */
  readonly reconnect: HostReconnectEngine;
  readonly release: () => void;
}

/**
 * Keep-warm window, matching the remote session cache's own linger
 * (`REMOTE_SESSION_LINGER_MS`). A lease dropping to zero references is a
 * statement about USE, not about the host, so the registry holds the host's
 * per-host bookkeeping for the same window the session underneath it is held -
 * otherwise a panel closing and reopening would rebuild bookkeeping for a
 * connection that never went anywhere.
 */
export const HOST_CONNECTION_LINGER_MS = 60_000;

interface HostRecord {
  readonly hostId: string;
  refCount: number;
  lingerTimer: TimerHandle | null;
  /** Last row this host resolved to, for the change-suppression compare. */
  entry: HostDirectoryEntry | null;
  /** Last lease this host published, same purpose. */
  lease: HostLeaseSnapshot | null;
  /** This host's ONE reconnect engine; see {@link HostConnectionLease}. */
  readonly reconnect: HostReconnectEngine;
  readonly listeners: Set<() => void>;
}

const records = new Map<string, HostRecord>();
const anyRowListeners = new Set<() => void>();
let source: HostConnectionRegistrySource | null = null;
let sourceSubscriptions: Disposable[] = [];

/** Whether a directory source is installed. A presence test, not a row. */
export function hostConnectionRegistryHasSource(): boolean {
  return source !== null;
}

/**
 * Installs the window's source. Called by `HostRuntime.start()`; calling it
 * again replaces the previous wiring (the HMR / re-mount case) without
 * dropping subscribers - they are attached to HOSTS, not to the source.
 */
export function installHostConnectionRegistrySource(
  next: HostConnectionRegistrySource,
): void {
  disposeSourceSubscriptions();
  source = next;
  sourceSubscriptions.push(next.directory.onDirectoryChanged(reconcileAllRows));
  if (next.leases !== null) {
    sourceSubscriptions.push(next.leases.onLeasesChanged(reconcileAllRows));
  }
  // Installing a source IS a change event, so it goes through the same
  // reconciler every other change event does.
  //
  // Subscribers can survive a reinstall. Without a notification, an idle
  // useSyncExternalStore can retain the old source's snapshot indefinitely.
  // Reuse the structural comparison for rebuilt rows and notify coarse
  // listeners even when the host they need has no record yet.
  reconcileAllRows();
}

/**
 * Clears the window's SOURCE. Called by `HostRuntime.dispose()`.
 *
 * SUBSCRIBERS ARE DELIBERATELY LEFT ALONE, and this is not an oversight -
 * dropping them is a StrictMode bug. A subscription belongs to the CONSUMER
 * that made it, not to whichever source happened to be installed at the time.
 * React's setup-cleanup-setup double-invoke disposes the runtime and builds a
 * new one while every consumer stays mounted, so a reset that cleared the
 * listener sets would leave those consumers subscribed to nothing, with no
 * event to ever tell them to re-subscribe: the window would run with a live
 * registry that never wakes anybody, which no test asserting "the registry
 * notifies" would catch, because a fresh harness re-subscribes.
 *
 * The records themselves survive to keep their listeners attached.
 *
 * With no source, entry() and status() return null. Clearing cached
 * answers resets the comparison baseline for the next installation.
 */
export function resetHostConnectionRegistry(): void {
  disposeSourceSubscriptions();
  source = null;
  for (const record of records.values()) {
    if (record.lingerTimer !== null) {
      clearTimeout(record.lingerTimer);
      record.lingerTimer = null;
    }
    record.entry = null;
    record.lease = null;
  }
  // Records with no subscriber and no holder have nothing left to keep them.
  for (const [hostId, record] of [...records]) {
    if (record.refCount === 0 && record.listeners.size === 0) {
      record.reconnect.dispose();
      records.delete(hostId);
    }
  }
}

/**
 * Test-only: drops subscribers too. Suites share this module, so a suite that
 * leaves listeners behind fails the NEXT one in the file. Production never
 * wants this - see the StrictMode reasoning on
 * {@link resetHostConnectionRegistry}.
 */
export function resetHostConnectionRegistryForTest(): void {
  resetHostConnectionRegistry();
  for (const record of records.values()) {
    record.reconnect.dispose();
    record.listeners.clear();
  }
  records.clear();
  anyRowListeners.clear();
}

function disposeSourceSubscriptions(): void {
  for (const subscription of sourceSubscriptions) {
    subscription.dispose();
  }
  sourceSubscriptions = [];
}

function readEntry(hostId: string): HostDirectoryEntry | null {
  return source === null ? null : source.directory.findById(hostId);
}

/**
 * The row the installed source currently describes `hostId` with, or `null`
 * when there is no source (shells and suites with no runtime) or no row.
 *
 * A read-only, context-free counterpart to `useHostDirectoryEntry` for a
 * consumer that pairs it with {@link subscribeHostRowChanged} inside its own
 * `useSyncExternalStore` and cannot depend on a `<HostRuntimeProvider>` being
 * mounted. Rows are rebuilt per read (see `reconcileAllRows`), so a caller
 * must reduce the result to the field it displays rather than compare the
 * object.
 */
export function readHostDirectoryEntry(
  hostId: string,
): HostDirectoryEntry | null {
  return readEntry(hostId);
}

function readLease(hostId: string): HostLeaseSnapshot | null {
  if (source === null || source.leases === null) return null;
  return source.leases.leaseFor(hostId);
}

/**
 * Turns the directory's list-wide emit into per-host verdicts.
 *
 * This is the whole reason the registry exists between the directory and its
 * consumers. `findById` allocates a fresh entry object on every read (the
 * local row is rebuilt per snapshot, and on desktop each one crosses the IPC
 * bridge as a new object), so "the directory changed" is true constantly and
 * says nothing about any particular host. Comparing FIELDS per host is what
 * makes the signal mean "this host's row moved" - and doing it once here,
 * rather than in a `useRef` cache inside every consumer, is what stops N
 * consumers of the same host from each re-deriving the same verdict.
 */
function reconcileAllRows(): void {
  const changed: HostRecord[] = [];
  const updated: HostRecord[] = [];
  for (const record of records.values()) {
    const nextEntry = readEntry(record.hostId);
    const nextLease = readLease(record.hostId);
    if (
      hostDirectoryEntryEquals(record.entry, nextEntry) &&
      hostLeaseSnapshotEquals(record.lease, nextLease)
    ) {
      continue;
    }
    const nextVersion = nextEntry?.version ?? null;
    if (
      nextVersion !== null &&
      nextVersion !== (record.entry?.version ?? null)
    ) {
      updated.push(record);
    }
    record.entry = nextEntry;
    record.lease = nextLease;
    changed.push(record);
  }
  for (const record of updated) record.reconnect.reopenRefused();
  // Snapshot the listener sets before delivering. A listener that subscribes
  // or unsubscribes during the fan-out (a React consumer re-rendering into a
  // different host is the ordinary case) must not mutate the set being walked.
  for (const record of changed) {
    for (const listener of [...record.listeners]) {
      listener();
    }
  }
  // THE COARSE ARM FIRES UNCONDITIONALLY, and the asymmetry with the per-host
  // arm above is the whole point rather than an oversight.
  //
  // Per-host suppression is only possible for a host some subscriber NAMED,
  // because a record is what holds the previous row to compare against. The
  // coarse arm exists for consumers that cannot name their host - they read
  // the id off a pinned requester, which answers `null` until the row lands,
  // so the host they need may have no record. Gating on changed.length
  // would miss that row's arrival. A value-compared useSyncExternalStore
  // snapshot avoids rendering when the answer stays the same.
  for (const listener of [...anyRowListeners]) {
    listener();
  }
}

function recordFor(hostId: string): HostRecord {
  const existing = records.get(hostId);
  if (existing !== undefined) {
    if (existing.lingerTimer !== null) {
      clearTimeout(existing.lingerTimer);
      existing.lingerTimer = null;
    }
    return existing;
  }
  const record: HostRecord = {
    hostId,
    refCount: 0,
    lingerTimer: null,
    entry: readEntry(hostId),
    lease: readLease(hostId),
    reconnect: createHostReconnectEngine(),
    listeners: new Set(),
  };
  records.set(hostId, record);
  return record;
}

function releaseRecord(record: HostRecord): void {
  if (record.refCount > 0 || record.listeners.size > 0) {
    return;
  }
  if (record.lingerTimer !== null) {
    return;
  }
  record.lingerTimer = setTimeout(() => {
    record.lingerTimer = null;
    // Re-check at expiry rather than trusting the count captured when the
    // timer was armed: an acquire inside the window adopts this record and
    // cancels the timer, but a subscribe-then-unsubscribe pair can leave the
    // timer armed against a record that is busy again by now.
    if (record.refCount > 0 || record.listeners.size > 0) {
      return;
    }
    if (records.get(record.hostId) === record) {
      record.reconnect.dispose();
      records.delete(record.hostId);
    }
  }, HOST_CONNECTION_LINGER_MS);
}

/**
 * Subscribes to ONE host's row/lease transitions: a consumer that can NAME its
 * host is woken when that host's row or lease moves, and told nothing when any
 * other host's does. Its callers are the ones holding a host id already - a
 * directory-entry read, the landing terminal panel's reconciliation, and every
 * lease's own `onChanged`.
 *
 * Contrast {@link subscribeAnyHostRowChanged}, which wakes unconditionally
 * because its callers CANNOT name their host - the row not existing yet is the
 * thing they are waiting on. That is the arm the three reactive projections
 * ride; precision there would mean never waking for the row that matters.
 */
export function subscribeHostRowChanged(
  hostId: string,
  listener: () => void,
): () => void {
  const record = recordFor(hostId);
  record.listeners.add(listener);
  return () => {
    record.listeners.delete(listener);
    releaseRecord(record);
  };
}

/**
 * Subscribes to "SOME host's row or lease moved", for consumers that resolve
 * their own host id at read time and so cannot name it at subscribe time
 * (`useReactiveHostReadiness` reads the id off the client it was handed).
 * Deliberately separate from {@link subscribeHostRowChanged} rather than the
 * same call with a wildcard: a per-host subscriber being woken by an unrelated
 * host is the defect this split exists to make impossible.
 */
export function subscribeAnyHostRowChanged(listener: () => void): () => void {
  anyRowListeners.add(listener);
  return () => {
    anyRowListeners.delete(listener);
  };
}

/**
 * Takes a ref-counted, keep-warm hold on one host's connection (§1).
 *
 * The returned view's `release()` drops THIS consumer's reference; the host's
 * bookkeeping lingers for {@link HOST_CONNECTION_LINGER_MS} after the last
 * one, and a re-acquire inside that window adopts it warm.
 */
export function acquireHostConnection(hostId: string): HostConnectionLease {
  const record = recordFor(hostId);
  record.refCount += 1;
  let released = false;
  return {
    hostId,
    reconnect: record.reconnect,
    status: () => readLease(hostId),
    entry: () => readEntry(hostId),
    onChanged: (listener) => subscribeHostRowChanged(hostId, listener),
    release: () => {
      if (released) return;
      released = true;
      record.refCount -= 1;
      releaseRecord(record);
    },
  };
}

export function reopenHostConnectionNow(hostId: string): void {
  records.get(hostId)?.reconnect.reopenNow();
}

/**
 * A wake (the app back in the foreground, the network returned) reaches every
 * host's reopen lanes at once, a lingering record's included. One physical
 * wake fans out as several pulses, so each host reopens once per wake episode.
 */
export function reopenAllHostConnectionsOnWake(nowMs: number): void {
  for (const record of [...records.values()]) {
    if (record.reconnect.claimWakeEpisode(record, nowMs)) {
      record.reconnect.reopenNow();
    }
  }
}

/** Test-only: live consumer references held for `hostId`. */
export function hostConnectionRefCountForTest(hostId: string): number {
  return records.get(hostId)?.refCount ?? 0;
}

/**
 * Do these two rows describe the same host state?
 *
 * Every field below contributes to change detection for per-host listeners.
 */
export function hostDirectoryEntryEquals(
  a: HostDirectoryEntry | null,
  b: HostDirectoryEntry | null,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    a.hostId === b.hostId &&
    a.label === b.label &&
    a.kind === b.kind &&
    a.websocketUrl === b.websocketUrl &&
    a.version === b.version &&
    // The DERIVED verdict, not the coarse bit - consumers render the reason,
    // and `indeterminate` -> confirmed `offline` leaves the coarse bit at
    // `not-dialable` on both sides. Comparing the verdict strictly subsumes
    // the coarse bit (`dialable` <-> `null`).
    hostUnavailability(a) === hostUnavailability(b) &&
    // The recovery-dial window (F7): recomputed from `lastSeenAt` recency at
    // every projection, so an `offline` row whose only change is aging past
    // the 4h fuse cap flips this while every other compared field stays
    // identical.
    isRelayFuseRecoveryCandidate(a) === isRelayFuseRecoveryCandidate(b) &&
    // Not part of the base shape (R-1): a same-host public-key rotation leaves
    // every base field byte-identical, and session registries key their
    // durable owners on it.
    //
    // What this comparison produces is the row-changed SIGNAL: consumers are
    // told to re-read. It is deliberately NOT the query-scope sweep a rebuilt
    // host also needs - that lives in gui-app's `host-key-rotation-sweep`,
    // watching the DIRECTORY, because a record here exists only for a host
    // some consumer named and expires a linger after the last holder lets go.
    // A host with a populated cache and nobody holding it is exactly the case
    // this module cannot see.
    sameRemoteKeyIdentity(a, b) &&
    hostOwnerKeyOf(a) === hostOwnerKeyOf(b) &&
    // Nothing on screen differs, yet work from before belongs to what ended.
    a.access === b.access &&
    remoteAppVersionOf(a) === remoteAppVersionOf(b) &&
    remoteUpdateStateOf(a) === remoteUpdateStateOf(b) &&
    // A sandbox's lifecycle moves with its connectivity mostly, not always (a
    // frozen flag set on an already-suspended row moves nothing else), and a
    // tab deciding whether its open wakes the sandbox must hear the move.
    sandboxStateKeyOf(a) === sandboxStateKeyOf(b)
  );
}

function remoteAppVersionOf(entry: HostDirectoryEntry): string | null {
  return isRemoteHostDirectoryEntry(entry)
    ? entry.remoteStatus.appVersion
    : null;
}

function remoteUpdateStateOf(entry: HostDirectoryEntry): string | null {
  return isRemoteHostDirectoryEntry(entry)
    ? entry.remoteStatus.updateState
    : null;
}

function hostOwnerKeyOf(entry: HostDirectoryEntry): string | null {
  if (entry.owner == null) return null;
  const owner = entry.owner;
  return JSON.stringify([
    owner.kind,
    owner.id,
    owner.kind === "team" ? owner.name : null,
  ]);
}

/**
 * Whose computer a row is and this person's access to it: what open or waiting
 * work belongs to. Another registration, key or address keeps it. `null` where
 * a row says neither, as for a local computer.
 *
 * Only for as long as the app runs: the access counts from its start. Anything
 * that is saved names the owner instead.
 */
export function hostGrantKey(entry: HostDirectoryEntry | null): string | null {
  // By kind: a withheld row still says whose it is.
  if (entry?.kind !== "remote") return null;
  const { owner, access } = entry;
  if (!owner && access === undefined) return null;
  return JSON.stringify([
    owner?.kind ?? null,
    owner?.id ?? null,
    access ?? null,
  ]);
}

/** Identical keys need no decoding; keys written differently can still agree. */
function sameRemoteKeyIdentity(
  a: HostDirectoryEntry,
  b: HostDirectoryEntry,
): boolean {
  if (
    isRemoteHostDirectoryEntry(a) &&
    isRemoteHostDirectoryEntry(b) &&
    a.registrationRevision === b.registrationRevision &&
    a.publicKey === b.publicKey &&
    a.pqPublicKey === b.pqPublicKey
  ) {
    return true;
  }
  return remoteRegistrationIdentity(a) === remoteRegistrationIdentity(b);
}

/** A re-enrollment can return to identical bytes between observations. */
export function remoteRegistrationIdentity(
  entry: HostDirectoryEntry,
): string | null {
  if (!isRemoteHostDirectoryEntry(entry)) return null;
  const keys = admittedHostKeyIdentity(
    entry.hostId,
    entry.publicKey,
    entry.pqPublicKey,
  );
  return entry.registrationRevision === undefined
    ? keys
    : entry.registrationRevision + ":" + keys;
}

function sandboxStateKeyOf(entry: HostDirectoryEntry): string | null {
  if (!isRemoteHostDirectoryEntry(entry) || entry.sandbox === null) {
    return null;
  }
  return `${entry.sandbox.state ?? "none"}:${entry.sandbox.frozen ? "frozen" : "thawed"}`;
}

/**
 * Lease equality for the same suppression purpose. Compared by VALUE because
 * the authority republishes a fresh array (and fresh snapshot objects) on
 * every commit, so reference equality would report a change on every publish
 * whether or not this host moved.
 *
 * Only the null handling lives here - the field-by-field walk is
 * `leaseEquals` in `selection-authority-contract.ts`, whose doc comment
 * flags "TWO READERS AND THEY MUST NOT DIVERGE"; this was a third, hand-rolled
 * copy of that walk before it was routed through the one function.
 */
export function hostLeaseSnapshotEquals(
  a: HostLeaseSnapshot | null,
  b: HostLeaseSnapshot | null,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return leaseEquals(a, b);
}
