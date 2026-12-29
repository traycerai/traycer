import { onTestFinished } from "vitest";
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
import type { EpicMigrationLesson } from "@traycer/protocol/host/epic/migration-lesson";
import { absentLaneUnaries } from "./absent-lane-unaries";
import { openLaneRigOverStatusStream } from "./lane-arm-rig";

const DEFAULT_EPIC_ID = "epic-lane-authority-replacement";

export const EXPECTED_LESSON: EpicMigrationLesson = { state: "expected" };
export const PENDING_LESSON: EpicMigrationLesson = { state: "pending" };
export const DUE_LESSON: EpicMigrationLesson = {
  state: "due",
  migratedAt: 42,
  hideForOtherTasks: "off",
};
/** Each word as the host says it while the person's tick is on. */
export const HIDDEN_LESSONS = [
  { state: "hidden", lesson: { state: "expected" } },
  { state: "hidden", lesson: { state: "pending" } },
  { state: "hidden", lesson: { state: "due", migratedAt: 42 } },
] as const satisfies readonly EpicMigrationLesson[];

export function lessonSnapshot(
  lesson: unknown,
  authorityEpoch: string,
  chatMigrationGeneration: string | null,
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
    ...(chatMigrationGeneration === null ? {} : { chatMigrationGeneration }),
    ...(lesson === undefined ? {} : { lesson }),
  };
}

export function lessonSync(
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

export function parsed(frame: Record<string, unknown>) {
  return epicStatusSubscribeServerFrameSchemaV16.parse({
    hasBinaryPayload: false,
    ...frame,
  });
}

function streamHarness(minor: number) {
  let stream: LogicalStream | null = null;
  const version: SchemaVersion = { major: 1, minor };
  const port: LogicalStreamPort = {
    sendStreamFrame: (_streamId, _envelope: StreamFrameEnvelope) => undefined,
    closeStream: () => undefined,
    requestSessionReconnect: () => undefined,
    streamOutboundDebtBytes: () => 0,
  };
  const client: IStreamClient<HostStreamRpcRegistry> = {
    subscribe: () => {
      if (stream === null) throw new Error("status stream was not created");
      return stream;
    },
    subscribeWithParamsProvider: () => {
      if (stream === null) throw new Error("status stream was not created");
      return stream;
    },
    getMethodSchemaVersion: () => version,
  };
  return {
    factory: (epicId: string, callbacks: EpicStatusStreamCallbacks) => {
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
        callbacks,
        wsStreamClient: client,
      });
    },
    send: (frame: StreamFrameEnvelope) => {
      if (stream === null) throw new Error("status stream was not created");
      return stream.deliverServerFrame(frame, null);
    },
    open: () => {
      if (stream === null) throw new Error("status stream was not created");
      stream.notifyStatus("open", null, null);
    },
    reopen: () => {
      if (stream === null) throw new Error("status stream was not created");
      stream.updateSchemaVersion({ major: 1, minor: 6 });
      stream.notifyStatus("open", null, null);
    },
    reconnect: (nextMinor: number, frame: StreamFrameEnvelope) => {
      if (stream === null) throw new Error("status stream was not created");
      stream.notifyStatus("reconnecting", null, null);
      stream.updateSchemaVersion({ major: 1, minor: nextMinor });
      return stream.deliverServerFrame(frame, null);
    },
    drop: () => {
      if (stream === null) throw new Error("status stream was not created");
      stream.notifyStatus("reconnecting", null, null);
    },
    hold: () => {
      if (stream === null) throw new Error("status stream was not created");
      stream.notifyHeld();
    },
    resume: () => {
      if (stream === null) throw new Error("status stream was not created");
      stream.notifyContinued();
    },
  };
}

/** One `epic.retryMigration` request, out until the test settles it. */
export interface HeldRetry {
  readonly accept: () => void;
  readonly refuse: () => void;
}

export async function openRigWithoutRecords(minor: number) {
  return openRigWithoutRecordsOfTask(minor, DEFAULT_EPIC_ID);
}

export async function openRigWithoutRecordsOfTask(
  minor: number,
  epicId: string,
) {
  const transport = streamHarness(minor);
  const retries: HeldRetry[] = [];
  const retryMigration = (): Promise<void> =>
    new Promise((resolve, reject) => {
      retries.push({
        accept: resolve,
        refuse: () => reject(new Error("The retry was refused")),
      });
    });
  const rig = openLaneRigOverStatusStream(
    { unaries: { ...absentLaneUnaries(), retryMigration } },
    transport.factory,
    epicId,
  );
  onTestFinished(() => rig.handle.dispose());
  rig.openStateLaneSocket();
  transport.open();
  await rig.handle.flush();
  return { rig, transport, retries };
}

export async function makeRig(minor: number) {
  return makeRigOfTask(minor, DEFAULT_EPIC_ID);
}

export async function makeRigOfTask(minor: number, epicId: string) {
  const opened = await openRigWithoutRecordsOfTask(minor, epicId);
  const { rig, transport } = opened;
  transport.send(lessonSnapshot(undefined, "lesson-epoch-1", null));
  rig.deliverStateSnapshot("lesson-epoch-1", "cold", 1);
  await rig.handle.flush();
  return opened;
}
