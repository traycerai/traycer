import { useMemo } from "react";
import { create, type UseBoundStore, type StoreApi } from "zustand";
import * as Y from "yjs";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import type {
  CollabNotificationsStreamCallbacks,
  CollabNotificationsStreamClient,
} from "@traycer-clients/shared/host-transport/collab-notifications-stream-client";
import type {
  NotificationsSnapshotMeta,
  NotificationsStreamCallbacks,
  NotificationsStreamClient,
} from "@traycer-clients/shared/host-transport/notifications-stream-client";
import type { NotificationEntry } from "@traycer/protocol/notifications/notification-entry";
import {
  type NotificationRoomEntriesArray,
  type NotificationRoomEntryMap,
  NOTIFICATIONS_ARRAY_KEY,
  parseNotificationRoomEntry,
} from "@traycer/protocol/notifications/notification-room";
import {
  isReopenableHostStreamClose,
  type HostReconnectEngine,
} from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import {
  EVERY_SEVERITY_COUNTED,
  notificationCountsTowardUnread,
} from "@/lib/notifications/notification-count-gate";

/** The surface `openNotificationsStream` needs from a stream client; the
 * only two members production and test doubles both provide. */
type NotificationsStreamClientHandle = Pick<
  NotificationsStreamClient,
  "applyUpdate" | "close"
>;

export type NotificationsStreamClientFactory = (
  callbacks: NotificationsStreamCallbacks,
) => NotificationsStreamClientHandle;

type CollabNotificationsStreamClientHandle = Pick<
  CollabNotificationsStreamClient,
  "markAsRead" | "markAllAsRead" | "clearAll" | "close"
>;

export type CollabNotificationsStreamClientFactory = (
  callbacks: CollabNotificationsStreamCallbacks,
) => CollabNotificationsStreamClientHandle;

interface CollabNotificationsMutator {
  readonly markAsRead: (notificationId: string, readAt: number) => void;
  readonly markAllAsRead: (
    notificationIds: ReadonlyArray<string>,
    readAt: number,
  ) => void;
  readonly clearAll: (notificationIds: ReadonlyArray<string>) => void;
}

interface NotificationsState {
  readonly doc: Y.Doc;
  readonly snapshotMeta: NotificationsSnapshotMeta | null;
  readonly connectionStatus: StreamConnectionStatus;
  readonly entries: ReadonlyArray<NotificationEntry>;
  readonly entryIds: ReadonlyArray<string>;
  /** Unread entries the counts take (`notificationCountsTowardUnread`): an
   * invitation is listed, and unread, but not counted. */
  readonly unreadCount: number;
  readonly revision: number;
  markAsRead: (notificationId: string) => void;
  markAllAsRead: () => void;
  clearAll: () => void;
  reset: () => void;
}

const LOCAL_ORIGIN = "local";
const STREAM_ORIGIN = "stream";

/** An empty Y update encodes to exactly 2 bytes; anything longer carries
 * real operations. Same check the epic store's reconcile path uses. */
const EMPTY_Y_UPDATE_BYTES = 2;

function isNonTrivialYUpdate(updateBytes: Uint8Array): boolean {
  return updateBytes.length > EMPTY_Y_UPDATE_BYTES;
}

function getNotificationsArray(target: Y.Doc): NotificationRoomEntriesArray {
  return target.getArray<NotificationRoomEntryMap>(NOTIFICATIONS_ARRAY_KEY);
}

function sameIds(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  if (a.length !== b.length) return false;
  return a.every((id, index) => id === b[index]);
}

/**
 * Owns the replaceable Y.Doc plus the cached projection tuple for the
 * notifications singleton. Kept inside an IIFE closure so no module-level
 * `let` bindings leak; production callers interact only with the exported
 * zustand store and stream openers. `reset()` swaps the doc, clears any
 * active collab mutator, and resets the projection cache atomically, matching
 * the "fresh replica on identity change" invariant the session provider relies
 * on.
 */
interface NotificationsProjection {
  readonly entries: ReadonlyArray<NotificationEntry>;
  readonly entryIds: ReadonlyArray<string>;
  readonly unreadCount: number;
  readonly changed: boolean;
}

interface NotificationsReplica {
  getDoc(): Y.Doc;
  project(): NotificationsProjection;
  projectEntries(
    rawEntries: ReadonlyArray<NotificationEntry>,
  ): NotificationsProjection;
  onProjection(handler: () => void): () => void;
  getCollabMutator(): CollabNotificationsMutator | null;
  setCollabMutator(mutator: CollabNotificationsMutator | null): void;
  clearCollabMutatorIf(mutator: CollabNotificationsMutator): void;
  replace(): void;
}

