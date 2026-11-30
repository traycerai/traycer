import type { EpicStateStreamClientFactory } from "@traycer-clients/shared/epic-lanes";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ArtifactBodyCarryManifest } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { ArtifactStreamCallbacks } from "@traycer-clients/shared/host-transport/artifact-stream-client";
import type {
  EpicStateSnapshotFrame,
  EpicStateStreamCallbacks,
} from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type {
  EpicStatusSnapshotFrame,
  EpicStatusStreamCallbacks,
} from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import { artifactSubscribeServerFrameSchemaV10 } from "@traycer/protocol/host/epic/artifact-subscribe";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { epicStatusSubscribeServerFrameSchemaV12 } from "@traycer/protocol/host/epic/status-subscribe";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { __setAgentActivityPlaneAnsweringForTests } from "@/stores/agent-activity-store";
import { resetAgentActivity } from "@/__tests__/agent-activity-harness";
import { OpenEpicSessionRegistry } from "@/stores/epics/open-epic/session-registry";
import type {
  ArtifactBodyResidentLease,
  OpenEpicBodyCarryPlacement,
} from "@/stores/epics/open-epic/store";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import { stageArtifactBodyReplay } from "@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay";
import {
  openStoreForTest,
  openStoreForTestAtHost,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { reserveEpicSessionBodyCarry } from "../epic-session-body-carry";
import type { EpicLaneSelectionSources } from "@/stores/epics/open-epic/runtime/epic-replica-runtime";
import type { ArtifactBodyReplaySource } from "@/stores/epics/open-epic/runtime/artifact-room-tier";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";

vi.mock(
  "@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/stores/epics/open-epic/runtime/worker/stage-artifact-body-replay")
      >();
    return {
      ...actual,
      stageArtifactBodyReplay: (
        artifactId: string,
        fresh: Y.Doc,
        source: ArtifactBodyReplaySource,
        tail: readonly Uint8Array[],
      ) => {
        if (
          source.sourceDocGuid === "guid-retry-second-source" &&
          fresh.getMap("carry-retry-test").get("second-ready") !== true
        ) {
          return { kind: "unplaced" as const };
        }
        return actual.stageArtifactBodyReplay(artifactId, fresh, source, tail);
      },
    };
  },
);

const EPIC_ID = "epic-shared-carry-lease";
const USER_ID = "user-shared-carry-lease";
const ARTIFACT_ID = "spec-shared-carry-lease";
const AUTHORITY_EPOCH = "carry-retry-authority";
const SUCCESSOR_DOC_GUID = "carry-retry-successor-guid";
const openedHandles: OpenedStoreForTest[] = [];
const registries: OpenEpicSessionRegistry[] = [];

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolvePromise!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: (value) => resolvePromise(value) };
}

beforeEach(() => {
  __setAgentActivityPlaneAnsweringForTests();
});

afterEach(() => {
  for (const registry of registries.splice(0)) registry.disposeAll();
  for (const handle of openedHandles.splice(0)) handle.dispose();
  resetAgentActivity();
});

function bodyDoc(text: string, clientId: number): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = clientId;
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc
    .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
    .insert(0, [paragraph]);
  return doc;
}

function appendParagraph(doc: Y.Doc, text: string): void {
  const body = doc.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID));
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  body.insert(body.length, [paragraph]);
}

function replaySource(
  sourceDocGuid: string,
  text: string,
  clientId: number,
  addUnknownRoot: boolean,
): ArtifactBodyCarryManifest["bodies"][number]["source"] {
  const base = bodyDoc("published words", clientId);
  const local = new Y.Doc();
  Y.applyUpdate(local, Y.encodeStateAsUpdate(base));
  local.clientID = clientId + 1000;
  appendParagraph(local, text);
  if (addUnknownRoot) local.getMap("unsupported-root").set("value", text);
  const source = {
    sourceDocGuid,
    baseUpdate: Y.encodeStateAsUpdate(base),
    localUpdate: Y.encodeStateAsUpdate(local),
    includedLocalSequence: 1,
  };
  base.destroy();
  local.destroy();
  return source;
}

