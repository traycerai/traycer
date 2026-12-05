/**
 * The rooms replica's `bodySyncingByArtifactId` slice (O3): `room-body-sync`
 * marks a READY room's artifacts as syncing, and every path that forgets the
 * served body forgets the mark with it.
 */
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type {
  ProjectionSink,
  RuntimeEnvironment,
} from "@traycer-clients/shared/replica-runtime";
import { createArtifactRoomTier } from "../artifact-room-tier";
import {
  createEpicRoomsReplica,
  type EpicRoomsReplica,
} from "../epic-rooms-replica";
import type { EpicRoomsProjection } from "../epic-runtime-projection";
import { EMPTY_ROOMS_PROJECTION } from "../epic-runtime-projection";
import type { EpicSessionFacts } from "../session-facts";
import type { EpicRoomEvent } from "../epic-runtime-events";
import { encodeDocStateVectorBase64 } from "../dirty-watermark";

const ROOM = "room-1";
const OTHER_ROOM = "room-2";
const ARTIFACT_A = "artifact-a";
const ARTIFACT_B = "artifact-b";

const environment: RuntimeEnvironment = {
  clock: { now: () => 0 },
  scheduler: {
    schedule: () => ({ cancel: () => {} }),
    scheduleMicrotask: (callback) => callback(),
  },
  logger: { debug: () => {}, warn: () => {}, error: () => {} },
};

const session: EpicSessionFacts = {
  transportStatus: () => "open",
  permissionRole: () => "owner",
  writeGateRole: () => "owner",
  isWritableRole: () => true,
  hasFreshRootSnapshotForOpenCycle: () => true,
  canSendBodyWrites: () => true,
  degradedReason: () => null,
};

function snapshotEvent(
  roomId: string,
): Extract<EpicRoomEvent, { kind: "room-snapshot" }> {
  const doc = new Y.Doc();
  doc.getText("body").insert(0, "hello");
  const update = Y.encodeStateAsUpdate(doc);
  const hostStateVectorBase64 = encodeDocStateVectorBase64(doc);
  doc.destroy();
  return {
    kind: "room-snapshot",
    artifactRoomId: roomId,
    update,
    hostStateVectorBase64,
    seed: "full",
    docGuid: null,
  };
}

function makeReplica(retainBodySyncOnSeed: boolean) {
  let projection: EpicRoomsProjection = EMPTY_ROOMS_PROJECTION;
  let publishes = 0;
  const sink: ProjectionSink<EpicRoomsProjection> = {
    read: () => projection,
    publish: (next) => {
      projection = next;
      publishes += 1;
    },
    transact: (body) => body(),
    revision: () => publishes,
  };
  const tier = createArtifactRoomTier({
    environment,
    session,
    send: () => ({ kind: "sent" }),
    onDivergenceChanged: () => undefined,
    isDisposed: () => false,
    budget: null,
  });
  const replica = createEpicRoomsReplica({
    environment,
    retainBodySyncOnSeed,
    session,
    tier,
    sink,
    publishDivergence: () => undefined,
    isDisposed: () => false,
    artifactIdsForRoom: (roomId) =>
      roomId === ROOM ? [ARTIFACT_A, ARTIFACT_B] : [],
  });
  return {
    replica,
    syncing: () =>
      Object.keys(projection.artifactRooms.bodySyncingByArtifactId).sort(),
    positions: () =>
      projection.artifactRooms.bodyPublishedSeqByArtifactId ?? {},
    publishes: () => publishes,
    dispose: () => tier.dispose(),
  };
}

const disposers: Array<() => void> = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
});

function readyRoom() {
  const harness = makeReplica(false);
  disposers.push(harness.dispose);
  harness.replica.apply(snapshotEvent(ROOM));
  return harness;
}

function bodySync(state: "syncing" | "synced", roomId: string): EpicRoomEvent {
  return { kind: "room-body-sync", artifactRoomId: roomId, state };
}

