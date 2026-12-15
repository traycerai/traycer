/**
 * `notifications.subscribe@1.2` delta reattach, driven through the REAL
 * `NotificationsStreamClient`, notifications store and `WsStreamClient` over
 * hand-driven sockets. The fake host answers each wire open the way a `@1.2`
 * host does: the full state when no vector is offered, otherwise the diff
 * against the offered vector with its own vector in the snapshot meta.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  decodeBase64,
  encodeBase64,
} from "@traycer-clients/shared/cloud-chat/bytes";
import {
  createHostReconnectEngine,
  type HostReconnectEngine,
} from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import {
  completeHandshakeServing,
  makeStubSocketFactory,
  makeStubSocketStreamClient,
  subscribeFrame,
  subscribeParams,
  type StubStreamWebSocket,
} from "@traycer-clients/shared/host-transport/__testing__/stub-stream-socket";
import { NotificationsStreamClient } from "@traycer-clients/shared/host-transport/notifications-stream-client";
import type { WsStreamClient } from "@traycer-clients/shared/host-transport/ws-stream-client";
import {
  MAX_NOTIFICATIONS_STATE_VECTOR_BYTES,
  notificationsSubscribeV12,
} from "@traycer/protocol/host/notifications/subscribe";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  NOTIFICATIONS_ARRAY_KEY,
  type NotificationRoomEntryMap,
} from "@traycer/protocol/notifications/notification-room";
import {
  __resetNotificationsStoreForTests,
  openNotificationsStream,
  useNotificationsStore,
} from "@/stores/notifications/notifications-store";
import { pushInvitedRoomEntry } from "./notification-room-entry-fixture";

const METHOD = "notifications.subscribe";
const REDIAL_BACKOFF_MS = 10;
const REDIAL_BACKOFF_MAX_MS = 1_000;
const SCHEMA_META = { schemaVersion: "1.0.0" };

function entryArray(doc: Y.Doc): Y.Array<NotificationRoomEntryMap> {
  return doc.getArray<NotificationRoomEntryMap>(NOTIFICATIONS_ARRAY_KEY);
}

function entryIds(doc: Y.Doc): string[] {
  return entryArray(doc)
    .toArray()
    .map((entry) => String(entry.get("id")))
    .sort();
}

function clockOf(doc: Y.Doc, client: number): number {
  return Y.decodeStateVector(Y.encodeStateVector(doc)).get(client) ?? 0;
}

/** The client's frames that carry a Y update, in send order. */
function uploadsOn(socket: StubStreamWebSocket): Uint8Array[] {
  const out: Uint8Array[] = [];
  socket.wire.forEach((frame, index) => {
    if (typeof frame !== "string") return;
    const envelope: unknown = JSON.parse(frame);
    const payload = socket.wire[index + 1];
    if (
      typeof envelope === "object" &&
      envelope !== null &&
      "kind" in envelope &&
      envelope.kind === "applyUpdate" &&
      payload instanceof Uint8Array
    ) {
      out.push(payload);
    }
  });
  return out;
}

function structsOf(
  update: Uint8Array,
): ReadonlyArray<{ readonly client: number; readonly clock: number }> {
  return Y.decodeUpdate(update).structs.map((struct) => ({
    client: struct.id.client,
    clock: struct.id.clock,
  }));
}

/** Bytes the state vector's leading client count takes. */
function vectorHeaderBytes(count: number): number {
  if (count < 1 << 7) return 1;
  if (count < 1 << 14) return 2;
  if (count < 1 << 21) return 3;
  return 4;
}

/**
 * Grows `doc`'s state vector to exactly `target` bytes without a write: each
 * extra writer is one tiny GC struct under its own five-byte client id, so the
 * vector gains six bytes (seven where the clock is 128 or more, which tailors
 * the length). Writer ids skip every client the doc already holds.
 */
function growVectorTo(doc: Y.Doc, target: number): void {
  const vector = Y.encodeStateVector(doc);
  const held = Y.decodeStateVector(vector);
  const baseBytes = vector.length - vectorHeaderBytes(held.size);
  for (let writers = Math.floor(target / 6); writers >= 0; writers--) {
    const spare =
      target - vectorHeaderBytes(held.size + writers) - baseBytes - 6 * writers;
    if (spare < 0 || spare > writers) continue;
    let next = 300_000_000;
    for (let added = 0; added < writers; added++) {
      while (held.has(next)) next++;
      doc.store.clients.set(next, [
        new Y.GC(Y.createID(next, 0), added < spare ? 128 : 1),
      ]);
      next++;
    }
    return;
  }
  throw new Error(`no writer count reaches ${target} vector bytes`);
}

