import { describe, expect, it, onTestFinished } from "vitest";
import {
  LogicalStream,
  type LogicalStreamPort,
} from "@traycer-clients/shared/host-transport/remote/logical-stream";
import {
  EpicStatusStreamClient,
  EPIC_STATUS_SUBSCRIBE_METHOD,
  type EpicStatusStreamCallbacks,
} from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import type { IStreamClient } from "@traycer-clients/shared/host-transport/i-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { StreamFrameEnvelope } from "@traycer/protocol/host-transport/stream-session";
import { QosClass } from "@traycer/protocol/host-transport/mux";
import { epicStatusSubscribeServerFrameSchemaV16 } from "@traycer/protocol/host/epic/status-subscribe";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";
import { openLaneRigOverStatusStream } from "../test-support/lane-arm-rig";

const EPOCH = "lesson-epoch-1";
const DUE = { state: "due", migratedAt: 42, hideForOtherTasks: "off" } as const;

function lessonSnapshot(
  lesson: unknown,
  authorityEpoch: string,
): StreamFrameEnvelope {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch,
    securityEpoch: 1,
    permissionRole: "editor",
    cloudSyncStatus: "connected",
    durability: "cloud",
    localProtection: "armed",
    dirty: false,
    migration: null,
    deletion: { state: "none" },
    artifactPair: "state1",
    conversionLoss: { items: [], more: 0 },
    ...(lesson === undefined ? {} : { lesson }),
  };
}

function lessonSync(
  lesson: unknown,
  authorityEpoch: string,
): StreamFrameEnvelope {
  return {
    kind: "cloudSyncStatus",
    hasBinaryPayload: false,
    authorityEpoch,
    status: "connected",
    ...(lesson === undefined ? {} : { lesson }),
  };
}

function parsed(frame: Record<string, unknown>) {
  return epicStatusSubscribeServerFrameSchemaV16.parse({
    hasBinaryPayload: false,
    ...frame,
  });
}

function streamHarness(minor: number) {
  let stream: LogicalStream | null = null;
  let callbacks: EpicStatusStreamCallbacks | null = null;
  const port: LogicalStreamPort = {
    sendStreamFrame: (_streamId, _envelope: StreamFrameEnvelope) => undefined,
    closeStream: () => undefined,
    requestSessionReconnect: () => undefined,
    streamOutboundDebtBytes: () => 0,
  };
  const version: SchemaVersion = { major: 1, minor };
  const client: IStreamClient<HostStreamRpcRegistry> = {
    subscribe: () => {
      const current = stream;
      if (current === null) throw new Error("status stream was not created");
      return current;
    },
    subscribeWithParamsProvider: () => {
      const current = stream;
      if (current === null) throw new Error("status stream was not created");
      return current;
    },
    getMethodSchemaVersion: () => version,
  };
  return {
    factory: (epicId: string, nextCallbacks: EpicStatusStreamCallbacks) => {
      callbacks = nextCallbacks;
      stream = new LogicalStream({
        streamId: 1,
        method: EPIC_STATUS_SUBSCRIBE_METHOD,
        paramsProvider: () => ({ epicId }),
        schemaVersion: version,
        requiredSchemaVersion: null,
        qos: QosClass.INTERACTIVE,
        port,
      });
      stream.updateSchemaVersion(version);
      return new EpicStatusStreamClient({
        epicId,
        callbacks: nextCallbacks,
        wsStreamClient: client,
      });
    },
    send: (frame: StreamFrameEnvelope) => {
      if (stream === null) throw new Error("status stream was not created");
      return stream.deliverServerFrame(frame, null);
    },
    reconnect: (nextMinor: number, frame: StreamFrameEnvelope) => {
      if (stream === null || callbacks === null)
        throw new Error("status stream was not created");
      callbacks.onConnectionStatus("reconnecting", null, null, null);
      stream.updateSchemaVersion({ major: 1, minor: nextMinor });
      return stream.deliverServerFrame(frame, null);
    },
  };
}

