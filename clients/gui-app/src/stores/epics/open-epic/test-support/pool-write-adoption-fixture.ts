import type { CommandSendFailure } from "@traycer-clients/shared/replica-runtime";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { EpicStateStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type { EpicStatusStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import {
  epicStateSubscribeServerFrameSchemaV11,
  type EpicStateSubscribeServerFrameV11,
} from "@traycer/protocol/host/epic/state-subscribe";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import { absentLaneUnaries } from "./absent-lane-unaries";
import { openStoreForTestAtHost } from "./open-store-for-test";
import type { EpicWriteCommandIntent } from "../runtime/epic-write-command";

export const ADOPTION_ARTIFACT_ID = "carried-rename-artifact";
export const ADOPTION_BASE_TITLE = "Original task title";

interface PoolWriteAdoptionFixtureOptions {
  readonly epicId: string;
  readonly userId: string;
  readonly epoch: string;
  readonly artifactIds?: readonly string[];
  readonly initialParents?: Readonly<Record<string, string | null>>;
  readonly write: (
    commandId: string,
    intent: EpicWriteCommandIntent,
  ) => Promise<{ readonly hostId: string } | CommandSendFailure>;
}

export function openPoolWriteAdoptionFixture(
  options: PoolWriteAdoptionFixtureOptions,
) {
  const streams: {
    status: EpicStatusStreamCallbacks | null;
    state: EpicStateStreamCallbacks | null;
  } = { status: null, state: null };
  const handle = openStoreForTestAtHost(
    {
      epicId: options.epicId,
      userId: options.userId,
      writeCommand: options.write,
      factories: {
        laneSelection: {
          support: () => "supported",
          subscribeSupport: () => () => undefined,
          unaries: absentLaneUnaries(),
          statusStreamClientFactory: (_id, callbacks) => {
            streams.status = callbacks;
            return { close: () => undefined };
          },
          stateStreamClientFactory: (_id, callbacks) => {
            streams.state = callbacks;
            return {
              close: () => undefined,
              requestReconnect: () => undefined,
            };
          },
          artifactStreamClientFactory: () => ({
            applyUpdate: () => undefined,
            awareness: () => undefined,
            close: () => undefined,
          }),
        },
      },
    },
    POOL_HOST_ID,
  );

  function statusStream(): EpicStatusStreamCallbacks {
    if (streams.status === null) throw new Error("Pool status lane missing");
    return streams.status;
  }

  function stateStream(): EpicStateStreamCallbacks {
    if (streams.state === null) throw new Error("Pool records lane missing");
    return streams.state;
  }

  function announceRole(
    authorityEpoch: string,
    securityEpoch: number,
    permissionRole: "editor" | null,
  ): void {
    const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch,
      securityEpoch,
      permissionRole,
      cloudSyncStatus: "connected",
      dirty: false,
      migration: null,
      deletion: { state: "none" },
    });
    if (frame.kind !== "snapshot")
      throw new Error("Expected a status snapshot");
    statusStream().onSnapshot({ ...frame, artifactPair: "state1" }, true);
  }

  function announceRecords(
    basis: "cold" | "resumeTooOld",
    title: string,
  ): void {
    const frame = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: options.epoch,
      basis,
      position: 1,
      reconciledWithCloud: true,
      artifactRecords: (options.artifactIds ?? [ADOPTION_ARTIFACT_ID]).map(
        (id) => ({
          id,
          kind: "spec",
          folderName: id,
          title: "Original artifact title",
          createdAt: 10,
          updatedAt: 11,
          createdManually: true,
          parentId: options.initialParents?.[id] ?? null,
          revision: 1,
        }),
      ),
      deletedArtifacts: [],
      commentThreads: [],
      epicMeta: { revision: 1, meta: { title, updatedAt: 20 } },
    });
    if (frame.kind !== "snapshot")
      throw new Error("Expected a records snapshot");
    stateStream().onSnapshot(frame);
  }

  function openTransport(): void {
    statusStream().onConnectionStatus("open", null, null, null);
    stateStream().onConnectionStatus("open", null, null, null);
  }

  const status = statusStream();
  status.onConnectionStatus("open", null, null, null);
  status.onPairSupport?.(true);
  announceRole(options.epoch, 1, "editor");
  stateStream().onNegotiatedMajor?.(1);
  stateStream().onConnectionStatus("open", null, null, null);
  announceRecords("cold", ADOPTION_BASE_TITLE);

  return {
    handle,
    workerPort: handle.workerPort,
    pause: () =>
      statusStream().onConnectionStatus("reconnecting", null, null, "held"),
    fence: () => announceRole(`${options.epoch}-replacement`, 1, "editor"),
    loseWriteGrant: () => {
      const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
        kind: "permissionChanged",
        hasBinaryPayload: false,
        authorityEpoch: options.epoch,
        securityEpoch: 2,
        permissionRole: null,
      });
      if (frame.kind !== "permissionChanged") {
        throw new Error("Expected a permission transition");
      }
      statusStream().onTransition(frame, true);
      openTransport();
      announceRole(options.epoch, 2, null);
      announceRecords("resumeTooOld", ADOPTION_BASE_TITLE);
    },
    echoTitle: (title: string) => {
      const frame = epicStateSubscribeServerFrameSchemaV11.parse({
        kind: "delta",
        hasBinaryPayload: false,
        authorityEpoch: options.epoch,
        seq: 2,
        artifactUpserts: [],
        artifactTombstones: [],
        commentThreadUpserts: [],
        commentThreadRemovals: [],
        epicMeta: { revision: 2, meta: { title, updatedAt: 21 } },
      });
      if (frame.kind !== "delta") throw new Error("Expected a records delta");
      stateStream().onDelta(frame);
    },
    sendDelta: (
      value: Extract<
        EpicStateSubscribeServerFrameV11,
        { readonly kind: "delta" }
      >,
    ) => {
      const frame = epicStateSubscribeServerFrameSchemaV11.parse(value);
      if (frame.kind !== "delta") throw new Error("Expected a records delta");
      stateStream().onDelta(frame);
    },
  };
}