function createNotificationsReplica(): NotificationsReplica {
  let doc = new Y.Doc();
  let lastProjectionKey: string | null = null;
  let lastEntries: ReadonlyArray<NotificationEntry> = [];
  let lastEntryIds: ReadonlyArray<string> = [];
  let lastUnread = 0;
  let collabMutator: CollabNotificationsMutator | null = null;

  function projectEntries(
    rawEntries: ReadonlyArray<NotificationEntry>,
  ): NotificationsProjection {
    const out: NotificationEntry[] = [...rawEntries];
    let unread = 0;
    for (const entry of out) {
      if (
        !notificationCountsTowardUnread(
          { plane: "room", event: entry.event },
          EVERY_SEVERITY_COUNTED,
        )
      ) {
        continue;
      }
      if (entry.readAt === null) unread++;
    }
    out.sort((a, b) => b.createdAt - a.createdAt);
    const entryIds = out.map((entry) => entry.id);
    const projectionKey = `${out.length}${out
      .map((entry) => `|${entry.id}:${entry.createdAt}:${entry.readAt ?? ""}`)
      .join("")}`;
    if (projectionKey === lastProjectionKey) {
      return {
        entries: lastEntries,
        entryIds: lastEntryIds,
        unreadCount: lastUnread,
        changed: false,
      };
    }
    lastProjectionKey = projectionKey;
    lastEntries = out;
    lastEntryIds = sameIds(entryIds, lastEntryIds) ? lastEntryIds : entryIds;
    lastUnread = unread;
    return {
      entries: out,
      entryIds: lastEntryIds,
      unreadCount: unread,
      changed: true,
    };
  }

  function project(): NotificationsProjection {
    const arr = getNotificationsArray(doc);
    const parsedEntries: NotificationEntry[] = [];
    for (let i = 0; i < arr.length; i++) {
      const parsed = parseNotificationRoomEntry(arr.get(i));
      if (parsed !== undefined) {
        parsedEntries.push(parsed);
      }
    }
    return projectEntries(parsedEntries);
  }

  function onProjection(handler: () => void): () => void {
    doc.on("update", handler);
    return () => {
      doc.off("update", handler);
    };
  }

  function replace(): void {
    doc.destroy();
    doc = new Y.Doc();
    lastProjectionKey = null;
    lastEntries = [];
    lastEntryIds = [];
    lastUnread = 0;
    collabMutator = null;
  }

  return {
    getDoc: () => doc,
    project,
    projectEntries,
    onProjection,
    getCollabMutator: () => collabMutator,
    setCollabMutator: (mutator) => {
      collabMutator = mutator;
    },
    clearCollabMutatorIf: (mutator) => {
      if (collabMutator === mutator) {
        collabMutator = null;
      }
    },
    replace,
  };
}

