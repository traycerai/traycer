import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { IHostMessenger } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  EnvironmentItemStatus,
  EnvironmentPendingUpload,
  EnvironmentStatusResponseV14,
} from "@traycer/protocol/host/environment-schemas";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import {
  HOST_METHOD_POLL_TABLE,
  hostRpcSchedulingPolicy,
  type ConditionPollLane,
} from "@/lib/host-rpc-policy/host-method-policy-table";

/**
 * Fixtures shared by the environment suites (grant, stale write, Personal
 * pages). The host is a real `HostClient` over an in-memory messenger, so a
 * suite exercises the same request path the app does and fakes only the host
 * on the far side of it.
 */

export function hostEntryFixture(hostId: string): HostDirectoryEntry {
  return {
    hostId,
    label: hostId,
    kind: "local",
    websocketUrl: "ws://127.0.0.1:0",
    version: "1.5.0",
    transportDialability: "dialable",
  };
}

export interface EnvironmentClientFixture {
  /** The unpinned spine: `getActiveHostId()` is `null`. */
  readonly spine: HostClient<HostRpcRegistry>;
  /** A requester pinned to `hostId`. */
  readonly client: HostClient<HostRpcRegistry>;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly hosts: Map<string, HostDirectoryEntry>;
}

export interface EnvironmentMessengerLayers {
  readonly messenger: IHostMessenger<HostRpcRegistry>;
  readonly singleAttemptMessenger: IHostMessenger<HostRpcRegistry> | null;
}

export type EnvironmentMessengerWrapper = (
  messenger: IHostMessenger<HostRpcRegistry>,
) => EnvironmentMessengerLayers;

export function buildEnvironmentClient(options: {
  readonly hostId: string;
  readonly handlers: MockHandlerMap<HostRpcRegistry>;
  readonly wrapMessenger?: EnvironmentMessengerWrapper;
}): EnvironmentClientFixture {
  const entry = hostEntryFixture(options.hostId);
  const hosts = new Map([[entry.hostId, entry]]);
  const rawMessenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `req-${options.hostId}`,
    handlers: options.handlers,
  });
  const layers = options.wrapMessenger?.(rawMessenger);
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    schedulingPolicy: hostRpcSchedulingPolicy,
    findHostById: (hostId) => hosts.get(hostId) ?? null,
    messenger: layers?.messenger ?? rawMessenger,
    singleAttemptMessenger: layers?.singleAttemptMessenger ?? undefined,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return {
    spine,
    client: spine.createRequester(entry),
    messenger: rawMessenger,
    hosts,
  };
}

export function itemStatusFixture(
  overrides: Partial<EnvironmentItemStatus> & {
    readonly kind: EnvironmentItemStatus["kind"];
    readonly key: string;
  },
): EnvironmentItemStatus {
  return {
    os: "any",
    desiredRevision: 1,
    status: "applied",
    code: "ok",
    args: { exitStatus: null, stage: null, durationMs: null, kind: null },
    brokerEnforced: null,
    minimumHostVersion: null,
    appliedAs: null,
    ...overrides,
  };
}

export function pendingUploadFixture(
  overrides: Partial<EnvironmentPendingUpload> & {
    readonly kind: EnvironmentPendingUpload["kind"];
    readonly key: string;
  },
): EnvironmentPendingUpload {
  return {
    uploadId: `upload-${overrides.key}`,
    os: "any",
    queuedAt: 1,
    receipt: "pending",
    code: null,
    ...overrides,
  };
}

export function environmentStatusFixture(
  overrides: Partial<EnvironmentStatusResponseV14>,
): EnvironmentStatusResponseV14 {
  return {
    consent: null,
    planes: { records: "moved", broker: "moved", room: "moved" },
    returnedFromTeam: null,
    stoppedAt: null,
    principal: { kind: "personal" },
    reachability: "connected",
    bindingGeneration: 1,
    desiredRevision: 1,
    receivedRevision: 1,
    appliedRevision: 1,
    receiptAgeMs: 0,
    items: [],
    pendingUploads: [],
    acceptedUploads: [],
    move: null,
    stopResults: null,
    sharingGeneration: null,
    moveDestination: null,
    setup: null,
    remoteAccess: "off",
    ...overrides,
  };
}

/**
 * The lanes `environment.status` is read on, as the poll table's own policy
 * answers them: while a move runs, at rest, and after a failed read.
 */
export function environmentStatusPollLanes(): {
  readonly moveRunning: ConditionPollLane;
  readonly steady: ConditionPollLane;
  readonly error: ConditionPollLane;
} {
  const { poll } = HOST_METHOD_POLL_TABLE["environment.status"];
  const moveRunning = poll.classify(
    environmentStatusFixture({
      setup: { stage: "moving_settings", state: "running" },
    }),
  );
  const steady = poll.classify(environmentStatusFixture({}));
  if (moveRunning === false || steady === false)
    throw new Error("environment.status has no poll lane for its answer");
  return { moveRunning, steady, error: poll.initialErrorLane };
}