describe("notifications.subscribe@1.2 delta reattach through the store", () => {
  let reconnectEngine: HostReconnectEngine;
  let transport: WsStreamClient<HostStreamRpcRegistry>;
  let sockets: StubStreamWebSocket[];
  let host: Y.Doc;
  let dispose: (() => void) | null;

  function localDoc(): Y.Doc {
    return useNotificationsStore.getState().doc;
  }

  function currentSocket(): StubStreamWebSocket {
    return sockets[sockets.length - 1];
  }

  function openStore(): void {
    dispose = openNotificationsStream(
      reconnectEngine,
      (callbacks) =>
        new NotificationsStreamClient({ wsStreamClient: transport, callbacks }),
      null,
    );
  }

  /** Completes the handshake of the newest socket against a host serving `minor`. */
  function connect(minor: number): StubStreamWebSocket {
    const socket = currentSocket();
    completeHandshakeServing(socket, METHOD, { major: 1, minor });
    return socket;
  }

  /** Drops the physical socket and lets the transport redial. */
  function redial(minor: number): StubStreamWebSocket {
    const dialed = sockets.length;
    currentSocket().fireClose(1006, "physical connection lost");
    // Past the transport's whole backoff ladder: a reopen that never got a
    // snapshot has already escalated it.
    vi.advanceTimersByTime(REDIAL_BACKOFF_MAX_MS);
    expect(sockets).toHaveLength(dialed + 1);
    return connect(minor);
  }

  /** The open request the socket's subscribe frame carried. */
  function offerOn(socket: StubStreamWebSocket): string | undefined {
    return notificationsSubscribeV12.openRequestSchema.parse(
      subscribeParams(socket),
    ).stateVectorBase64;
  }

  /**
   * Answers the socket's open like the host: the diff against an offered
   * vector, else the full state. Returns the snapshot bytes sent.
   */
  function answer(socket: StubStreamWebSocket): Uint8Array {
    const offered = offerOn(socket);
    const bytes =
      offered === undefined
        ? Y.encodeStateAsUpdate(host)
        : Y.encodeStateAsUpdate(host, decodeBase64(offered));
    socket.fireText({
      kind: "snapshot",
      meta:
        offered === undefined
          ? SCHEMA_META
          : {
              ...SCHEMA_META,
              hostStateVectorBase64: encodeBase64(Y.encodeStateVector(host)),
            },
      hasBinaryPayload: true,
    });
    socket.fireBinary(bytes);
    return bytes;
  }

  function deliverUpdate(socket: StubStreamWebSocket, bytes: Uint8Array): void {
    socket.fireText({ kind: "update", hasBinaryPayload: true });
    socket.fireBinary(bytes);
  }

  /** What the host does with what the client uploaded on `socket`. */
  function applyUploads(socket: StubStreamWebSocket): void {
    for (const upload of uploadsOn(socket)) {
      Y.applyUpdate(host, upload);
    }
  }

  function expectConverged(): void {
    expect(entryIds(localDoc())).toEqual(entryIds(host));
    expect(encodeBase64(Y.encodeStateVector(localDoc()))).toBe(
      encodeBase64(Y.encodeStateVector(host)),
    );
  }

  /** Opens the stream cold and syncs the host's `ids` in full. */
  function syncColdWith(ids: ReadonlyArray<string>): StubStreamWebSocket {
    for (const id of ids) {
      pushInvitedRoomEntry(host, id, "host");
    }
    openStore();
    const socket = connect(2);
    expect(subscribeParams(socket)).toStrictEqual({});
    answer(socket);
    return socket;
  }

  /** Syncs a, b and c, then has the host delete b and the client learn it live. */
  function syncWithDeleteHeldOnBothSides(): void {
    syncColdWith(["a", "b", "c"]);
    const hostUpdates: Uint8Array[] = [];
    host.on("update", (update: Uint8Array) => {
      hostUpdates.push(update);
    });
    host.transact(() => {
      entryArray(host).delete(1, 1);
    }, "host");
    deliverUpdate(currentSocket(), hostUpdates[0]);
    expect(entryIds(localDoc())).toEqual(["a", "c"]);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    const harness = makeStubSocketFactory();
    sockets = harness.sockets;
    transport = makeStubSocketStreamClient(harness.factory);
    reconnectEngine = createHostReconnectEngine();
    host = new Y.Doc();
    dispose = null;
    __resetNotificationsStoreForTests();
  });

  afterEach(() => {
    dispose?.();
    transport.close("test-complete");
    reconnectEngine.dispose();
    vi.useRealTimers();
    __resetNotificationsStoreForTests();
  });

  it("opens cold, then offers the vector the replica holds at each physical reopen", () => {
    syncColdWith(["a", "b", "c"]);
    // A synced local write, so this client's own clock is past zero.
    useNotificationsStore.getState().markAsRead("a");
    applyUploads(currentSocket());
    pushInvitedRoomEntry(host, "d", "host");
    const fullBytes = Y.encodeStateAsUpdate(host).length;

    const second = redial(2);
    const firstOffer = offerOn(second);
    expect(firstOffer).toBe(encodeBase64(Y.encodeStateVector(localDoc())));
    expect(clockOf(localDoc(), localDoc().clientID)).toBeGreaterThan(0);

    const diff = answer(second);
    // Only the host's new entry travels, and the client has nothing to add.
    expect(diff.length).toBeLessThan(fullBytes);
    expect(
      structsOf(diff).every((struct) => struct.client === host.clientID),
    ).toBe(true);
    expect(uploadsOn(second)).toHaveLength(0);
    expect(useNotificationsStore.getState().snapshotMeta).toStrictEqual(
      SCHEMA_META,
    );
    expectConverged();

    // The replica moved while this subscription stayed live: the next reopen
    // must offer the moved vector, not the one read at the last open.
    useNotificationsStore.getState().markAsRead("b");
    const third = redial(2);
    expect(offerOn(third)).toBe(encodeBase64(Y.encodeStateVector(localDoc())));
    expect(offerOn(third)).not.toBe(firstOffer);
  });

  it("uploads only the writes made while the socket was down", () => {
    const first = syncColdWith(["a", "b", "c"]);
    useNotificationsStore.getState().markAsRead("a");
    applyUploads(first);
    const syncedClock = clockOf(localDoc(), localDoc().clientID);
    expect(syncedClock).toBeGreaterThan(0);
    // The host's writer continues past what the client holds, so the diff
    // starts that writer at a nonzero clock.
    pushInvitedRoomEntry(host, "from-other-device", "host");
    pushInvitedRoomEntry(host, "from-other-device-2", "host");

    first.fireClose(1006, "physical connection lost");
    // Written while the transport is reconnecting: it drops them on the floor.
    pushInvitedRoomEntry(localDoc(), "offline", "local");
    useNotificationsStore.getState().markAsRead("b");
    expect(uploadsOn(first)).toHaveLength(1);
    vi.advanceTimersByTime(REDIAL_BACKOFF_MS);
    const second = connect(2);

    expect(offerOn(second)).toBe(encodeBase64(Y.encodeStateVector(localDoc())));
    const diff = answer(second);
    // A real diff: host structs only, none of the client's gap writes.
    expect(structsOf(diff).length).toBeGreaterThan(0);
    expect(
      structsOf(diff).every((struct) => struct.client === host.clientID),
    ).toBe(true);
    applyUploads(second);

    const structs = uploadsOn(second).flatMap(structsOf);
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

  it("syncs a clear made while down, which changes no state vector", () => {
    const first = syncColdWith(["a", "b", "c"]);
    first.fireClose(1006, "physical connection lost");
    useNotificationsStore.getState().clearAll();
    expect(entryIds(localDoc())).toEqual([]);
    vi.advanceTimersByTime(REDIAL_BACKOFF_MS);
    const second = connect(2);

    const offered = offerOn(second);
    expect(offered).toBe(encodeBase64(Y.encodeStateVector(host)));
    const diff = answer(second);
    // The host holds nothing the client lacks: a diff with no structs at all.
    expect(structsOf(diff)).toEqual([]);
    applyUploads(second);

    // The delete rides the delete set of an update that carries no structs.
    const uploads = uploadsOn(second);
    expect(uploads.length).toBeGreaterThan(0);
    expect(uploads.flatMap(structsOf)).toEqual([]);
    expect(entryIds(host)).toEqual([]);
    expectConverged();
  });

  it("opens an older host without an offer, reconciles its full snapshot, and offers again at @1.2", () => {
    syncColdWith(["a", "b"]);
    const afterFirst = currentSocket();
    afterFirst.fireClose(1006, "physical connection lost");
    pushInvitedRoomEntry(localDoc(), "offline", "local");
    vi.advanceTimersByTime(REDIAL_BACKOFF_MS);
    const older = connect(1);

    expect(subscribeFrame(older).schemaVersion).toEqual({ major: 1, minor: 1 });
    expect(subscribeParams(older)).toStrictEqual({});
    answer(older);
    applyUploads(older);
    // The full snapshot carries every clock, so only the offline write goes up.
    for (const struct of uploadsOn(older).flatMap(structsOf)) {
      expect(struct.client).toBe(localDoc().clientID);
    }
    expect(entryIds(host)).toEqual(["a", "b", "offline"]);
    expectConverged();

    const upgraded = redial(2);
    expect(subscribeFrame(upgraded).schemaVersion).toEqual({
      major: 1,
      minor: 2,
    });
    expect(offerOn(upgraded)).toBe(
      encodeBase64(Y.encodeStateVector(localDoc())),
    );
  });

  it("never claims clocks it has not integrated", () => {
    syncColdWith(["a"]);
    const integrated = clockOf(host, host.clientID);
    const updates: Uint8Array[] = [];
    host.on("update", (update: Uint8Array) => {
      updates.push(update);
    });
    pushInvitedRoomEntry(host, "missed", "host");
    pushInvitedRoomEntry(host, "late", "host");

    // Only the second update arrives: its predecessor is missing, so Yjs holds
    // it as pending rather than integrating it.
    deliverUpdate(currentSocket(), updates[1]);
    expect(entryIds(localDoc())).toEqual(["a"]);

    const second = redial(2);
    const offered = Y.decodeStateVector(decodeBase64(String(offerOn(second))));
    expect(offered.get(host.clientID)).toBe(integrated);

    answer(second);
    expect(entryIds(localDoc())).toEqual(["a", "late", "missed"]);
    expectConverged();
  });

  it("offers a vector of exactly the cap and falls back to a full open once a writer takes it past", () => {
    syncColdWith(["a"]);
    growVectorTo(localDoc(), MAX_NOTIFICATIONS_STATE_VECTOR_BYTES);
    expect(Y.encodeStateVector(localDoc()).length).toBe(
      MAX_NOTIFICATIONS_STATE_VECTOR_BYTES,
    );
    expect(offerOn(redial(2))).toBe(
      encodeBase64(Y.encodeStateVector(localDoc())),
    );

    // One more writer takes the vector over the cap.
    const held = Y.decodeStateVector(Y.encodeStateVector(localDoc()));
    let extra = 400_000_000;
    while (held.has(extra)) extra++;
    localDoc().store.clients.set(extra, [new Y.GC(Y.createID(extra, 0), 1)]);
    expect(Y.encodeStateVector(localDoc()).length).toBeGreaterThan(
      MAX_NOTIFICATIONS_STATE_VECTOR_BYTES,
    );
    expect(subscribeParams(redial(2))).toStrictEqual({});
  });

  it("sends no upload when the current replica already holds the host's deletes", () => {
    syncWithDeleteHeldOnBothSides();

    const second = redial(2);
    const diff = answer(second);

    // Both sides hold the same delete set: nothing is left to say upstream,
    // though the client's own encoding of it is not empty.
    expect(structsOf(diff)).toEqual([]);
    expect(uploadsOn(second)).toHaveLength(0);
    expectConverged();
  });

  it("reconciles a warm 1.1 full snapshot against its encoded clocks, even when both sides hold the deletes", () => {
    syncWithDeleteHeldOnBothSides();

    // A host serving @1.1 takes no offer and answers in full.
    const second = redial(1);
    const full = answer(second);

    // Exactly what the full snapshot's own clocks leave to say: the delete set
    // is not empty, so it goes up though the host already holds it.
    const expected = Y.encodeStateAsUpdate(
      localDoc(),
      Y.encodeStateVectorFromUpdate(full),
    );
    expect(expected.length).toBeGreaterThan(2);
    const uploads = uploadsOn(second);
    expect(uploads).toHaveLength(1);
    expect(Buffer.compare(uploads[0], expected)).toBe(0);
  });

  describe("with a third writer whose prefix is missing", () => {
    let writes: Uint8Array[];
    let writerId: number;

    function writerClocks(update: Uint8Array): number[] {
      return structsOf(update)
        .filter((struct) => struct.client === writerId)
        .map((struct) => struct.clock)
        .sort((x, y) => x - y);
    }

    beforeEach(() => {
      // One struct per write, so the writer's clocks are exactly 0, 1 and 2.
      const writer = new Y.Doc();
      writerId = writer.clientID;
      writes = [];
      writer.on("update", (update: Uint8Array) => {
        writes.push(update);
      });
      for (let clock = 0; clock < 3; clock++) {
        writer.getMap<number>("w").set(`k${clock}`, clock);
      }
    });

    it("integrates nothing and echoes nothing when the host's write has no prefix anywhere", () => {
      syncColdWith(["a"]);
      // The host holds the writer's second write, pending. Its first write is
      // nowhere, and the client has neither.
      Y.applyUpdate(host, writes[1]);
      expect(clockOf(host, writerId)).toBe(0);

      const second = redial(2);
      const diff = answer(second);

      expect(writerClocks(diff)).toEqual([1]);
      expect(clockOf(localDoc(), writerId)).toBe(0);
      expect(uploadsOn(second)).toHaveLength(0);

      // Another reopen with the prefix still missing sends nothing either.
      const third = redial(2);
      answer(third);
      expect(clockOf(localDoc(), writerId)).toBe(0);
      expect(uploadsOn(third)).toHaveLength(0);
    });

    it("forwards a pending write the host has never seen", () => {
      syncColdWith(["a"]);
      deliverUpdate(currentSocket(), writes[1]);

      const second = redial(2);
      answer(second);

      expect(uploadsOn(second).flatMap(structsOf)).toContainEqual({
        client: writerId,
        clock: 1,
      });
    });

    it("fills the hole below a later write only the host holds", () => {
      syncColdWith(["a"]);
      // Neither side has the writer's first write: the host holds the third
      // pending, the client the second.
      Y.applyUpdate(host, writes[2]);
      deliverUpdate(currentSocket(), writes[1]);

      const second = redial(2);
      const diff = answer(second);
      applyUploads(second);

      expect(writerClocks(diff)).toEqual([2]);
      expect(uploadsOn(second).flatMap(structsOf)).toContainEqual({
        client: writerId,
        clock: 1,
      });
      // The missing first write reaches both, and everything integrates.
      Y.applyUpdate(host, writes[0]);
      deliverUpdate(second, writes[0]);
      expectConverged();
    });

    it("still uploads a local delete while the host holds a pending write", () => {
      const first = syncColdWith(["a", "b"]);
      Y.applyUpdate(host, writes[1]);
      first.fireClose(1006, "physical connection lost");
      useNotificationsStore.getState().clearAll();
      vi.advanceTimersByTime(REDIAL_BACKOFF_MS);
      const second = connect(2);

      answer(second);
      applyUploads(second);

      expect(uploadsOn(second).length).toBeGreaterThan(0);
      expect(entryIds(host)).toEqual([]);
    });
  });

  it("detaches the old stream when the store is reset, and never rebinds it", () => {
    const first = syncColdWith(["a", "b"]);
    const uploadsBefore = uploadsOn(first).length;
    const dialed = sockets.length;

    useNotificationsStore.getState().reset();

    // The old subscription's frames and local writes touch nothing now.
    deliverUpdate(first, Y.encodeStateAsUpdate(host));
    pushInvitedRoomEntry(localDoc(), "after-reset", "local");
    expect(entryIds(localDoc())).toEqual(["after-reset"]);
    expect(uploadsOn(first)).toHaveLength(uploadsBefore);
    expect(useNotificationsStore.getState().snapshotMeta).toBeNull();

    // Losing the old socket does not redial it.
    first.fireClose(1006, "physical connection lost");
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(dialed);

    // A stream opened after the reset starts from the new, empty replica.
    useNotificationsStore.getState().reset();
    dispose = null;
    openStore();
    expect(subscribeParams(connect(2))).toStrictEqual({});
  });
});