function createNotificationsStore(
  replica: NotificationsReplica,
): UseBoundStore<StoreApi<NotificationsState>> {
  let unwireProjection: (() => void) | null = null;

  const store = create<NotificationsState>()((set, get) => {
    const applyProjection = (projected: NotificationsProjection): void => {
      if (!projected.changed) return;
      set({
        entries: projected.entries,
        entryIds: projected.entryIds,
        unreadCount: projected.unreadCount,
        revision: Date.now(),
      });
    };

    const projectFromDoc = (): void => {
      applyProjection(replica.project());
    };

    unwireProjection = replica.onProjection(projectFromDoc);

    return {
      doc: replica.getDoc(),
      snapshotMeta: null,
      connectionStatus: "connecting",
      entries: [],
      entryIds: [],
      unreadCount: 0,
      revision: 0,

      markAsRead: (notificationId) => {
        const collabMutator = replica.getCollabMutator();
        if (collabMutator !== null) {
          const current = get().entries;
          const target = current.find((entry) => entry.id === notificationId);
          if (target === undefined || target.readAt !== null) {
            return;
          }
          const readAt = Date.now();
          applyProjection(
            replica.projectEntries(
              current.map((entry) =>
                entry.id === notificationId ? { ...entry, readAt } : entry,
              ),
            ),
          );
          collabMutator.markAsRead(notificationId, readAt);
          return;
        }
        const doc = replica.getDoc();
        const arr = getNotificationsArray(doc);
        doc.transact(() => {
          for (let i = 0; i < arr.length; i++) {
            const entry = arr.get(i);
            if (entry.get("id") !== notificationId) {
              continue;
            }
            if (entry.get("readAt") !== null) {
              return;
            }
            entry.set("readAt", Date.now());
            return;
          }
        }, LOCAL_ORIGIN);
      },

      markAllAsRead: () => {
        const collabMutator = replica.getCollabMutator();
        if (collabMutator !== null) {
          const current = get().entries;
          const unreadIds = current
            .filter((entry) => entry.readAt === null)
            .map((entry) => entry.id);
          if (unreadIds.length === 0) {
            return;
          }
          const readAt = Date.now();
          applyProjection(
            replica.projectEntries(
              current.map((entry) =>
                entry.readAt === null ? { ...entry, readAt } : entry,
              ),
            ),
          );
          collabMutator.markAllAsRead(unreadIds, readAt);
          return;
        }
        const doc = replica.getDoc();
        const arr = getNotificationsArray(doc);
        doc.transact(() => {
          for (let i = 0; i < arr.length; i++) {
            const entry = arr.get(i);
            if (entry.get("readAt") === null) {
              entry.set("readAt", Date.now());
            }
          }
        }, LOCAL_ORIGIN);
      },

      clearAll: () => {
        const collabMutator = replica.getCollabMutator();
        if (collabMutator !== null) {
          const visibleIds = get().entries.map((entry) => entry.id);
          if (visibleIds.length === 0) return;
          applyProjection(replica.projectEntries([]));
          collabMutator.clearAll(visibleIds);
          return;
        }
        const doc = replica.getDoc();
        const arr = getNotificationsArray(doc);
        if (arr.length === 0) return;
        doc.transact(() => {
          arr.delete(0, arr.length);
        }, LOCAL_ORIGIN);
      },

      reset: () => {
        // `onProjection` binds to the Y.Doc that `replace()` swaps out.
        if (unwireProjection !== null) {
          unwireProjection();
          unwireProjection = null;
        }
        replica.replace();
        unwireProjection = replica.onProjection(projectFromDoc);
        const initialStatus: StreamConnectionStatus = "connecting";
        set({
          doc: replica.getDoc(),
          snapshotMeta: null,
          entries: [],
          entryIds: [],
          unreadCount: 0,
          revision: 0,
          connectionStatus: initialStatus,
        });
      },
    };
  });

  return store;
}

// Module-local singleton. The replica + store are co-owned - no mutable
// module-level bindings are exposed; all lifecycle mutation happens through
// the store's `reset()` action or the exported stream openers.
const replica: NotificationsReplica = createNotificationsReplica();
export const useNotificationsStore = createNotificationsStore(replica);

/**
 * Opens the notifications stream via the injected factory. The returned
 * disposer tears the stream down and detaches the local-update forwarder.
 *
 * Local mutations tag their transactions with origin `"local"`; the forwarder
 * filters on that so only user-driven writes travel upstream, never snapshot
 * or remote-update applications which are tagged `"stream"`.
 *
 * The Y.Doc is deliberately not reset here: a reconnect's snapshot merges into
 * the existing local replica.
 */
