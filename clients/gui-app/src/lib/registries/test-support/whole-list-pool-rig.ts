/**
 * The pool endpoint of a task served as a whole list
 * (`epic.state.subscribe@1`): what it is asked for, what it serves, and the
 * open session's store publications.
 */
import { isRecord } from "@traycer-clients/shared/auth/refresh-request";
import { EPIC_ARTIFACT_PAIR_NOT_SELECTED_CODE } from "@traycer/protocol/host/epic/artifact-pair";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import {
  assertTestFixture,
  type FakePoolEndpoint,
  type PoolEndpointSocket,
  type PoolTaskSubscription,
  type PoolWireObserver,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { laneArtifactRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

export function wholeListFrame(input: {
  readonly authorityEpoch: string;
  readonly artifactId: string;
}) {
  const frame = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    basis: "cold",
    authorityEpoch: input.authorityEpoch,
    position: 0,
    reconciledWithCloud: false,
    epicMeta: {
      revision: 0,
      meta: { title: "Whole list task", updatedAt: 1000 },
    },
    artifactRecords: [
      laneArtifactRecord({
        id: input.artifactId,
        kind: "spec",
        title: "Held spec",
        parentId: null,
        revision: 1,
      }),
    ],
    deletedArtifacts: [],
    commentThreads: [],
  });
  if (frame.kind !== "snapshot") throw new Error("expected state snapshot");
  return frame;
}

export interface ServedSubscription extends PoolTaskSubscription {
  readonly socket: PoolEndpointSocket;
}

export interface ServedRequest {
  readonly socket: PoolEndpointSocket;
  readonly streamId: number;
  readonly requestId: string;
  readonly method: string;
  readonly params: unknown;
}

export interface WholeListWire {
  readonly subscribes: (method: string) => number;
  /** Ask before the act that causes it. */
  readonly nextSubscribe: (method: string) => Promise<ServedSubscription>;
  /** Every unary that reached the computer, the liveness probe aside. */
  readonly requests: ServedRequest[];
  /** Ask before the act that causes it. */
  readonly nextRequest: (method: string) => Promise<ServedRequest>;
}

/** Records what reaches the computer; it answers no unary. */
export function watchWholeListWire(endpoint: FakePoolEndpoint): WholeListWire {
  const methods: string[] = [];
  const requests: ServedRequest[] = [];
  const waiting = new Map<string, (subscription: ServedSubscription) => void>();
  const awaited = new Map<string, (request: ServedRequest) => void>();
  const observer: PoolWireObserver = {
    onSubscribe: (socket, streamId, json) => {
      const method = json.method;
      if (typeof method !== "string") return;
      if (
        method === "epic.state.subscribe" &&
        isRecord(json.schemaVersion) &&
        json.schemaVersion.major === 2
      ) {
        // Asked for beside the status: this computer's task is a whole list.
        socket.sendFatal(streamId, {
          code: EPIC_ARTIFACT_PAIR_NOT_SELECTED_CODE,
          reason: "The task is served as a whole list",
          retryable: false,
          incompatibleMethods: null,
          upgradeGuidance: null,
        });
        return;
      }
      methods.push(method);
      waiting.get(method)?.({ socket, streamId, method });
      waiting.delete(method);
    },
    onClientStreamFrame: () => undefined,
  };
  endpoint.observer = observer;
  endpoint.requestHandler = (socket, streamId, json) => {
    if (typeof json.method !== "string" || typeof json.requestId !== "string")
      return;
    const request = {
      socket,
      streamId,
      requestId: json.requestId,
      method: json.method,
      params: json.params,
    };
    requests.push(request);
    awaited.get(request.method)?.(request);
    awaited.delete(request.method);
  };
  return {
    subscribes: (method) => methods.filter((seen) => seen === method).length,
    nextSubscribe: (method) =>
      new Promise((resolve) => {
        waiting.set(method, resolve);
      }),
    requests,
    nextRequest: (method) =>
      new Promise((resolve) => {
        awaited.set(method, resolve);
      }),
  };
}

export function openTaskHandle(epicId: string): OpenEpicStoreHandle {
  const handle = __getOpenEpicRegistryForTests().peek(epicId);
  assertTestFixture(handle, "expected the task's open session");
  return handle;
}

/** Settles on the store publication that makes `reached` true. */
export function storeReaches(
  handle: OpenEpicStoreHandle,
  reached: (state: OpenEpicState) => boolean,
): Promise<void> {
  const { store } = handle;
  if (reached(store.getState())) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = store.subscribe((state) => {
      if (!reached(state)) return;
      stop();
      resolve();
    });
  });
}
