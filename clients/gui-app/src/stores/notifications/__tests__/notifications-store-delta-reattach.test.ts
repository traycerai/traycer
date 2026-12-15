/**
 * `notifications.subscribe@1.2` delta reattach, driven through the REAL
 * `NotificationsStreamClient` and notifications store over a fake stream
 * transport. The fake host answers each wire open the way a `@1.2` host does:
 * a full snapshot when no vector is offered, otherwise the diff against the
 * offered vector plus its own state vector in the snapshot meta.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type {
  IStreamClient,
  StreamParamsProvider,
} from "@traycer-clients/shared/host-transport/i-stream-client";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  decodeBase64,
  encodeBase64,
} from "@traycer-clients/shared/cloud-chat/bytes";
import { NotificationsStreamClient } from "@traycer-clients/shared/host-transport/notifications-stream-client";
import type { ParamsOf } from "@traycer-clients/shared/host-transport/ws-stream-client";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { notificationsSubscribeV12 } from "@traycer/protocol/host/notifications/subscribe";
import { NOTIFICATION_EVENT_TYPES } from "@traycer/protocol/notifications/notification-entry";
import {
  NOTIFICATIONS_ARRAY_KEY,
  createNotificationRoomEntryMap,
  type NotificationRoomEntryMap,
} from "@traycer/protocol/notifications/notification-room";
import {
  createHostReconnectEngine,
  type HostReconnectEngine,
} from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import {
  __resetNotificationsStoreForTests,
  openNotificationsStream,
  useNotificationsStore,
} from "@/stores/notifications/notifications-store";

const V12: SchemaVersion = { major: 1, minor: 2 };
const V11: SchemaVersion = { major: 1, minor: 1 };
const V10: SchemaVersion = { major: 1, minor: 0 };
const UNKNOWN_MAJOR: SchemaVersion = { major: 2, minor: 0 };

class FakeSession implements IStreamSession {
  readonly uploads: Uint8Array[] = [];
  private isOpen = false;
  private frameHandler: ServerFrameHandler | null = null;
  private statusHandler: StatusChangeHandler | null = null;

  constructor(
    private readonly paramsProvider: (
      onWireVersion: SchemaVersion | null,
    ) => unknown,
  ) {}

  /** What the transport would put on the wire for one (re-)subscribe. */
  wireOpen(version: SchemaVersion | null): unknown {
    return this.paramsProvider(version);
  }

  deliver(envelope: StreamFrameEnvelope, binary: Uint8Array): void {
    this.frameHandler?.(envelope, binary);
  }

  open(): void {
    this.isOpen = true;
    this.statusHandler?.("open", null, null, null);
  }

  sendClientFrame(
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array | null,
  ): void {
    // Like the real transport, a frame sent while no socket is open is dropped.
    if (
      this.isOpen &&
      envelope.kind === "applyUpdate" &&
      binaryPayload !== null
    ) {
      this.uploads.push(binaryPayload);
    }
  }

  onServerFrame(handler: ServerFrameHandler): void {
    this.frameHandler = handler;
  }

  onStatusChange(handler: StatusChangeHandler): void {
    this.statusHandler = handler;
  }

  requestReconnect(): void {}

  hasSentOpenRequest(): boolean {
    return true;
  }

  getNegotiatedSchemaVersion(): SchemaVersion | null {
    return null;
  }

  close(): void {}
}

class FakeStreamClient implements IStreamClient<HostStreamRpcRegistry> {
  readonly sessions: FakeSession[] = [];

  /** A static open request, frozen at construction: the pre-@1.2 behaviour. */
  subscribe<Method extends keyof HostStreamRpcRegistry & string>(
    method: Method,
    params: ParamsOf<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    return this.record(method, () => params);
  }

  subscribeWithParamsProvider<
    Method extends keyof HostStreamRpcRegistry & string,
  >(
    method: Method,
    paramsProvider: StreamParamsProvider<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    return this.record(method, paramsProvider);
  }

  private record(
    method: string,
    paramsProvider: (onWireVersion: SchemaVersion | null) => unknown,
  ): IStreamSession {
    expect(method).toBe("notifications.subscribe");
    const session = new FakeSession(paramsProvider);
    this.sessions.push(session);
    return session;
  }