export function openNotificationsStream(
  /**
   * THE reconnect policy for this stream's host (redesign P4.1),
   * acquired from the connection registry by the one
   * place that opens these streams. This store no longer constructs its own
   * scheduler: the constants, the terminal-close classification and the
   * backoff shape live once, in the engine, and each stream still gets its
   * own independent lane so a sibling stream's refusal cannot pace it.
   */
  reconnectEngine: HostReconnectEngine,
  factory: NotificationsStreamClientFactory,
  onAuthError: (() => void) | null,
): () => void {
  const targetDoc = replica.getDoc();
  let disposed = false;
  let currentClient: NotificationsStreamClientHandle | null = null;
  let generation = 0;

  const reopenScheduler = reconnectEngine.openReopenLane(() => {
    currentClient?.close();
    currentClient = null;
    openClient();
  }, isReopenableHostStreamClose);

  function openClient(): void {
    if (disposed) return;
    generation += 1;
    const clientGeneration = generation;
    // A superseded client (replaced by a reopen) must not touch the replica
    // or the status projection its successor now owns.
    const isCurrent = (): boolean =>
      !disposed && clientGeneration === generation;
    // Bound per generation so the reconcile send below targets THIS client
    // rather than re-reading the module-scoped `currentClient`, whose value
    // depends on assignment ordering around `factory`.
    let client: NotificationsStreamClientHandle | null = null;
    client = factory({
      onSnapshot: (meta, snapshotBytes) => {
        if (!isCurrent()) return;
        // `Y.applyUpdate` fires the doc's "update" listener synchronously, so
        // the entries/unreadCount projection runs without us having to call it
        // here. Only `snapshotMeta` needs an explicit setState.
        Y.applyUpdate(targetDoc, snapshotBytes, STREAM_ORIGIN);
        useNotificationsStore.setState({ snapshotMeta: meta });
        // Reconcile: local transactions made while no usable session existed
        // (terminal gap, mid-reconnect, pre-snapshot) were dropped by the
        // fire-and-forget send and would otherwise stay local-only forever.
        // The snapshot bytes encode exactly what the host had at snapshot
        // time, so the delta against their state vector is everything the
        // host is missing. The notifications room is the user's own — no
        // viewer-role gate applies (unlike the epic reconcile path).
        const reconcileUpdate = Y.encodeStateAsUpdate(
          targetDoc,
          Y.encodeStateVectorFromUpdate(snapshotBytes),
        );
        if (isNonTrivialYUpdate(reconcileUpdate)) {
          client?.applyUpdate(reconcileUpdate);
        }
        // A snapshot — not the raw transport `open` — is the proof the
        // stream is actually usable: the host resolver's async init can
        // still fail after `open`, and resetting there would pin the reopen
        // backoff at its floor through an init-failure loop.
        reopenScheduler.resetBackoff();
      },
      onUpdate: (updateBytes) => {
        if (!isCurrent()) return;
        Y.applyUpdate(targetDoc, updateBytes, STREAM_ORIGIN);
      },
      onAwareness: () => {},
      onConnectionStatus: (status, reason) => {
        if (!isCurrent()) return;
        useNotificationsStore.setState({ connectionStatus: status });
        if (status !== "closed") return;
        reopenScheduler.scheduleAfterClose(reason);
        if (
          reason !== null &&
          reason.kind === "fatalError" &&
          reason.details.code === "UNAUTHORIZED" &&
          onAuthError !== null
        ) {
          onAuthError();
        }
      },
    });
    currentClient = client;
  }

  openClient();

  const forwardLocal = (update: Uint8Array, origin: unknown): void => {
    if (origin === LOCAL_ORIGIN) {
      currentClient?.applyUpdate(update);
    }
  };
  targetDoc.on("update", forwardLocal);

  return () => {
    disposed = true;
    reopenScheduler.dispose();
    targetDoc.off("update", forwardLocal);
    currentClient?.close();
    currentClient = null;
  };
}

/**
 * Opens the JSON-only `notifications.collab.subscribe@1.0` stream backed by
 * user records on the host. Populates `useNotificationsStore` directly from
 * authoritative `snapshot` frames and routes read/clear mutations through the
 * active stream client without touching the inert Y.Doc.
 */