it("serves a late takeover watch from current authority and fences it on reset", async () => {
  const { replica, dispose } = makeReplica(false);
  disposers.push(dispose);
  replica.acquireLease(ROOM);
  const frame = { ...snapshotEvent(ROOM), docGuid: "named-authority" };
  replica.apply(frame);

  const first = await replica.readTakeoverSeed(ROOM, null);
  expect(first).toMatchObject({ generation: 1, docGuid: frame.docGuid });
  expect(first?.update).toEqual(frame.update);
  await replica.readTakeoverSeed(ROOM, "release");
  replica.apply({
    kind: "room-body-attachment",
    artifactRoomId: ROOM,
    state: "reset",
  });
  const awaitingFresh = replica.readTakeoverSeed(ROOM, null);
  const fresh = { ...snapshotEvent(ROOM), docGuid: "replacement-authority" };
  replica.apply(fresh);
  await expect(awaitingFresh).resolves.toMatchObject({
    generation: 2,
    docGuid: fresh.docGuid,
    update: fresh.update,
  });
});

describe("rooms replica bodySyncingByArtifactId", () => {
  it("retains a computer body's syncing state across an attachment reset", () => {
    const { replica, syncing } = readyRoom();
    replica.apply(bodySync("syncing", ROOM));
    replica.apply({
      kind: "room-body-attachment",
      artifactRoomId: ROOM,
      state: "reset",
    });
    expect(syncing()).toEqual([ARTIFACT_A, ARTIFACT_B]);
    replica.apply(bodySync("synced", ROOM));
    expect(syncing()).toEqual([]);
  });
  it("a legacy replica ignores an early frame and accepts the post-seed restatement", () => {
    const harness = makeReplica(false);
    disposers.push(harness.dispose);
    harness.replica.apply(bodySync("syncing", ROOM));
    expect(harness.syncing()).toEqual([]);
    harness.replica.apply(snapshotEvent(ROOM));
    expect(harness.syncing()).toEqual([]);
    harness.replica.apply(bodySync("syncing", ROOM));
    expect(harness.syncing()).toEqual([ARTIFACT_A, ARTIFACT_B]);
  });

  it("drops a pre-seed pool signal when permission is lost", () => {
    const harness = makeReplica(true);
    disposers.push(harness.dispose);
    harness.replica.apply(bodySync("syncing", ROOM));
    expect(harness.syncing()).toEqual([ARTIFACT_A, ARTIFACT_B]);
    expect(harness.replica.dropAllOnViewerDowngrade()).toBe(true);
    expect(harness.syncing()).toEqual([]);
  });

  it("publishes removal of an early signal on repeated unavailable", () => {
    const harness = makeReplica(true);
    disposers.push(harness.dispose);
    const unavailable = {
      kind: "room-availability",
      artifactRoomId: ROOM,
      availability: "retrying",
    } as const;
    harness.replica.apply(unavailable);
    harness.replica.apply(bodySync("syncing", ROOM));
    expect(harness.syncing()).toEqual([ARTIFACT_A, ARTIFACT_B]);
    harness.replica.apply(unavailable);
    expect(harness.syncing()).toEqual([]);
  });

  it("syncing on a ready room marks every artifact of the room; synced removes them", () => {
    const { replica, syncing } = readyRoom();
    replica.apply(bodySync("syncing", ROOM));
    expect(syncing()).toEqual([ARTIFACT_A, ARTIFACT_B]);
    replica.apply(bodySync("synced", ROOM));
    expect(syncing()).toEqual([]);
  });

  it("a snapshot clears it: the host re-states the state after each seed", () => {
    const { replica, syncing } = readyRoom();
    replica.apply(bodySync("syncing", ROOM));
    replica.apply(snapshotEvent(ROOM));
    expect(syncing()).toEqual([]);
  });

  it("a non-ready availability clears it", () => {
    const { replica, syncing } = readyRoom();
    replica.apply(bodySync("syncing", ROOM));
    replica.apply({
      kind: "room-availability",
      artifactRoomId: ROOM,
      availability: "retrying",
    });
    expect(syncing()).toEqual([]);
  });

  it("reset clears it", () => {
    const { replica, syncing } = readyRoom();
    replica.apply(bodySync("syncing", ROOM));
    replica.reset({ origin: "authority", reason: "authority-epoch-changed" });
    expect(syncing()).toEqual([]);
  });

  it("dropAllOnViewerDowngrade clears it, and a later republish does not bring it back", () => {
    const { replica, syncing } = readyRoom();
    replica.apply(bodySync("syncing", ROOM));
    expect(replica.dropAllOnViewerDowngrade()).toBe(true);
    expect(syncing()).toEqual([]);
    replica.republishAvailability();
    expect(syncing()).toEqual([]);
  });

  it("is ignored for a room that is not ready", () => {
    const { replica, syncing } = readyRoom();
    replica.apply(bodySync("syncing", OTHER_ROOM));
    expect(syncing()).toEqual([]);
    replica.apply({
      kind: "room-availability",
      artifactRoomId: ROOM,
      availability: "retrying",
    });
    replica.apply(bodySync("syncing", ROOM));
    expect(syncing()).toEqual([]);
  });

  it("a repeat of the state already shown does not publish", () => {
    const { replica, publishes } = readyRoom();
    replica.apply(bodySync("syncing", ROOM));
    const afterFirst = publishes();
    replica.apply(bodySync("syncing", ROOM));
    expect(publishes()).toBe(afterFirst);
    replica.apply(bodySync("synced", ROOM));
    const afterSynced = publishes();
    expect(afterSynced).toBeGreaterThan(afterFirst);
    replica.apply(bodySync("synced", ROOM));
    expect(publishes()).toBe(afterSynced);
  });
});

