import { replaceEqualDeep } from "@tanstack/react-query";
import { create, type UseBoundStore, type StoreApi } from "zustand";
import * as Y from "yjs";
import { MAX_NOTIFICATIONS_STATE_VECTOR_BYTES } from "@traycer/protocol/host/notifications/subscribe";
import {
  decodeBase64,
  encodeBase64,
} from "@traycer-clients/shared/cloud-chat/bytes";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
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
  bodyBatchContainsProof,
  readBodyBatchProof,
} from "@/stores/epics/open-epic/runtime/body-update-coverage";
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

interface NotificationsState {
  readonly doc: Y.Doc;
  readonly snapshotMeta: Pick<
    NotificationsSnapshotMeta,
    "schemaVersion"
  > | null;
  readonly connectionStatus: StreamConnectionStatus;
  readonly entries: ReadonlyArray<NotificationEntry>;
  readonly entryIds: ReadonlyArray<string>;
  /** Unread entries the counts take (`notificationCountsTowardUnread`): an
   * invitation is listed, and unread, but not counted. */
  readonly unreadCount: number;
  readonly revision: number;
  markAsRead: (notificationId: string) => void;
  markAllAsRead: () => void;
  clear: (ids: ReadonlySet<string>) => void;
  clearAll: () => void;
  reset: () => void;
}

const LOCAL_ORIGIN = "local";
const STREAM_ORIGIN = "stream";

/** Only full snapshots can supply their own vector. Preserve their original
 * reconcile path without materializing the entire incoming struct list. */
function missingFromHost(
  doc: Y.Doc,
  meta: NotificationsSnapshotMeta,
  snapshot: Uint8Array,
): Uint8Array | null {
  const vector =
    meta.hostStateVectorBase64 === undefined
      ? Y.encodeStateVectorFromUpdate(snapshot)
      : decodeBase64(meta.hostStateVectorBase64);
  const update = Y.encodeStateAsUpdate(doc, vector);
  if (update.length === 2) return null;
  if (meta.hostStateVectorBase64 === undefined) return update;

  // The vector already excluded integrated clocks. A diff can also contain
  // pending structs beyond a gap and deletes that no vector records. Only
  // suppress the upload if the answer covers every remaining range.
  return bodyBatchContainsProof(
    readBodyBatchProof(snapshot),
    readBodyBatchProof(update),
  )
    ? null
    : update;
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
 * zustand store and `openNotificationsStream`. `reset()` swaps the doc and
 * the projection cache atomically, matching the "fresh replica on identity
 * change" invariant the session provider relies on.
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
  onProjection(handler: () => void): () => void;
  replace(): void;
}