async function makeRig(minor: number) {
  const transport = streamHarness(minor);
  const rig = openLaneRigOverStatusStream(
    {
      unaries: absentLaneUnaries(),
    },
    transport.factory,
  );
  onTestFinished(() => rig.handle.dispose());
  rig.openStateLaneSocket();
  transport.send(lessonSnapshot(undefined, EPOCH));
  rig.deliverStateSnapshot(EPOCH, "cold", 1);
  await rig.handle.flush();
  return { rig, transport };
}

describe("migration lesson through the parsed status stream and store", () => {
  it("projects due with its migration date and saved tick", async () => {
    const { rig, transport } = await makeRig(6);
    transport.send(lessonSnapshot(DUE, EPOCH));
    await rig.handle.flush();
    expect(rig.handle.store.getState().lesson).toEqual(DUE);
  });

  it.each([
    ["absent snapshot", lessonSnapshot(undefined, EPOCH)],
    ["unknown snapshot word", lessonSnapshot({ state: "later" }, EPOCH)],
    ["absent cloud status", lessonSync(undefined, EPOCH)],
    ["unknown cloud status word", lessonSync({ state: "later" }, EPOCH)],
  ])("clears expected on a %s", async (_label, rawFrame) => {
    const { rig, transport } = await makeRig(6);
    transport.send(lessonSnapshot({ state: "expected" }, EPOCH));
    await rig.handle.flush();
    transport.send(rawFrame);
    await rig.handle.flush();
    expect(rig.handle.store.getState().lesson).toBeNull();
  });

  it.each([
    { kind: "migrationStarted", authorityEpoch: EPOCH },
    {
      kind: "migrationProgress",
      authorityEpoch: EPOCH,
      phase: "upload",
      chunksDone: 1,
      chunksTotal: 2,
    },
    { kind: "migrationFailed", authorityEpoch: EPOCH, reason: "failed" },
    { kind: "migrationNotAllowed", authorityEpoch: EPOCH },
    { kind: "dirtyChanged", authorityEpoch: EPOCH, dirty: true },
    {
      kind: "permissionChanged",
      authorityEpoch: EPOCH,
      securityEpoch: 2,
      permissionRole: "editor",
    },
    {
      kind: "artifactPairSelected",
      authorityEpoch: EPOCH,
      artifactPair: "state1",
    },
    {
      kind: "chatMigrationResult",
      authorityEpoch: EPOCH,
      generation: "generation-1",
      seq: 1,
      runId: 0,
      quiet: false,
      outcome: "done",
      reason: null,
      kindlessAreUpdating: false,
      chatCreateReadiness: "ready",
      uncheckedChatIds: [],
      setAsideChatIds: [],
      counts: {
        labelled: 0,
        unchecked: 0,
        setAside: 0,
        waiting: 0,
      },
      progress: null,
    },
  ])("keeps due through $kind", async (transition) => {
    const { rig, transport } = await makeRig(6);
    transport.send(lessonSnapshot(DUE, EPOCH));
    await rig.handle.flush();
    transport.send(parsed(transition));
    await rig.handle.flush();
    expect(rig.handle.store.getState().lesson).toEqual(DUE);
    transport.send(lessonSync(undefined, EPOCH));
    await rig.handle.flush();
    expect(rig.handle.store.getState().lesson).toBeNull();
  });

  it("keeps the word when a frame without one names a new authority epoch", async () => {
    const { rig, transport } = await makeRig(6);
    transport.send(lessonSnapshot({ state: "expected" }, EPOCH));
    await rig.handle.flush();
    transport.send(
      parsed({
        kind: "dirtyChanged",
        authorityEpoch: "lesson-epoch-2",
        dirty: true,
      }),
    );
    await rig.handle.flush();
    expect(rig.handle.store.getState().lesson).toEqual({ state: "expected" });
    transport.send(lessonSync(undefined, "lesson-epoch-2"));
    await rig.handle.flush();
    expect(rig.handle.store.getState().lesson).toBeNull();
  });

  it.each([5, 3])(
    "clears due on the first snapshot after reconnect to minor %s",
    async (minor) => {
      const { rig, transport } = await makeRig(6);
      transport.send(lessonSnapshot(DUE, EPOCH));
      await rig.handle.flush();
      transport.reconnect(minor, lessonSnapshot(undefined, "lesson-epoch-2"));
      await rig.handle.flush();
      expect(rig.handle.store.getState().lesson).toBeNull();
    },
  );
});