describe("rooms replica seed position", () => {
  const GUID = "named-authority";

  function positionedRoom(publishedSeq: number | undefined) {
    const harness = makeReplica(false);
    disposers.push(harness.dispose);
    harness.replica.acquireLease(ROOM);
    harness.replica.apply({
      ...snapshotEvent(ROOM),
      docGuid: GUID,
      ...(publishedSeq === undefined ? {} : { publishedSeq }),
    });
    return harness;
  }

  function refresh(
    docGuid: string,
    publishedSeq: number | undefined,
  ): EpicRoomEvent {
    return {
      kind: "room-update",
      artifactRoomId: ROOM,
      update: Y.encodeStateAsUpdate(new Y.Doc()),
      hostStateVectorBase64: null,
      docGuid,
      ...(publishedSeq === undefined ? {} : { publishedSeq }),
    };
  }

  async function seedPosition(
    replica: EpicRoomsReplica,
  ): Promise<number | undefined> {
    const seed = await replica.readTakeoverSeed(ROOM, null);
    await replica.readTakeoverSeed(ROOM, "release");
    return seed?.publishedSeq;
  }

  it("stores the seed's position with its proof, returns it with the seed and publishes it", async () => {
    const { replica, positions } = positionedRoom(4);
    expect(positions()).toEqual({ [ARTIFACT_A]: 4, [ARTIFACT_B]: 4 });
    expect(await seedPosition(replica)).toBe(4);
  });

  it("raises it on an empty refresh of the same document, and never lowers it", async () => {
    const { replica, positions, publishes } = positionedRoom(4);
    replica.apply(refresh(GUID, 7));
    expect(positions()).toEqual({ [ARTIFACT_A]: 7, [ARTIFACT_B]: 7 });
    expect(await seedPosition(replica)).toBe(7);
    const published = publishes();
    replica.apply(refresh(GUID, 3));
    replica.apply(refresh(GUID, undefined));
    expect(publishes()).toBe(published);
    expect(await seedPosition(replica)).toBe(7);
  });

  it("raises a seed that stated none", async () => {
    const { replica, positions } = positionedRoom(undefined);
    expect(positions()).toEqual({});
    expect(await seedPosition(replica)).toBeUndefined();
    replica.apply(refresh(GUID, 2));
    expect(await seedPosition(replica)).toBe(2);
  });

  it("does not raise it on a refresh naming another document", async () => {
    const { replica, positions } = positionedRoom(4);
    replica.apply(refresh("superseded-authority", 9));
    expect(positions()).toEqual({ [ARTIFACT_A]: 4, [ARTIFACT_B]: 4 });
    expect(await seedPosition(replica)).toBe(4);
  });

  it("does not carry a refresh across a seed generation", async () => {
    const { replica, positions } = positionedRoom(4);
    replica.apply({
      kind: "room-body-attachment",
      artifactRoomId: ROOM,
      state: "reset",
    });
    expect(positions()).toEqual({});
    replica.apply(refresh(GUID, 9));
    replica.apply({ ...snapshotEvent(ROOM), docGuid: GUID });
    expect(positions()).toEqual({});
    const seed = await replica.readTakeoverSeed(ROOM, null);
    expect(seed).toMatchObject({ generation: 2, docGuid: GUID });
    expect(seed?.publishedSeq).toBeUndefined();
  });
});