function createHandle(
  hostId: string,
  manifest: ArtifactBodyCarryManifest | undefined,
): OpenedStoreForTest {
  const base = openStoreForTest({
    epicId: EPIC_ID,
    userId: USER_ID,
    factories: {
      streamClientFactory: () => ({
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => undefined,
      }),
      laneSelection: null,
    },
    writeCommand: null,
  });
  const handle: OpenedStoreForTest = {
    ...base,
    hostId,
    ...(manifest === undefined
      ? {}
      : {
          pinBodyCarry: (_signal: AbortSignal) => ({
            binding: "fixture-binding",
            manifest: Promise.resolve(manifest),
            isBindingCurrent: () => true,
            isCurrent: () => true,
          }),
        }),
  };
  openedHandles.push(handle);
  return handle;
}

function statusSnapshot(): EpicStatusSnapshotFrame {
  const parsed = epicStatusSubscribeServerFrameSchemaV12.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch: AUTHORITY_EPOCH,
    securityEpoch: 1,
    permissionRole: "editor",
    cloudSyncStatus: "connected",
    durability: "cloud",
    dirty: false,
    migration: null,
    deletion: { state: "none" },
  });
  if (parsed.kind !== "snapshot") {
    throw new Error("expected a status snapshot");
  }
  return parsed;
}

function stateSnapshot(): EpicStateSnapshotFrame {
  const parsed = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch: AUTHORITY_EPOCH,
    basis: "cold",
    position: 1,
    reconciledWithCloud: true,
    artifactRecords: [],
    deletedArtifacts: [],
    commentThreads: [],
    roleClaims: { revision: 1, claims: [] },
    epicMeta: {
      revision: 1,
      meta: { title: "Carry retry fixture", updatedAt: 1000 },
    },
  });
  if (parsed.kind !== "snapshot") {
    throw new Error("expected a state snapshot");
  }
  return parsed;
}

interface RecordedBodyUpdate {
  readonly docGuid: string;
  readonly update: Uint8Array;
}

interface CarrySuccessorRig {
  readonly handle: OpenedStoreForTest;
  readonly updates: RecordedBodyUpdate[];
  placements(): Promise<readonly OpenEpicBodyCarryPlacement[]>;
  open(): Promise<void>;
  seed(doc: Y.Doc): Promise<void>;
  acknowledge(index: number, hostDoc: Y.Doc): Promise<void>;
  subscribeCount(): number;
}

