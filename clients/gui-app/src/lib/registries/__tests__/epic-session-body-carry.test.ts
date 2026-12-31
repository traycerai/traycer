import type { EpicStateStreamClientFactory } from "@traycer-clients/shared/epic-lanes";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type {
  ArtifactBodyCarryManifest,
  ArtifactBodyReplaySource,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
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
import { waitFor } from "@testing-library/react";
import { __setAgentActivityPlaneAnsweringForTests } from "@/stores/agent-activity-store";
import { resetAgentActivity } from "@/__tests__/agent-activity-harness";
import { OpenEpicSessionRegistry } from "@/stores/epics/open-epic/session-registry";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import {
  openStoreForTest,
  openStoreForTestAtHost,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { EpicLaneSelectionSources } from "@/stores/epics/open-epic/runtime/epic-replica-runtime";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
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
    factories: silentLaneFactories(),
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
            manifest: Promise.resolve({ ...manifest, bodyComplete: true }),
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
  open(): Promise<void>;
  seed(doc: Y.Doc): Promise<void>;
  acknowledge(index: number, hostDoc: Y.Doc): Promise<void>;
  subscribeCount(): number;
}

function createCarrySuccessorRig(hostId: string): CarrySuccessorRig {
  let stateCallbacks: EpicStateStreamCallbacks | null = null;
  let statusCallbacks: EpicStatusStreamCallbacks | null = null;
  let bodyCallbacks: ArtifactStreamCallbacks | null = null;
  let subscribes = 0;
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
  const handle = openStoreForTestAtHost(
    {
      epicId: EPIC_ID,
      userId: USER_ID,
      factories: {
        laneSelection,
      },
      writeCommand: null,
    },
    hostId,
  );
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

describe("registry body carry discovery", () => {
  it("keeps registry ownership while another same-artifact source remains unplaced", async () => {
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

    const successor = createCarrySuccessorRig("host-b");
    expect(
      registry.replaceMounted(EPIC_ID, secondSource, successor.handle, {
        ...identity,
        hostStamp: POOL_HOST_ID,
      }),
    ).toBe(true);
    expect(registry.bodyCarrySources(EPIC_ID)).toEqual([
      firstSource,
      secondSource,
    ]);
    await successor.open();
    const authorityDoc = bodyDoc("published words", 901);
    await successor.seed(authorityDoc);
    await waitFor(() => expect(successor.updates).toHaveLength(1));
    const firstWrite = successor.updates.at(0);
    assertTestFixture(firstWrite, "expected the first registry-driven write");
    expect(firstWrite.docGuid).toBe(SUCCESSOR_DOC_GUID);
    await successor.acknowledge(0, authorityDoc);
    const authorityBody = authorityDoc.getXmlFragment(
      artifactBodyFragmentName(ARTIFACT_ID),
    );
    expect(authorityBody.toJSON()).toContain("first retained edit");
    expect(authorityBody.toJSON()).not.toContain("second retained edit");
    await waitFor(() =>
      expect(registry.bodyCarrySources(EPIC_ID)).toEqual([secondSource]),
    );
    expect(successor.updates).toHaveLength(1);
    expect(registry.hasBodyProgress(EPIC_ID, ARTIFACT_ID)).toBe(true);

    const next = createHandle("host-c", undefined);
    expect(
      registry.replaceMounted(EPIC_ID, successor.handle, next, {
        hostStamp: "host-b",
        ownerIdentityKey: "owner-b",
      }),
    ).toBe(true);
    expect(registry.bodyCarrySources(EPIC_ID)).toEqual([secondSource]);
    authorityDoc.destroy();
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

    const successor = createCarrySuccessorRig("host-b");
    expect(
      registry.replaceMounted(EPIC_ID, secondSource, successor.handle, {
        ...identity,
        hostStamp: POOL_HOST_ID,
        keepsBodyCarrySource: true,
      }),
    ).toBe(true);
    expect(registry.bodyCarrySources(EPIC_ID)).toEqual([
      firstSource,
      secondSource,
    ]);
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
    await waitFor(() => expect(successor.updates).toHaveLength(1));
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

  it("parks retained carry during an unresolved status probe, then places it on the pool lane", async () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    registries.push(registry);
    const source = createHandle("host-a", {
      complete: true,
      bodies: [
        {
          artifactId: ARTIFACT_ID,
          source: replaySource(
            "guid-unresolved-probe-source",
            "edit retained through unresolved probe",
            501,
            false,
          ),
        },
      ],
    });
    source.store.setState({ isDirty: true });
    registry.acquireMounted(EPIC_ID, () => source);
    expect(registry.peek(EPIC_ID)).toBe(source);
    expect(registry.bodyCarrySources(EPIC_ID)).toEqual([]);
    expect(registry.bodyProgressForTests(EPIC_ID, ARTIFACT_ID)).toBeNull();

    const silent = silentLaneFactories().laneSelection;
    let coldBodyOpens = 0;
    const holding = openStoreForTestAtHost(
      {
        epicId: EPIC_ID,
        userId: USER_ID,
        factories: {
          laneSelection: {
            ...silent,
            support: () => "unknown",
            artifactStreamClientFactory: (options) => {
              coldBodyOpens += 1;
              return silent.artifactStreamClientFactory(options);
            },
          },
        },
        writeCommand: null,
      },
      "host-unresolved",
    );
    openedHandles.push(holding);
    await holding.flush();
    expect(holding.store.getState().installedArm).toBeNull();
    expect(
      registry.replaceMounted(EPIC_ID, source, holding, {
        hostStamp: "host-a",
        ownerIdentityKey: "owner-a",
        keepsBodyCarrySource: true,
      }),
    ).toBe(true);
    expect(registry.peek(EPIC_ID)).toBe(holding);
    expect(registry.bodyCarrySources(EPIC_ID)).toEqual([source]);
    await waitFor(() =>
      expect(registry.bodyProgressForTests(EPIC_ID, ARTIFACT_ID)).toMatchObject(
        {
          hasDemand: false,
          placing: false,
          awaiting: "demand",
          observing: true,
        },
      ),
    );
    expect(holding.getBodyTarget?.(ARTIFACT_ID) ?? null).toBeNull();
    expect(coldBodyOpens).toBe(0);

    const successor = createCarrySuccessorRig(POOL_HOST_ID);
    expect(successor.handle.hostId).toBe(POOL_HOST_ID);
    expect(
      registry.replaceMounted(EPIC_ID, holding, successor.handle, {
        hostStamp: "host-unresolved",
        ownerIdentityKey: "unresolved-owner",
      }),
    ).toBe(true);
    expect(registry.peek(EPIC_ID)).toBe(successor.handle);
    expect(registry.bodyCarrySources(EPIC_ID)).toEqual([source]);
    expect(successor.subscribeCount()).toBe(0);
    expect(coldBodyOpens).toBe(0);
    // The lane arm can reserve demand before its transport becomes ready.
    expect(registry.bodyProgressForTests(EPIC_ID, ARTIFACT_ID)).toMatchObject({
      hasDemand: true,
      awaiting: "proof",
      observing: true,
    });

    await successor.open();
    await waitFor(() =>
      expect(registry.bodyProgressForTests(EPIC_ID, ARTIFACT_ID)).toMatchObject(
        { hasDemand: true, observing: true },
      ),
    );
    expect(successor.subscribeCount()).toBe(1);
    expect(coldBodyOpens).toBe(0);

    const authorityDoc = bodyDoc("published words", 901);
    await successor.seed(authorityDoc);
    expect(successor.handle.getBodyTarget?.(ARTIFACT_ID)).not.toBeNull();
    await waitFor(() => expect(successor.updates).toHaveLength(1));
    const placed = successor.updates[0];
    assertTestFixture(placed, "expected one pool-lane carry write");
    expect(placed.docGuid).toBe(SUCCESSOR_DOC_GUID);
    const placedDoc = bodyDoc("published words", 901);
    Y.applyUpdate(placedDoc, placed.update);
    expect(
      placedDoc
        .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
        .toJSON()
        .match(/edit retained through unresolved probe/g),
    ).toHaveLength(1);
    placedDoc.destroy();
    expect(registry.bodyCarrySources(EPIC_ID)).toEqual([source]);
    expect(registry.retainedCountForTests(EPIC_ID)).toBe(1);

    await successor.acknowledge(0, authorityDoc);
    await waitFor(() => {
      expect(registry.bodyCarrySources(EPIC_ID)).toEqual([]);
      expect(registry.retainedCountForTests(EPIC_ID)).toBe(0);
      expect(registry.bodyProgressForTests(EPIC_ID, ARTIFACT_ID)).toBeNull();
    });
    expect(successor.updates).toHaveLength(1);
    expect(
      authorityDoc
        .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
        .toJSON()
        .match(/edit retained through unresolved probe/g),
    ).toHaveLength(1);
    expect(coldBodyOpens).toBe(0);
    authorityDoc.destroy();
  });

  it("starts body carry discovery once when acquireMounted mounts a fresh successor, not on refcount bumps", async () => {
    const registry = new OpenEpicSessionRegistry({ maxLive: 5 });
    registries.push(registry);
    const source = createHandle("host-a", {
      complete: true,
      bodies: [
        {
          artifactId: ARTIFACT_ID,
          source: replaySource(
            "guid-source-acquire",
            "edit retained across identity rebuild",
            301,
            false,
          ),
        },
      ],
    });
    registry.acquireMounted(EPIC_ID, () => source);
    source.store.setState({
      isDirty: true,
      retainedUnsyncedEdits: { liveIsDirty: true },
    });
    registry.releaseForRetryRebuild(EPIC_ID, "keep", {
      hostStamp: "host-a",
      ownerIdentityKey: "owner-a",
      keepsBodyCarrySource: true,
    });
    expect(registry.bodyCarrySources(EPIC_ID)).toEqual([source]);

    const successor = createCarrySuccessorRig("host-a");
    const discovery = vi.spyOn(registry, "startBodyCarryDiscovery");
    try {
      expect(registry.acquireMounted(EPIC_ID, () => successor.handle)).toBe(
        successor.handle,
      );
      // A second mount for the same handle only bumps demand; no second scan.
      expect(registry.acquireMounted(EPIC_ID, () => successor.handle)).toBe(
        successor.handle,
      );
      expect(discovery).toHaveBeenCalledTimes(1);
      expect(discovery).toHaveBeenCalledWith(successor.handle);
    } finally {
      discovery.mockRestore();
    }

    await successor.open();
    const authorityDoc = bodyDoc("published words", 901);
    await successor.seed(authorityDoc);
    await waitFor(() => expect(successor.updates).toHaveLength(1));
    await successor.acknowledge(0, authorityDoc);
    await waitFor(() => {
      expect(registry.bodyCarrySources(EPIC_ID)).toEqual([]);
      expect(registry.retainedCountForTests(EPIC_ID)).toBe(0);
    });
    expect(
      authorityDoc
        .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
        .toJSON(),
    ).toContain("edit retained across identity rebuild");
    authorityDoc.destroy();
  });
});