function createNotificationsReplica(): NotificationsReplica {
  let doc = new Y.Doc();
  let lastProjectionKey: string | null = null;
  let lastEntries: ReadonlyArray<NotificationEntry> = [];
  let lastEntryIds: ReadonlyArray<string> = [];
  let lastUnread = 0;

  function project(): NotificationsProjection {
    const arr = getNotificationsArray(doc);
    const out: NotificationEntry[] = [];
    let unread = 0;
    for (let i = 0; i < arr.length; i++) {
      const parsed = parseNotificationRoomEntry(arr.get(i));
      if (parsed !== undefined) {
        out.push(parsed);
        if (
          !notificationCountsTowardUnread(
            { plane: "room", event: parsed.event },
            EVERY_SEVERITY_COUNTED,
          )
        ) {
          continue;
        }
        if (parsed.readAt === null) unread++;
      }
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
    const previousById = new Map(lastEntries.map((entry) => [entry.id, entry]));
    lastEntries = out.map((entry) =>
      replaceEqualDeep(previousById.get(entry.id), entry),
    );
    lastEntryIds = sameIds(entryIds, lastEntryIds) ? lastEntryIds : entryIds;
    lastUnread = unread;
    return {
      entries: lastEntries,
      entryIds: lastEntryIds,
      unreadCount: unread,
      changed: true,
    };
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
  }

  return {
    getDoc: () => doc,
    project,
    onProjection,
    replace,
  };
}

function createNotificationsStore(
  replica: NotificationsReplica,
): UseBoundStore<StoreApi<NotificationsState>> {
  let unwireProjection: (() => void) | null = null;

  const store = create<NotificationsState>()((set) => {
    const projectFromDoc = (): void => {
      const projected = replica.project();
      if (!projected.changed) return;
      set({
        entries: projected.entries,
        entryIds: projected.entryIds,
        unreadCount: projected.unreadCount,
        revision: Date.now(),
      });
    };

    return {
      doc: replica.getDoc(),
      snapshotMeta: null,
      connectionStatus: "connecting",
      entries: [],
      entryIds: [],
      unreadCount: 0,
      revision: 0,

      markAsRead: (notificationId) => {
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

      clear: (ids) => {
        const doc = replica.getDoc();
        const arr = getNotificationsArray(doc);
        doc.transact(() => {
          // Backwards, so a removal never moves an entry still to be read.
          for (let i = arr.length - 1; i >= 0; i--) {
            const id = arr.get(i).get("id");
            if (typeof id === "string" && ids.has(id)) arr.delete(i, 1);
          }
        }, LOCAL_ORIGIN);
      },

      clearAll: () => {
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
        set({
          doc: replica.getDoc(),
          snapshotMeta: null,
          entries: [],
          entryIds: [],
          unreadCount: 0,
          revision: 0,
          connectionStatus: "connecting" as StreamConnectionStatus,
        });
      },
    };
  });

  // Zustand retains the initializer's result for getInitialState() for the
  // lifetime of the window. Never sync that first document with an account:
  // destroying a populated Y.Doc leaves its entire change history reachable.
  store.getState().reset();
  return store;
}

// Module-local singleton. The replica + store are co-owned - no mutable
// module-level bindings are exposed; all lifecycle mutation happens through
// the store's `reset()` action or the exported `openNotificationsStream`.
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
      readStateVectorBase64: () => {
        if (!isCurrent()) return undefined;
        const vector = Y.encodeStateVector(targetDoc);
        // The empty vector is a single zero byte. Skip both cold and oversized offers.
        if (
          vector.length === 1 ||
          vector.length > MAX_NOTIFICATIONS_STATE_VECTOR_BYTES
        ) {
          return undefined;
        }
        return encodeBase64(vector);
      },
      onSnapshot: (meta, snapshotBytes) => {
        if (!isCurrent()) return;
        // A cold replica owes nothing. Avoid decoding its full baseline a
        // second time, but keep out-of-order updates waiting for a prefix.
        const { store } = targetDoc;
        const hadState =
          store.clients.size !== 0 ||
          store.pendingStructs !== null ||
          store.pendingDs !== null;
        Y.applyUpdate(targetDoc, snapshotBytes, STREAM_ORIGIN);
        if (!isCurrent()) return;
        useNotificationsStore.setState({
          snapshotMeta: { schemaVersion: meta.schemaVersion },
        });
        if (hadState && isCurrent()) {
          const update = missingFromHost(targetDoc, meta, snapshotBytes);
          if (update !== null) client?.applyUpdate(update);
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
    if (isCurrent()) currentClient = client;
    else client.close();
  }

  const forwardLocal = (update: Uint8Array, origin: unknown): void => {
    if (origin === LOCAL_ORIGIN) {
      currentClient?.applyUpdate(update);
    }
  };
  function dispose(): void {
    if (disposed) return;
    disposed = true;
    reopenScheduler.dispose();
    targetDoc.off("destroy", dispose);
    targetDoc.off("update", forwardLocal);
    currentClient?.close();
    currentClient = null;
  }

  // A reset destroys this identity's replica. Retire even a reconnecting
  // subscription with it: Yjs leaves the destroyed doc's clocks readable.
  targetDoc.on("destroy", dispose);
  targetDoc.on("update", forwardLocal);
  try {
    openClient();
  } catch (error) {
    dispose();
    throw error;
  }
  return dispose;
}

// ---------------------------------------------------------------------------
// Selectors
// ---------------------------------------------------------------------------

export function useNotificationEntries(): ReadonlyArray<NotificationEntry> {
  return useNotificationsStore((state) => state.entries);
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
