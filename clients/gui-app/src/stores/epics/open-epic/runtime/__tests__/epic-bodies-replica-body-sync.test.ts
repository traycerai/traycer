import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type {
  ProjectionSink,
  RuntimeEnvironment,
} from "@traycer-clients/shared/replica-runtime";
import { createArtifactBodyTier } from "../artifact-body-tier";
import {
  createEpicBodiesReplica,
  type EpicBodiesReplica,
} from "../epic-bodies-replica";
import type { EpicRoomsProjection } from "../epic-runtime-projection";
import { EMPTY_ROOMS_PROJECTION } from "../epic-runtime-projection";
import type { EpicSessionFacts } from "../session-facts";
import type { EpicRoomEvent } from "../epic-runtime-events";
import { encodeDocStateVectorBase64 } from "../dirty-watermark";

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
  artifactId: string,
): Extract<EpicRoomEvent, { kind: "room-snapshot" }> {
  const doc = new Y.Doc();
  doc.getText("body").insert(0, "hello");
  const update = Y.encodeStateAsUpdate(doc);
  const hostStateVectorBase64 = encodeDocStateVectorBase64(doc);
  doc.destroy();
  return {
    kind: "room-snapshot",
    artifactRoomId: artifactId,
    update,
    hostStateVectorBase64,
    seed: "full",
    docGuid: `guid-${artifactId}`,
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
  const tier = createArtifactBodyTier({
    environment,
    session,
    send: () => ({ kind: "sent" }),
    onDivergenceChanged: () => undefined,
    isDisposed: () => false,
    budget: null,
  });
  const replica = createEpicBodiesReplica({
    environment,
    retainBodySyncOnSeed,
    session,
    tier,
    sink,
    publishDivergence: () => undefined,
    isDisposed: () => false,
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

function readyBody() {
  const harness = makeReplica(false);
  disposers.push(harness.dispose);
  harness.replica.apply(snapshotEvent(ARTIFACT_A));
  return harness;
}

function bodySync(
  state: "syncing" | "synced",
  artifactId: string,
): EpicRoomEvent {
  return { kind: "room-body-sync", artifactRoomId: artifactId, state };
}

it("serves a late takeover watch from current authority and fences it on reset", async () => {
  const { replica, dispose } = makeReplica(false);
  disposers.push(dispose);
  replica.acquireLease(ARTIFACT_A);
  const frame = { ...snapshotEvent(ARTIFACT_A), docGuid: "named-authority" };
  replica.apply(frame);

  const first = await replica.readTakeoverSeed(ARTIFACT_A, null);
  expect(first).toMatchObject({ generation: 1, docGuid: frame.docGuid });
  expect(first?.update).toEqual(frame.update);
  await replica.readTakeoverSeed(ARTIFACT_A, "release");
  replica.apply({
    kind: "room-body-attachment",
    artifactRoomId: ARTIFACT_A,
    state: "reset",
  });
  const awaitingFresh = replica.readTakeoverSeed(ARTIFACT_A, null);
  const fresh = {
    ...snapshotEvent(ARTIFACT_A),
    docGuid: "replacement-authority",
  };
  replica.apply(fresh);
  await expect(awaitingFresh).resolves.toMatchObject({
    generation: 2,
    docGuid: fresh.docGuid,
    update: fresh.update,
  });
});

describe("bodies replica bodySyncingByArtifactId", () => {
  it("retains a computer body's syncing state across an attachment reset", () => {
    const { replica, syncing } = readyBody();
    replica.apply(bodySync("syncing", ARTIFACT_A));
    replica.apply({
      kind: "room-body-attachment",
      artifactRoomId: ARTIFACT_A,
      state: "reset",
    });
    expect(syncing()).toEqual([ARTIFACT_A]);
    replica.apply(bodySync("synced", ARTIFACT_A));
    expect(syncing()).toEqual([]);
  });

  it("a non-pool replica ignores an early frame and accepts the post-seed restatement", () => {
    const harness = makeReplica(false);
    disposers.push(harness.dispose);
    harness.replica.apply(bodySync("syncing", ARTIFACT_A));
    expect(harness.syncing()).toEqual([]);
    harness.replica.apply(snapshotEvent(ARTIFACT_A));
    expect(harness.syncing()).toEqual([]);
    harness.replica.apply(bodySync("syncing", ARTIFACT_A));
    expect(harness.syncing()).toEqual([ARTIFACT_A]);
  });

  it("drops a pre-seed pool signal when permission is lost", () => {
    const harness = makeReplica(true);
    disposers.push(harness.dispose);
    harness.replica.apply(bodySync("syncing", ARTIFACT_A));
    expect(harness.syncing()).toEqual([ARTIFACT_A]);
    expect(harness.replica.dropAllOnViewerDowngrade()).toBe(true);
    expect(harness.syncing()).toEqual([]);
  });

  it("publishes removal of an early signal on repeated unavailable", () => {
    const harness = makeReplica(true);
    disposers.push(harness.dispose);
    const unavailable = {
      kind: "room-availability",
      artifactRoomId: ARTIFACT_A,
      availability: "retrying",
    } as const;
    harness.replica.apply(unavailable);
    harness.replica.apply(bodySync("syncing", ARTIFACT_A));
    expect(harness.syncing()).toEqual([ARTIFACT_A]);
    harness.replica.apply(unavailable);
    expect(harness.syncing()).toEqual([]);
  });

  it("tracks syncing per artifact independently without cross-artifact fan-out", () => {
    const { replica, syncing } = readyBody();
    replica.apply(snapshotEvent(ARTIFACT_B));
    replica.apply(bodySync("syncing", ARTIFACT_A));
    expect(syncing()).toEqual([ARTIFACT_A]);
    replica.apply(bodySync("syncing", ARTIFACT_B));
    expect(syncing()).toEqual([ARTIFACT_A, ARTIFACT_B]);
    replica.apply(bodySync("synced", ARTIFACT_A));
    expect(syncing()).toEqual([ARTIFACT_B]);
    replica.apply(bodySync("synced", ARTIFACT_B));
    expect(syncing()).toEqual([]);
  });

  it("a non-pool snapshot clears the sync state until the host restates it", () => {
    const { replica, syncing } = readyBody();
    replica.apply(bodySync("syncing", ARTIFACT_A));
    replica.apply(snapshotEvent(ARTIFACT_A));
    expect(syncing()).toEqual([]);
  });

  it("a non-ready availability clears it", () => {
    const { replica, syncing } = readyBody();
    replica.apply(bodySync("syncing", ARTIFACT_A));
    replica.apply({
      kind: "room-availability",
      artifactRoomId: ARTIFACT_A,
      availability: "retrying",
    });
    expect(syncing()).toEqual([]);
  });

  it("reset clears it", () => {
    const { replica, syncing } = readyBody();
    replica.apply(bodySync("syncing", ARTIFACT_A));
    replica.reset({ origin: "authority", reason: "authority-epoch-changed" });
    expect(syncing()).toEqual([]);
  });

  it("dropAllOnViewerDowngrade clears it, and a later republish does not bring it back", () => {
    const { replica, syncing } = readyBody();
    replica.apply(bodySync("syncing", ARTIFACT_A));
    expect(replica.dropAllOnViewerDowngrade()).toBe(true);
    expect(syncing()).toEqual([]);
    replica.republishAvailability();
    expect(syncing()).toEqual([]);
  });

  it("a non-pool replica ignores sync state for a body that is not ready", () => {
    const { replica, syncing } = readyBody();
    replica.apply(bodySync("syncing", ARTIFACT_B));
    expect(syncing()).toEqual([]);
    replica.apply({
      kind: "room-availability",
      artifactRoomId: ARTIFACT_A,
      availability: "retrying",
    });
    replica.apply(bodySync("syncing", ARTIFACT_A));
    expect(syncing()).toEqual([]);
  });

  it("a repeat of the state already shown does not publish", () => {
    const { replica, publishes } = readyBody();
    replica.apply(bodySync("syncing", ARTIFACT_A));
    const afterFirst = publishes();
    replica.apply(bodySync("syncing", ARTIFACT_A));
    expect(publishes()).toBe(afterFirst);
    replica.apply(bodySync("synced", ARTIFACT_A));
    const afterSynced = publishes();
    expect(afterSynced).toBeGreaterThan(afterFirst);
    replica.apply(bodySync("synced", ARTIFACT_A));
    expect(publishes()).toBe(afterSynced);
  });
});

describe("bodies replica seed position", () => {
  const GUID = "named-authority";

  function positionedBody(publishedSeq: number | undefined) {
    const harness = makeReplica(false);
    disposers.push(harness.dispose);
    harness.replica.acquireLease(ARTIFACT_A);
    harness.replica.apply({
      ...snapshotEvent(ARTIFACT_A),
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
      artifactRoomId: ARTIFACT_A,
      update: Y.encodeStateAsUpdate(new Y.Doc()),
      hostStateVectorBase64: null,
      docGuid,
      ...(publishedSeq === undefined ? {} : { publishedSeq }),
    };
  }

  async function seedPosition(
    replica: EpicBodiesReplica,
  ): Promise<number | undefined> {
    const seed = await replica.readTakeoverSeed(ARTIFACT_A, null);
    await replica.readTakeoverSeed(ARTIFACT_A, "release");
    return seed?.publishedSeq;
  }

  it("stores the seed's position with its proof, returns it with the seed and publishes it", async () => {
    const { replica, positions } = positionedBody(4);
    expect(positions()).toEqual({ [ARTIFACT_A]: 4 });
    expect(await seedPosition(replica)).toBe(4);
  });

  it("raises it on an empty refresh of the same document, and never lowers it", async () => {
    const { replica, positions, publishes } = positionedBody(4);
    replica.apply(refresh(GUID, 7));
    expect(positions()).toEqual({ [ARTIFACT_A]: 7 });
    expect(await seedPosition(replica)).toBe(7);
    const published = publishes();
    replica.apply(refresh(GUID, 3));
    replica.apply(refresh(GUID, undefined));
    expect(publishes()).toBe(published);
    expect(await seedPosition(replica)).toBe(7);
  });

  it("raises a seed that stated none", async () => {
    const { replica, positions } = positionedBody(undefined);
    expect(positions()).toEqual({});
    expect(await seedPosition(replica)).toBeUndefined();
    replica.apply(refresh(GUID, 2));
    expect(await seedPosition(replica)).toBe(2);
  });

  it("does not raise it on a refresh naming another document", async () => {
    const { replica, positions } = positionedBody(4);
    replica.apply(refresh("superseded-authority", 9));
    expect(positions()).toEqual({ [ARTIFACT_A]: 4 });
    expect(await seedPosition(replica)).toBe(4);
  });

  it("does not carry a refresh across a seed generation", async () => {
    const { replica, positions } = positionedBody(4);
    replica.apply({
      kind: "room-body-attachment",
      artifactRoomId: ARTIFACT_A,
      state: "reset",
    });
    expect(positions()).toEqual({});
    replica.apply(refresh(GUID, 9));
    replica.apply({ ...snapshotEvent(ARTIFACT_A), docGuid: GUID });
    expect(positions()).toEqual({});
    const seed = await replica.readTakeoverSeed(ARTIFACT_A, null);
    expect(seed).toMatchObject({ generation: 2, docGuid: GUID });
    expect(seed?.publishedSeq).toBeUndefined();
  });
});