function createCarrySuccessorRig(): CarrySuccessorRig {
  let stateCallbacks: EpicStateStreamCallbacks | null = null;
  let statusCallbacks: EpicStatusStreamCallbacks | null = null;
  let bodyCallbacks: ArtifactStreamCallbacks | null = null;
  let subscribes = 0;
  let placements: Promise<readonly OpenEpicBodyCarryPlacement[]> | null = null;
  const updates: RecordedBodyUpdate[] = [];
  const stateStreamClientFactory: EpicStateStreamClientFactory = (
    _epicId,
    callbacks,
  ) => {
    stateCallbacks = callbacks;
    return { close: () => undefined };
  };
  const laneSelection: EpicLaneSelectionSources = {
    support: () => "supported",
    subscribeSupport: () => () => {},
    unaries: absentLaneUnaries(),
    stateStreamClientFactory,
    statusStreamClientFactory: (_epicId, callbacks) => {
      statusCallbacks = callbacks;
      return { close: () => undefined };
    },
    artifactStreamClientFactory: ({ callbacks }) => {
      subscribes += 1;
      bodyCallbacks = callbacks;
      return {
        applyUpdate: (docGuid, update) => {
          updates.push({ docGuid, update: update.slice() });
        },
        awareness: () => undefined,
        close: () => undefined,
      };
    },
  };
  const baseHandle = openStoreForTestAtHost(
    {
      epicId: EPIC_ID,
      userId: USER_ID,
      factories: {
        streamClientFactory: () => {
          throw new Error("the legacy stream must not open on the lane arm");
        },
        laneSelection,
      },
      writeCommand: null,
    },
    "host-b",
  );
  const handle: OpenedStoreForTest = {
    ...baseHandle,
    reserveBodyCarry: (incoming) => {
      placements = incoming;
      baseHandle.reserveBodyCarry?.(incoming);
    },
  };
  openedHandles.push(handle);

  async function settle(): Promise<void> {
    await handle.flush();
    await handle.flush();
  }

  function liveBody(): ArtifactStreamCallbacks {
    if (bodyCallbacks === null) throw new Error("no body lane was opened");
    return bodyCallbacks;
  }

  return {
    handle,
    updates,
    placements(): Promise<readonly OpenEpicBodyCarryPlacement[]> {
      if (placements === null) {
        throw new Error("no retained body placements were reserved");
      }
      return placements;
    },
    async open(): Promise<void> {
      if (statusCallbacks === null) throw new Error("no status client");
      if (stateCallbacks === null) throw new Error("no state client");
      statusCallbacks.onConnectionStatus("open", null, null, null);
      stateCallbacks.onConnectionStatus("open", null, null, null);
      statusCallbacks.onSnapshot(statusSnapshot(), true);
      stateCallbacks.onSnapshot(stateSnapshot());
      handle.store.getState().acquireArtifactBodyLease(ARTIFACT_ID);
      await settle();
      liveBody().onConnectionStatus("open", null, null, null);
      await settle();
    },
    async seed(doc): Promise<void> {
      const parsed = artifactSubscribeServerFrameSchemaV10.parse({
        kind: "doc",
        hasBinaryPayload: true,
        authorityEpoch: AUTHORITY_EPOCH,
        artifactId: ARTIFACT_ID,
        docGuid: SUCCESSOR_DOC_GUID,
        stateVectorBase64: encodeDocStateVectorBase64(doc),
      });
      if (parsed.kind !== "doc") throw new Error("expected a body seed");
      liveBody().onDoc(parsed, Y.encodeStateAsUpdate(doc));
      await settle();
    },
    async acknowledge(index, hostDoc): Promise<void> {
      const update = updates[index];
      assertTestFixture(update, "expected a carried body write");
      Y.applyUpdate(hostDoc, update.update);
      const parsed = artifactSubscribeServerFrameSchemaV10.parse({
        kind: "docAck",
        hasBinaryPayload: false,
        authorityEpoch: AUTHORITY_EPOCH,
        artifactId: ARTIFACT_ID,
        docGuid: SUCCESSOR_DOC_GUID,
        coverageStateVectorBase64: encodeDocStateVectorBase64(hostDoc),
      });
      if (parsed.kind !== "docAck") throw new Error("expected a body ACK");
      liveBody().onDocAck(parsed);
      await settle();
    },
    subscribeCount: () => subscribes,
  };
}