  getMethodSchemaVersion(): SchemaVersion | null {
    return null;
  }
}

function entryArray(doc: Y.Doc): Y.Array<NotificationRoomEntryMap> {
  return doc.getArray<NotificationRoomEntryMap>(NOTIFICATIONS_ARRAY_KEY);
}

function entryIds(doc: Y.Doc): string[] {
  return entryArray(doc)
    .toArray()
    .map((entry) => String(entry.get("id")))
    .sort();
}

function pushEntry(doc: Y.Doc, id: string, origin: string): void {
  doc.transact(() => {
    entryArray(doc).push([
      createNotificationRoomEntryMap({
        id,
        createdAt: 1,
        readAt: null,
        event: {
          kind: NOTIFICATION_EVENT_TYPES.INVITED,
          epicId: "epic-1",
          actorName: "Alice",
        },
      }),
    ]);
  }, origin);
}

describe("notifications.subscribe@1.2 delta reattach through the store", () => {
  let reconnectEngine: HostReconnectEngine;
  let transport: FakeStreamClient;
  let host: Y.Doc;
  let dispose: (() => void) | null;
  let deliveredSnapshotBytes: number;

  function localDoc(): Y.Doc {
    return useNotificationsStore.getState().doc;
  }

  function lastSession(): FakeSession {
    return transport.sessions[transport.sessions.length - 1];
  }

  /** The host's answer to one wire open, from the params it was offered. */
  function answerOpen(session: FakeSession, version: SchemaVersion): void {
    const offered =
      version.minor >= 2
        ? notificationsSubscribeV12.openRequestSchema.parse(
            session.wireOpen(version),
          ).stateVectorBase64
        : undefined;
    const snapshot =
      offered === undefined
        ? Y.encodeStateAsUpdate(host)
        : Y.encodeStateAsUpdate(host, decodeBase64(offered));
    deliveredSnapshotBytes = snapshot.length;
    session.deliver(
      {
        kind: "snapshot",
        meta:
          offered === undefined
            ? { schemaVersion: "1.0.0" }
            : {
                schemaVersion: "1.0.0",
                hostStateVectorBase64: encodeBase64(Y.encodeStateVector(host)),
              },
        hasBinaryPayload: true,
      },
      snapshot,
    );
  }

  /** Delivers what the client uploaded to the host, as the host would apply it. */
  function applyUploads(session: FakeSession): void {
    for (const upload of session.uploads) {
      Y.applyUpdate(host, upload);
    }
  }

  /** Ends the stream and opens a new one over the same retained store. */
  function reopen(): FakeSession {
    dispose?.();
    return openStore();
  }

  function expectConverged(): void {
    expect(entryIds(localDoc())).toEqual(entryIds(host));
    expect(encodeBase64(Y.encodeStateVector(localDoc()))).toBe(
      encodeBase64(Y.encodeStateVector(host)),
    );
  }

  function openStore(): FakeSession {
    dispose = openNotificationsStream(
      reconnectEngine,
      (callbacks) =>
        new NotificationsStreamClient({ wsStreamClient: transport, callbacks }),
      null,
    );
    return lastSession();
  }

  /** Opens the stream and completes a first, cold sync of `ids` from the host. */
  function syncColdWith(ids: ReadonlyArray<string>): FakeSession {
    for (const id of ids) {
      pushEntry(host, id, "host");
    }
    const first = openStore();
    first.open();
    answerOpen(first, V12);
    return first;
  }

  function uploadedStructs(
    session: FakeSession,
  ): ReadonlyArray<{ readonly client: number; readonly clock: number }> {
    return session.uploads.flatMap((update) =>
      Y.decodeUpdate(update).structs.map((struct) => ({
        client: struct.id.client,
        clock: struct.id.clock,
      })),
    );
  }

  beforeEach(() => {
    reconnectEngine = createHostReconnectEngine();
    transport = new FakeStreamClient();
    host = new Y.Doc();
    dispose = null;
    __resetNotificationsStoreForTests();
  });

  afterEach(() => {
    dispose?.();
    reconnectEngine.dispose();
    __resetNotificationsStoreForTests();
  });

  it("offers the held vector, read fresh at every wire open", () => {
    const first = syncColdWith(["a", "b", "c"]);
    const afterSync = first.wireOpen(V12);
    expect(afterSync).toStrictEqual({
      stateVectorBase64: encodeBase64(Y.encodeStateVector(localDoc())),
    });

    useNotificationsStore.getState().markAsRead("a");
    const afterLocalWrite = first.wireOpen(V12);
    expect(afterLocalWrite).toStrictEqual({
      stateVectorBase64: encodeBase64(Y.encodeStateVector(localDoc())),
    });
    expect(afterLocalWrite).not.toStrictEqual(afterSync);
  });

  it("sends no offer on the very first open, before anything is held", () => {
    expect(openStore().wireOpen(V12)).toStrictEqual({});
  });

  it("never offers a vector to an old or unknown negotiated version", () => {
    const first = syncColdWith(["a"]);
    for (const version of [null, V10, V11, UNKNOWN_MAJOR]) {
      expect(first.wireOpen(version)).toStrictEqual({});
    }
  });

  it("re-opens with a diff that carries only what the host gained, and uploads nothing", () => {
    syncColdWith(["a", "b", "c"]);
    pushEntry(host, "d", "host");

    const second = reopen();
    second.open();
    answerOpen(second, V12);

    expect(deliveredSnapshotBytes).toBeLessThan(
      Y.encodeStateAsUpdate(host).length,
    );
    expect(second.uploads).toHaveLength(0);
    expectConverged();
    expect(entryIds(localDoc())).toEqual(["a", "b", "c", "d"]);
  });

  it("uploads gap writes after a diff snapshot, and only those", () => {
    const first = syncColdWith(["a", "b", "c"]);
    // A synced local write, so this client's own clock is past zero.
    useNotificationsStore.getState().markAsRead("a");
    applyUploads(first);
    const syncedClock =
      Y.decodeStateVector(Y.encodeStateVector(localDoc())).get(
        localDoc().clientID,
      ) ?? 0;
    expect(syncedClock).toBeGreaterThan(0);
    // The host's own writer continues past what the client holds, so the diff
    // starts that writer at a nonzero clock.
    pushEntry(host, "from-other-device", "host");
    pushEntry(host, "from-other-device-2", "host");

    const second = reopen();
    pushEntry(localDoc(), "offline", "local");
    useNotificationsStore.getState().markAsRead("b");
    second.open();
    answerOpen(second, V12);
    applyUploads(second);

    const structs = uploadedStructs(second);
    expect(structs.length).toBeGreaterThan(0);
    for (const struct of structs) {
      expect(struct.client).toBe(localDoc().clientID);
      expect(struct.clock).toBeGreaterThanOrEqual(syncedClock);
    }
    const readAtOnHost = entryArray(host)
      .toArray()
      .find((entry) => entry.get("id") === "b")
      ?.get("readAt");
    expect(readAtOnHost).toEqual(expect.any(Number));
    expect(entryIds(host)).toEqual([
      "a",
      "b",
      "c",
      "from-other-device",
      "from-other-device-2",
      "offline",
    ]);
    expectConverged();
  });

  it("syncs an offline clear that changes no state vector, separately from writes", () => {
    syncColdWith(["a", "b", "c"]);
    const second = reopen();
    useNotificationsStore.getState().clearAll();
    expect(entryIds(localDoc())).toEqual([]);
    second.open();
    // The host holds nothing the client lacks, so its diff is empty.
    answerOpen(second, V12);
    applyUploads(second);

    expect(uploadedStructs(second)).toEqual([]);
    expect(second.uploads.length).toBeGreaterThan(0);
    expect(entryIds(host)).toEqual([]);
    expectConverged();
  });

  it("keeps a full snapshot's own reconcile when the host offers no state vector", () => {
    syncColdWith(["a", "b"]);
    const second = reopen();
    pushEntry(localDoc(), "offline", "local");
    second.open();
    // An older host (negotiated below @1.2) answers the empty open in full.
    answerOpen(second, V11);
    applyUploads(second);

    for (const struct of uploadedStructs(second)) {
      expect(struct.client).toBe(localDoc().clientID);
    }
    expect(entryIds(host)).toEqual(["a", "b", "offline"]);
    expectConverged();
  });
});