export function openCollabNotificationsStream(
  reconnectEngine: HostReconnectEngine,
  factory: CollabNotificationsStreamClientFactory,
  onAuthError: (() => void) | null,
): () => void {
  let disposed = false;
  let currentClient: CollabNotificationsStreamClientHandle | null = null;
  let streamStatus: StreamConnectionStatus = "connecting";
  let generation = 0;

  // Offline / mid-reconnect mutations queued by click-time notification ID while
  // the stream is not subscribed. Scoping every queued action to the exact IDs
  // visible at click time ensures notifications that arrive later are never
  // marked read or cleared on reconnect (matching legacy Yjs scope).
  const pendingClearIds = new Set<string>();
  const pendingMarkAsRead = new Map<string, number>();

  function clearPendingMutations(): void {
    pendingClearIds.clear();
    pendingMarkAsRead.clear();
  }

  function applyPendingOverlay(
    entries: ReadonlyArray<NotificationEntry>,
  ): ReadonlyArray<NotificationEntry> {
    if (pendingClearIds.size === 0 && pendingMarkAsRead.size === 0) {
      return entries;
    }
    const result: NotificationEntry[] = [];
    for (const entry of entries) {
      if (pendingClearIds.has(entry.id)) continue;
      if (entry.readAt === null) {
        const readAt = pendingMarkAsRead.get(entry.id);
        if (readAt !== undefined) {
          result.push({ ...entry, readAt });
          continue;
        }
      }
      result.push(entry);
    }
    return result;
  }

  function flushPendingMutations(
    client: CollabNotificationsStreamClientHandle,
    snapshotEntries: ReadonlyArray<NotificationEntry>,
  ): void {
    if (pendingClearIds.size === 0 && pendingMarkAsRead.size === 0) {
      return;
    }
    const clearIdsToReplay: string[] = [];
    const readIdsToReplay: string[] = [];
    for (const entry of snapshotEntries) {
      if (pendingClearIds.has(entry.id)) {
        clearIdsToReplay.push(entry.id);
        continue;
      }
      if (entry.readAt === null && pendingMarkAsRead.has(entry.id)) {
        readIdsToReplay.push(entry.id);
      }
    }
    clearPendingMutations();
    if (clearIdsToReplay.length > 0) {
      client.clearAll(clearIdsToReplay);
    }
    if (readIdsToReplay.length === 1) {
      client.markAsRead(readIdsToReplay[0]);
    } else if (readIdsToReplay.length > 1) {
      client.markAllAsRead(readIdsToReplay);
    }
  }

  const mutator: CollabNotificationsMutator = {
    markAsRead: (notificationId, readAt) => {
      if (currentClient !== null && streamStatus === "open") {
        currentClient.markAsRead(notificationId);
        return;
      }
      if (!pendingClearIds.has(notificationId)) {
        pendingMarkAsRead.set(notificationId, readAt);
      }
    },
    markAllAsRead: (notificationIds, readAt) => {
      if (currentClient !== null && streamStatus === "open") {
        currentClient.markAllAsRead(notificationIds);
        return;
      }
      for (const id of notificationIds) {
        if (!pendingClearIds.has(id)) {
          pendingMarkAsRead.set(id, readAt);
        }
      }
    },
    clearAll: (notificationIds) => {
      if (currentClient !== null && streamStatus === "open") {
        currentClient.clearAll(notificationIds);
        return;
      }
      for (const id of notificationIds) {
        pendingClearIds.add(id);
        pendingMarkAsRead.delete(id);
      }
    },
  };
  replica.setCollabMutator(mutator);

  const reopenScheduler = reconnectEngine.openReopenLane(() => {
    currentClient?.close();
    currentClient = null;
    openClient();
  }, isReopenableHostStreamClose);

  function openClient(): void {
    if (disposed) return;
    generation += 1;
    const clientGeneration = generation;
    streamStatus = "connecting";
    const isCurrent = (): boolean =>
      !disposed && clientGeneration === generation;
    let client: CollabNotificationsStreamClientHandle | null = null;
    client = factory({
      onSnapshot: (entries) => {
        if (!isCurrent()) return;
        streamStatus = "open";
        const effectiveEntries = applyPendingOverlay(entries);
        if (client !== null) {
          flushPendingMutations(client, entries);
        }
        const projected = replica.projectEntries(effectiveEntries);
        if (projected.changed) {
          useNotificationsStore.setState({
            entries: projected.entries,
            entryIds: projected.entryIds,
            unreadCount: projected.unreadCount,
            revision: Date.now(),
          });
        }
        reopenScheduler.resetBackoff();
      },
      onConnectionStatus: (status, reason) => {
        if (!isCurrent()) return;
        streamStatus = status;
        useNotificationsStore.setState({ connectionStatus: status });
        if (status !== "closed") return;
        reopenScheduler.scheduleAfterClose(reason);
        if (
          reason !== null &&
          reason.kind === "fatalError" &&
          reason.details.code === "UNAUTHORIZED" &&
          onAuthError !== null
        ) {
          onAuthError();
        }
      },
    });
    currentClient = client;
  }

  openClient();

  return () => {
    disposed = true;
    clearPendingMutations();
    reopenScheduler.dispose();
    replica.clearCollabMutatorIf(mutator);
    currentClient?.close();
    currentClient = null;
  };
}

// ---------------------------------------------------------------------------
// Selectors
// ---------------------------------------------------------------------------

export function useNotificationEntries(): ReadonlyArray<NotificationEntry> {
  return useNotificationsStore((state) => state.entries);
}

export function selectNotificationEntryIds(
  state: NotificationsState,
): ReadonlyArray<string> {
  return state.entryIds;
}

export function makeSelectNotificationEntryById(id: string) {
  return (state: NotificationsState): NotificationEntry | null =>
    state.entries.find((entry) => entry.id === id) ?? null;
}

export function useNotificationEntryIds(): ReadonlyArray<string> {
  return useNotificationsStore(selectNotificationEntryIds);
}

export function useNotificationEntryById(id: string): NotificationEntry | null {
  const selector = useMemo(() => makeSelectNotificationEntryById(id), [id]);
  return useNotificationsStore(selector);
}

export function useNotificationUnreadCount(): number {
  return useNotificationsStore((state) => state.unreadCount);
}

/**
 * Test helper - delegates to the public `reset()` action so tests get the
 * same teardown semantics as a sign-out transition in production.
 */
export function __resetNotificationsStoreForTests(): void {
  useNotificationsStore.getState().reset();
}