describe("reserveEpicSessionBodyCarry", () => {
  it("keeps one artifact lease while another same-artifact source remains unplaced", async () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    registries.push(registry);
    const firstSource = createHandle("host-a", {
      complete: true,
      bodies: [
        {
          artifactId: ARTIFACT_ID,
          source: replaySource(
            "guid-first-source",
            "first retained edit",
            101,
            false,
          ),
        },
      ],
    });
    firstSource.store.setState({ isDirty: true });
    const secondSource = createHandle(POOL_HOST_ID, {
      complete: true,
      bodies: [
        {
          artifactId: ARTIFACT_ID,
          source: replaySource(
            "guid-second-source",
            "second retained edit",
            202,
            true,
          ),
        },
      ],
    });
    const identity = {
      hostStamp: "host-a",
      ownerIdentityKey: "owner-a",
      editsTransferredToReplacement: false,
      keepsBodyCarrySource: true as const,
    };
    registry.acquireMounted(EPIC_ID, () => firstSource);
    expect(
      registry.replaceMounted(EPIC_ID, firstSource, secondSource, identity),
    ).toBe(true);
    secondSource.store.setState({
      isDirty: true,
      retainedUnsyncedEdits: { liveIsDirty: true },
    });

    const placementsDeferred =
      deferred<readonly OpenEpicBodyCarryPlacement[]>();
    const successorBase = createHandle("host-b", undefined);
    const successor: OpenedStoreForTest = {
      ...successorBase,
      reserveBodyCarry: (incoming) => {
        void incoming.then(placementsDeferred.resolve);
      },
    };
    let leaseReleaseCount = 0;
    let resolveLeaseAcquired: (() => void) | null = null;
    const leaseAcquired = new Promise<void>((resolve) => {
      resolveLeaseAcquired = resolve;
    });
    const residentLease: ArtifactBodyResidentLease = {
      resident: Promise.resolve(),
      release: () => {
        leaseReleaseCount += 1;
      },
    };
    successor.store.setState({
      acquireResidentArtifactBodyLease: (artifactId, retention) => {
        expect(artifactId).toBe(ARTIFACT_ID);
        expect(retention).toBe("immediate");
        resolveLeaseAcquired?.();
        return residentLease;
      },
    });
    const reservation = reserveEpicSessionBodyCarry(
      registry,
      secondSource,
      successor,
    );
    if (reservation === null) throw new Error("expected a carry reservation");
    expect(reservation.keepsOutgoing).toBe(true);
    expect(
      registry.replaceMounted(EPIC_ID, secondSource, successor, {
        ...identity,
        hostStamp: POOL_HOST_ID,
      }),
    ).toBe(true);
    reservation.start();
    const placements = await placementsDeferred.promise;
    await leaseAcquired;
    expect(placements).toHaveLength(2);
    expect(placements.map(({ artifactId }) => artifactId)).toEqual([
      ARTIFACT_ID,
      ARTIFACT_ID,
    ]);
    expect(placements[0]?.source.sourceDocGuid).toBe("guid-first-source");
    expect(placements[1]?.source.sourceDocGuid).toBe("guid-second-source");

    const target = bodyDoc("published words", 901);
    const first = placements[0];
    const second = placements[1];
    assertTestFixture(first, "expected the first retained body placement");
    assertTestFixture(second, "expected the second retained body placement");
    const firstPlacement = stageArtifactBodyReplay(
      ARTIFACT_ID,
      target,
      first.source,
      [],
    );
    expect(firstPlacement.kind).toBe("placed");
    if (firstPlacement.kind !== "placed" || firstPlacement.update === null) {
      throw new Error("expected the first edit to place on the target seed");
    }
    Y.applyUpdate(target, firstPlacement.update);
    expect(
      target.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)).toJSON(),
    ).toContain("first retained edit");

    const secondPlacement = stageArtifactBodyReplay(
      ARTIFACT_ID,
      target,
      second.source,
      [],
    );
    expect(secondPlacement.kind).toBe("unplaced");
    first.covered();
    expect(registry.bodyCarrySources(EPIC_ID)).toEqual([secondSource]);
    expect(leaseReleaseCount).toBe(0);

    const next = createHandle("host-c", undefined);
    expect(
      registry.replaceMounted(EPIC_ID, successor, next, {
        hostStamp: "host-b",
        ownerIdentityKey: "owner-b",
        editsTransferredToReplacement: true,
      }),
    ).toBe(true);
    expect(leaseReleaseCount).toBe(1);
    expect(registry.bodyCarrySources(EPIC_ID)).toEqual([secondSource]);

    target.destroy();
  });

  it("retries the remaining source on a same-GUID authority seed after the first carry is ACKed", async () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    registries.push(registry);
    const firstSource = createHandle("host-a", {
      complete: true,
      bodies: [
        {
          artifactId: ARTIFACT_ID,
          source: replaySource(
            "guid-retry-first-source",
            "first retained edit",
            301,
            false,
          ),
        },
      ],
    });
    firstSource.store.setState({ isDirty: true });
    const secondSource = createHandle(POOL_HOST_ID, {
      complete: true,
      bodies: [
        {
          artifactId: ARTIFACT_ID,
          source: replaySource(
            "guid-retry-second-source",
            "second retained edit",
            401,
            false,
          ),
        },
      ],
    });
    const identity = {
      hostStamp: "host-a",
      ownerIdentityKey: "owner-a",
      editsTransferredToReplacement: false,
      keepsBodyCarrySource: true as const,
    };
    registry.acquireMounted(EPIC_ID, () => firstSource);
    expect(
      registry.replaceMounted(EPIC_ID, firstSource, secondSource, identity),
    ).toBe(true);
    secondSource.store.setState({
      isDirty: true,
      retainedUnsyncedEdits: { liveIsDirty: true },
    });

    const successor = createCarrySuccessorRig();
    const reservation = reserveEpicSessionBodyCarry(
      registry,
      secondSource,
      successor.handle,
    );
    if (reservation === null) throw new Error("expected a carry reservation");
    expect(reservation.keepsOutgoing).toBe(true);
    expect(
      registry.replaceMounted(EPIC_ID, secondSource, successor.handle, {
        ...identity,
        hostStamp: POOL_HOST_ID,
        keepsBodyCarrySource: true,
      }),
    ).toBe(true);
    reservation.start();

    await expect(successor.placements()).resolves.toHaveLength(2);
    await successor.open();
    const authorityDoc = bodyDoc("published words", 901);
    await successor.seed(authorityDoc);
    const originalFragment = successor.handle.store
      .getState()
      .getArtifactFragment(ARTIFACT_ID);
    if (originalFragment === null) throw new Error("expected a seeded body");
    expect(originalFragment.toJSON()).toContain("first retained edit");
    expect(registry.bodyCarrySources(EPIC_ID)).toEqual([
      firstSource,
      secondSource,
    ]);
    const artifactRooms = successor.handle.store.getState().artifactRooms;
    expect(artifactRooms).toMatchObject({
      stateByArtifactId: { [ARTIFACT_ID]: "ready" },
      docGuidByArtifactId: { [ARTIFACT_ID]: SUCCESSOR_DOC_GUID },
    });
    const generation = artifactRooms.bodyGenerationByArtifactId?.[ARTIFACT_ID];
    if (typeof generation !== "number") {
      throw new Error("expected the resident body generation");
    }
    expect(generation).toBeGreaterThan(0);
    expect(successor.updates).toHaveLength(1);
    expect(successor.updates[0]?.docGuid).toBe(SUCCESSOR_DOC_GUID);

    await successor.acknowledge(0, authorityDoc);
    expect(registry.bodyCarrySources(EPIC_ID)).toEqual([secondSource]);
    expect(registry.retainedCountForTests(EPIC_ID)).toBe(1);
    expect(successor.updates).toHaveLength(1);

    authorityDoc.getMap("carry-retry-test").set("second-ready", true);
    await successor.seed(authorityDoc);
    expect(
      successor.handle.store.getState().getArtifactFragment(ARTIFACT_ID),
    ).toBe(originalFragment);
    expect(successor.subscribeCount()).toBe(1);
    expect(successor.updates).toHaveLength(2);
    expect(successor.updates[1]?.docGuid).toBe(SUCCESSOR_DOC_GUID);

    await successor.acknowledge(1, authorityDoc);
    expect(registry.bodyCarrySources(EPIC_ID)).toEqual([]);
    expect(registry.retainedCountForTests(EPIC_ID)).toBe(0);
    const body = successor.handle.store
      .getState()
      .getArtifactFragment(ARTIFACT_ID);
    if (body === null) throw new Error("expected the carried body");
    expect(body.toJSON().match(/first retained edit/g)).toHaveLength(1);
    expect(body.toJSON().match(/second retained edit/g)).toHaveLength(1);

    authorityDoc.destroy();
  });
});
