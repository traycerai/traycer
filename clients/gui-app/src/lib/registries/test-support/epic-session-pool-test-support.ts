import type { EpicStatusStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import type { EpicStateStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type { ArtifactStreamCallbacks } from "@traycer-clients/shared/host-transport/artifact-stream-client";
import type {
  IStreamWebSocketFactory,
  StreamWebSocketLike,
  StreamWebSocketMessageEvent,
} from "@traycer-clients/shared/host-transport/ws-stream-factory";
import type {
  WebSocketCloseEvent,
  WebSocketErrorEvent,
  WebSocketOpenEvent,
} from "@traycer-clients/shared/host-transport/ws-factory";
import type { AttributableDurableStreamTransport } from "@/lib/host/durable-stream-transport";
import type { BearerSourceProvider } from "@traycer-clients/shared/auth/bearer-source";
import {
  poolHostDirectoryEntry,
  POOL_HOST_ID,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  createPoolHostTransport,
  HOST_STATUS_LIVENESS_PROBE,
  type RemoteHostTransport,
} from "@traycer-clients/shared/host-transport/remote/index";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  splitConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/capability-manifest";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import {
  MuxFrameType,
  QosClass,
  SESSION_CONTROL_STREAM_ID,
  decodeMuxFrame,
  encodeMuxFrame,
  type MuxFrame,
} from "@traycer/protocol/host-transport/mux";
import {
  ChunkReassembler,
  OutboundChunkSource,
  type OutboundMessage,
} from "@traycer/protocol/host-transport/chunking";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import { hostStatusV112 } from "@traycer/protocol/host/status/contracts";
import {
  SOCKET_KEEPALIVE_PING,
  SOCKET_KEEPALIVE_PONG,
} from "@traycer/protocol/framework/ws-protocol";
import {
  ARTIFACT_SUBSCRIBE_PLACED_EDITS_MINOR,
  ARTIFACT_SUBSCRIBE_SESSION_RECORDS_MINOR,
  ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR,
  artifactSubscribeServerFrameSchemaV17,
  artifactSubscribeServerFrameSchemaV110,
  artifactSubscribeServerFrameSchemaV18,
  type ArtifactPlacing,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import * as Y from "yjs";
import {
  epicStatusSubscribeServerFrameSchemaV11,
  epicStatusSubscribeV13,
} from "@traycer/protocol/host/epic/status-subscribe";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import type { ArtifactLaneStreamClient } from "@traycer-clients/shared/epic-lanes";
import { createAuthAwareMessenger } from "@traycer-clients/shared/host-transport/auth-aware-messenger";
import {
  createDoorAwareRetryingMessenger,
  DEFAULT_TRANSPORT_RETRY_POLICY,
} from "@traycer-clients/shared/host-transport/retrying-messenger";
import type { IHostMessenger } from "@traycer-clients/shared/host-transport/host-messenger";
import type { RefusalAwareAuthRevalidator } from "@traycer-clients/shared/auth/bearer-revalidator";
import { hostNobodySignedIn } from "@/stores/host/host-door-state-store";
import { recordingRefusedHost } from "@/lib/host/refused-host";
import { act } from "@testing-library/react";
import { nextPoolConnectionLineageId } from "@/lib/host/window-lineage";
import type { EpicRuntimeStreamFactories } from "@/stores/epics/open-epic/runtime/worker/epic-runtime-composition";
import type { EpicLaneSelectionSources } from "@/stores/epics/open-epic/runtime/epic-replica-runtime";
import {
  createInProcessEpicRuntimeWorker,
  type InProcessEpicRuntimeWorker,
} from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import { __setEpicRuntimeWorkerFactoryForTests } from "@/lib/registries/epic-runtime-worker-factory-slot";

export type TestLaneSupport = "unknown" | "supported" | "unsupported";

export interface TestLaneManifest {
  readonly "epic.state.subscribe": TestLaneSupport;
  readonly "artifact.subscribe": TestLaneSupport;
  readonly "epic.status.subscribe": TestLaneSupport;
}

export const COMPLETE_TEST_LANE_MANIFEST: TestLaneManifest = {
  "epic.state.subscribe": "supported",
  "artifact.subscribe": "supported",
  "epic.status.subscribe": "supported",
};

export interface PublicationReplacementWireInput {
  readonly boundaryRows: readonly number[];
  readonly boundary: string;
  readonly direction: "pool-to-computer" | "computer-to-pool";
  readonly storage: "room" | "object";
  readonly coveringAckReceived: boolean;
  readonly successorSeedContainsEdit: boolean;
  readonly objectSuccessorRevision: "previous" | "edit" | null;
  readonly convergesWhenSourceReturns: boolean;
}

/** App wire facts for the ten A4 boundaries; T7 owns the publisher-side proof. */
export const PUBLICATION_REPLACEMENT_WIRE_INPUTS = [
  {
    boundaryRows: [1],
    boundary: "room projection accepted; provider unconfirmed",
    direction: "pool-to-computer",
    storage: "room",
    coveringAckReceived: false,
    successorSeedContainsEdit: false,
    objectSuccessorRevision: null,
    convergesWhenSourceReturns: false,
  },
  {
    boundaryRows: [2],
    boundary: "room provider confirmed; covering ack missing",
    direction: "pool-to-computer",
    storage: "room",
    coveringAckReceived: false,
    successorSeedContainsEdit: true,
    objectSuccessorRevision: null,
    convergesWhenSourceReturns: false,
  },
  {
    boundaryRows: [3],
    boundary: "room covering ack received",
    direction: "pool-to-computer",
    storage: "room",
    coveringAckReceived: true,
    successorSeedContainsEdit: true,
    objectSuccessorRevision: null,
    convergesWhenSourceReturns: false,
  },
  // Both barriers give a pointer-first computer the previous root and no ack.
  {
    boundaryRows: [4, 5],
    boundary: "object CAS pending or landed behind a held root",
    direction: "pool-to-computer",
    storage: "object",
    coveringAckReceived: false,
    successorSeedContainsEdit: false,
    objectSuccessorRevision: "previous",
    convergesWhenSourceReturns: false,
  },
  {
    boundaryRows: [6],
    boundary: "object root confirmed; covering ack missing",
    direction: "pool-to-computer",
    storage: "object",
    coveringAckReceived: false,
    successorSeedContainsEdit: true,
    objectSuccessorRevision: "edit",
    convergesWhenSourceReturns: false,
  },
  {
    boundaryRows: [7],
    boundary: "object covering ack received",
    direction: "pool-to-computer",
    storage: "object",
    coveringAckReceived: true,
    successorSeedContainsEdit: true,
    objectSuccessorRevision: "edit",
    convergesWhenSourceReturns: false,
  },
  {
    boundaryRows: [8],
    boundary: "computer room before local ack",
    direction: "computer-to-pool",
    storage: "room",
    coveringAckReceived: false,
    successorSeedContainsEdit: false,
    objectSuccessorRevision: null,
    convergesWhenSourceReturns: false,
  },
  {
    boundaryRows: [8],
    boundary: "computer object before local ack",
    direction: "computer-to-pool",
    storage: "object",
    coveringAckReceived: false,
    successorSeedContainsEdit: false,
    objectSuccessorRevision: "previous",
    convergesWhenSourceReturns: false,
  },
  {
    boundaryRows: [9],
    boundary: "computer room local ack before provider publication",
    direction: "computer-to-pool",
    storage: "room",
    coveringAckReceived: true,
    successorSeedContainsEdit: false,
    objectSuccessorRevision: null,
    convergesWhenSourceReturns: true,
  },
  {
    boundaryRows: [9],
    boundary: "computer object local ack before CAS",
    direction: "computer-to-pool",
    storage: "object",
    coveringAckReceived: true,
    successorSeedContainsEdit: false,
    objectSuccessorRevision: "previous",
    convergesWhenSourceReturns: true,
  },
  {
    boundaryRows: [9],
    boundary: "computer object CAS landed; root publication held",
    direction: "computer-to-pool",
    storage: "object",
    coveringAckReceived: true,
    successorSeedContainsEdit: true,
    objectSuccessorRevision: "edit",
    convergesWhenSourceReturns: false,
  },
  {
    boundaryRows: [10],
    boundary: "computer room provider confirmed; ack missing",
    direction: "computer-to-pool",
    storage: "room",
    coveringAckReceived: false,
    successorSeedContainsEdit: true,
    objectSuccessorRevision: null,
    convergesWhenSourceReturns: false,
  },
  {
    boundaryRows: [10],
    boundary: "computer room covering ack received",
    direction: "computer-to-pool",
    storage: "room",
    coveringAckReceived: true,
    successorSeedContainsEdit: true,
    objectSuccessorRevision: null,
    convergesWhenSourceReturns: false,
  },
  {
    boundaryRows: [10],
    boundary: "computer object root confirmed; ack missing",
    direction: "computer-to-pool",
    storage: "object",
    coveringAckReceived: false,
    successorSeedContainsEdit: true,
    objectSuccessorRevision: "edit",
    convergesWhenSourceReturns: false,
  },
  {
    boundaryRows: [10],
    boundary: "computer object covering ack received",
    direction: "computer-to-pool",
    storage: "object",
    coveringAckReceived: true,
    successorSeedContainsEdit: true,
    objectSuccessorRevision: "edit",
    convergesWhenSourceReturns: false,
  },
] as const satisfies readonly PublicationReplacementWireInput[];

export interface CapturedPoolBodyLane {
  readonly artifactId: string;
  readonly authorityEpoch: string;
  readonly callbacks: ArtifactStreamCallbacks;
  readonly updates: Array<{
    readonly docGuid: string;
    readonly update: Uint8Array;
    readonly placed: ArtifactPlacing | null;
  }>;
  closed: boolean;
}

export interface CapturedPoolTaskSession {
  status: EpicStatusStreamCallbacks | null;
  state: EpicStateStreamCallbacks | null;
  readonly bodyLanes: CapturedPoolBodyLane[];
  /** What the app agreed with the server for `artifact.subscribe`. */
  artifactMinor: number;
  statusClosed: boolean;
  stateClosed: boolean;
}

export interface PoolTaskTransportSpy {
  readonly sessions: CapturedPoolTaskSession[];
  readonly workers: InProcessEpicRuntimeWorker[];
  /**
   * What each server says it took in, by the document it was made in. A server
   * that has no entry here is one that keeps no record at all.
   */
  readonly sessionRecords: Map<string, Y.Snapshot>;
  /** Every `needSessionRecords` question the spy has seen, in order. */
  readonly askedSessionRecords: {
    readonly docGuid: string;
    readonly sessions: readonly string[];
  }[];
  /**
   * Set while a server cannot read its records: of the documents in `only`, or
   * of every document asked about. It says so where the connection has the
   * minor for it, with `askAgain`, and leaves the document out below it.
   */
  unreadRecords: {
    readonly askAgain: boolean;
    readonly only: ReadonlySet<string> | null;
  } | null;
  /**
   * The saved version a server's text is exactly that of: it has no edit typed
   * since. A question that names it is answered so. Null when there is none.
   */
  savedVersion: number | null;
  /** The version each question named for its held edits. */
  readonly heldSinceAsked: (number | undefined)[];
  /** Runs once a server was asked for its records, before it answers. */
  beforeRecordsAnswer: ((asked: CapturedPoolBodyLane) => void) | null;
  /** Hands the app a server's answer on what it took in; at once by default. */
  deliverSessionRecords: (deliver: () => void) => void;
  /** Answers the migration screen's Retry; it rejects until a suite sets it. */
  retryMigration: () => Promise<void>;
  waitForSession(index: number): Promise<CapturedPoolTaskSession>;
  waitForBodyLane(
    index: number,
    artifactId: string,
    predicate: ((lane: CapturedPoolBodyLane) => boolean) | undefined,
  ): Promise<CapturedPoolBodyLane>;
  waitForBodyUpdates(
    index: number,
    artifactId: string,
    count: number,
  ): Promise<void>;
}

export function assertPoolTaskLanes(
  session: CapturedPoolTaskSession | undefined,
  message: string,
): asserts session is CapturedPoolTaskSession & {
  status: EpicStatusStreamCallbacks;
  state: EpicStateStreamCallbacks;
} {
  if (
    session === undefined ||
    session.status === null ||
    session.state === null
  ) {
    throw new Error(message);
  }
}

export function assertTestFixture<T>(
  value: T,
  message: string,
): asserts value is NonNullable<T> {
  if (value === null || value === undefined) throw new Error(message);
}

export function installPoolTaskTransportSpy(
  initialManifest: TestLaneManifest,
): PoolTaskTransportSpy {
  const sessionWaiters = new Map<
    number,
    Array<(session: CapturedPoolTaskSession) => void>
  >();
  const bodyLaneWaiters = new Map<
    string,
    Array<{
      readonly predicate: (lane: CapturedPoolBodyLane) => boolean;
      readonly resolve: (lane: CapturedPoolBodyLane) => void;
    }>
  >();
  const bodyUpdateWaiters = new Map<
    string,
    Array<{ readonly count: number; readonly resolve: () => void }>
  >();
  const laneKey = (index: number, artifactId: string): string =>
    `${String(index)}:${artifactId}`;
  const spy: PoolTaskTransportSpy = {
    sessions: [],
    workers: [],
    sessionRecords: new Map(),
    askedSessionRecords: [],
    unreadRecords: null,
    savedVersion: null,
    heldSinceAsked: [],
    beforeRecordsAnswer: null,
    deliverSessionRecords: queueMicrotask,
    retryMigration: () => absentLaneUnaries().retryMigration(),
    waitForSession: (index) => {
      const session = spy.sessions.at(index);
      if (session !== undefined) return Promise.resolve(session);
      return new Promise((resolve) => {
        const waiters = sessionWaiters.get(index) ?? [];
        waiters.push(resolve);
        sessionWaiters.set(index, waiters);
      });
    },
    waitForBodyLane: (index, artifactId, predicate) => {
      const matches =
        predicate ?? ((lane: CapturedPoolBodyLane) => !lane.closed);
      const lane = spy.sessions
        .at(index)
        ?.bodyLanes.findLast(
          (candidate) =>
            candidate.artifactId === artifactId && matches(candidate),
        );
      if (lane !== undefined) return Promise.resolve(lane);
      const key = laneKey(index, artifactId);
      return new Promise((resolve) => {
        const waiters = bodyLaneWaiters.get(key) ?? [];
        waiters.push({ predicate: matches, resolve });
        bodyLaneWaiters.set(key, waiters);
      });
    },
    waitForBodyUpdates: (index, artifactId, count) => {
      const lane = spy.sessions
        .at(index)
        ?.bodyLanes.findLast(
          (candidate) =>
            candidate.artifactId === artifactId && !candidate.closed,
        );
      if (lane !== undefined && lane.updates.length >= count)
        return Promise.resolve();
      const key = laneKey(index, artifactId);
      return new Promise((resolve) => {
        const waiters = bodyUpdateWaiters.get(key) ?? [];
        waiters.push({ count, resolve });
        bodyUpdateWaiters.set(key, waiters);
      });
    },
  };
  const supportByMethod = new Map<string, TestLaneSupport>([
    ["epic.state.subscribe", initialManifest["epic.state.subscribe"]],
    ["artifact.subscribe", initialManifest["artifact.subscribe"]],
    ["epic.status.subscribe", initialManifest["epic.status.subscribe"]],
  ]);
  const laneSelection: Pick<
    EpicLaneSelectionSources,
    "support" | "subscribeSupport" | "unaries"
  > = {
    support: (method) => supportByMethod.get(method) ?? "unknown",
    subscribeSupport: () => () => undefined,
    unaries: {
      ...absentLaneUnaries(),
      retryMigration: () => spy.retryMigration(),
    },
  };
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const workerSession: { current: CapturedPoolTaskSession | null } = {
      current: null,
    };
    const ensureSession = (): CapturedPoolTaskSession => {
      if (workerSession.current !== null) return workerSession.current;
      const session: CapturedPoolTaskSession = {
        status: null,
        state: null,
        bodyLanes: [],
        artifactMinor: ARTIFACT_SUBSCRIBE_SESSION_RECORDS_MINOR,
        statusClosed: false,
        stateClosed: false,
      };
      workerSession.current = session;
      spy.sessions.push(session);
      for (const [index, waiters] of sessionWaiters) {
        if (index >= spy.sessions.length) continue;
        sessionWaiters.delete(index);
        for (const resolve of waiters) resolve(session);
      }
      return session;
    };
    const workerLaneSelection: EpicLaneSelectionSources = {
      ...laneSelection,
      stateStreamClientFactory: (_epicId, callbacks) => {
        const session = ensureSession();
        session.state = callbacks;
        return {
          close: () => {
            session.stateClosed = true;
          },
        };
      },
      statusStreamClientFactory: (_epicId, callbacks) => {
        const session = ensureSession();
        session.status = callbacks;
        return {
          close: () => {
            session.statusClosed = true;
          },
        };
      },
      artifactStreamClientFactory: (request) => {
        const session = ensureSession();
        const lane: CapturedPoolBodyLane = {
          artifactId: request.artifactId,
          authorityEpoch: request.authorityEpoch,
          callbacks: request.callbacks,
          updates: [],
          closed: false,
        };
        session.bodyLanes.push(lane);
        const key = laneKey(spy.sessions.indexOf(session), request.artifactId);
        const waiters = bodyLaneWaiters.get(key) ?? [];
        for (const waiter of [...waiters]) {
          if (!waiter.predicate(lane)) continue;
          waiter.resolve(lane);
          waiters.splice(waiters.indexOf(waiter), 1);
        }
        if (waiters.length === 0) bodyLaneWaiters.delete(key);
        const client: ArtifactLaneStreamClient = {
          applyUpdate: (docGuid, update, placed, expires) => {
            if (
              expires !== null &&
              session.artifactMinor < ARTIFACT_SUBSCRIBE_PLACED_EDITS_MINOR
            )
              return false;
            lane.updates.push({ docGuid, update, placed });
            const waiters = bodyUpdateWaiters.get(key) ?? [];
            for (const waiter of [...waiters]) {
              if (lane.updates.length < waiter.count) continue;
              waiter.resolve();
              waiters.splice(waiters.indexOf(waiter), 1);
            }
            if (waiters.length === 0) bodyUpdateWaiters.delete(key);
          },
          awareness: () => undefined,
          needSessionRecords: (docGuid, requestId, sessions, since) => {
            const unread = spy.unreadRecords;
            if (
              (spy.sessionRecords.size === 0 &&
                unread === null &&
                spy.savedVersion === null) ||
              session.artifactMinor < ARTIFACT_SUBSCRIBE_SESSION_RECORDS_MINOR
            )
              return false;
            spy.askedSessionRecords.push({
              docGuid,
              sessions: [...sessions],
            });
            const heldSince =
              session.artifactMinor < ARTIFACT_SUBSCRIBE_PLACED_EDITS_MINOR
                ? undefined
                : since;
            spy.heldSinceAsked.push(heldSince);
            const hasNone =
              heldSince !== undefined && heldSince === spy.savedVersion;
            const names =
              session.artifactMinor >= ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR;
            const earlier = hasNone
              ? artifactSubscribeServerFrameSchemaV18
              : artifactSubscribeServerFrameSchemaV17;
            const frame = (
              names ? artifactSubscribeServerFrameSchemaV110 : earlier
            ).parse({
              kind: "sessionRecords",
              hasBinaryPayload: false,
              authorityEpoch: lane.authorityEpoch,
              artifactId: lane.artifactId,
              docGuid,
              requestId,
              records: sessions.flatMap((session) => {
                if (unread !== null && (unread.only?.has(session) ?? true)) {
                  const { askAgain } = unread;
                  return names
                    ? [{ result: "unread", docGuid: session, askAgain }]
                    : [];
                }
                const record = spy.sessionRecords.get(session);
                return record === undefined
                  ? [{ result: hasNone ? "nothing" : "none", docGuid: session }]
                  : [
                      {
                        result: "record",
                        docGuid: session,
                        snapshotBase64: btoa(
                          String.fromCharCode(...Y.encodeSnapshot(record)),
                        ),
                      },
                    ];
              }),
            });
            if (frame.kind !== "sessionRecords")
              throw new Error("expected session records");
            spy.deliverSessionRecords(() => {
              spy.beforeRecordsAnswer?.(lane);
              lane.callbacks.onSessionRecords(frame);
            });
            return true;
          },
          close: () => {
            lane.closed = true;
          },
        };
        return client;
      },
    };
    const factories: EpicRuntimeStreamFactories = {
      laneSelection: workerLaneSelection,
    };
    const worker = createInProcessEpicRuntimeWorker(factories);
    spy.workers.push(worker);
    return worker.createWorker();
  });
  return spy;
}

export interface PoolTaskSubscription {
  readonly method: string;
  readonly streamId: number;
}

export function poolStatusLaneSnapshot(authorityEpoch: string) {
  const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch,
    securityEpoch: 1,
    permissionRole: "owner",
    cloudSyncStatus: "connected",
    dirty: false,
    migration: null,
    deletion: { state: "none" },
  });
  if (frame.kind !== "snapshot") throw new Error("expected status snapshot");
  return frame;
}

export function poolStateLaneSnapshot(authorityEpoch: string, title: string) {
  const frame = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    basis: "cold",
    authorityEpoch,
    position: 0,
    reconciledWithCloud: false,
    epicMeta: { revision: 0, meta: { title, updatedAt: 1000 } },
    artifactRecords: [],
    deletedArtifacts: [],
    commentThreads: [],
  });
  if (frame.kind !== "snapshot") throw new Error("expected state snapshot");
  return frame;
}

export async function sendPoolTaskSnapshots(
  socket: PoolEndpointSocket,
  authorityEpoch: string,
  title: string,
): Promise<void> {
  const statusIndex = socket.subscriptions.findLastIndex(
    ({ method }) => method === "epic.status.subscribe",
  );
  const status = socket.subscriptions[statusIndex];
  assertTestFixture(status, "expected the pool task status subscription");
  act(() =>
    socket.sendStreamFrame(
      status.streamId,
      poolStatusLaneSnapshot(authorityEpoch),
      null,
    ),
  );
  const state = await act(() =>
    socket.endpoint.subscription(
      socket,
      (subscription) =>
        subscription.method === "epic.state.subscribe" &&
        socket.subscriptions.indexOf(subscription) > statusIndex,
    ),
  );
  act(() =>
    socket.sendStreamFrame(
      state.streamId,
      poolStateLaneSnapshot(authorityEpoch, title),
      null,
    ),
  );
}

export interface PoolOpenObservation {
  readonly windowLineageId: string | null;
  readonly bearer: string;
  readonly authzPresent: boolean;
  readonly authz: unknown;
  readonly capabilities: readonly string[];
}

export interface PoolEndpointSocket extends StreamWebSocketLike {
  readonly endpoint: FakePoolEndpoint;
  readonly backendId: string;
  readonly clientReassembler: ChunkReassembler;
  readonly subscriptions: PoolTaskSubscription[];
  readonly opens: PoolOpenObservation[];
  readonly openAckStreamMethods: string[][];
  readonly clientClosedStreamIds: number[];
  readonly clientCloseCount: number;
  readonly clientSocketClosed: boolean;
  readonly serverClosed: boolean;
  closeFromServer(): void;
  sendOpenAck(): void;
  sendStreamFrame(
    streamId: number,
    envelope: Record<string, unknown>,
    binary: Uint8Array | null,
  ): void;
  sendFatal(streamId: number, details: Record<string, unknown>): void;
  sendResponse(streamId: number, json: Record<string, unknown>): void;
}

export function poolOpenLineage(socket: PoolEndpointSocket): {
  readonly id: string;
  readonly number: number;
} {
  const value = socket.opens.at(-1)?.windowLineageId;
  assertTestFixture(value, "expected the OPEN to carry window lineage");
  const separator = value.lastIndexOf(".");
  return {
    id: value.slice(0, separator),
    number: Number(value.slice(separator + 1)),
  };
}

/** What a scripted pool server is told as frames reach it. */
export interface PoolWireObserver {
  onSubscribe(
    socket: PoolEndpointSocket,
    streamId: number,
    json: Record<string, unknown>,
  ): void;
  onClientStreamFrame(
    socket: PoolEndpointSocket,
    streamId: number,
    json: Record<string, unknown>,
    binary: Uint8Array | null,
  ): void;
}

export interface PoolTransportForTest {
  readonly durableTransport: AttributableDurableStreamTransport;
  readonly remoteTransport: RemoteHostTransport<
    HostRpcRegistry,
    HostStreamRpcRegistry
  >;
}

/**
 * What the pool's `host.status` resolver answers: ready, its version, the
 * floor protocol, idle, every richer field null, and no records service
 * (`recordsHub: false`, what an answer from before 1.12 reads as). Parsed through the
 * protocol's own contract, at the version the fake advertises (checked when
 * an endpoint is built), so the answer cannot drift from what a typed reader
 * decodes.
 */
const POOL_HOST_STATUS_CONTRACT = hostStatusV112;
const POOL_HOST_STATUS_RESULT = POOL_HOST_STATUS_CONTRACT.responseSchema.parse({
  ready: true,
  hostVersion: "0.0.0-pool-test",
  protocolVersion: { major: 1, minor: 0 },
  busy: false,
  busySessionCount: null,
  updateProgress: null,
  busyBreakdown: null,
  updateOperation: null,
  updateTransaction: null,
  storeFormats: null,
  install: null,
  processMemory: null,
  crossHostMessaging: null,
  sessions: null,
  updatesExternallyManaged: null,
  previousExit: null,
  recordsHub: false,
});

export class FakePoolEndpoint {
  readonly sockets: PoolEndpointSocket[] = [];
  readonly sendAttempts: PoolEndpointSocket[] = [];
  private readonly websocketFactory: IStreamWebSocketFactory = {
    create: () => this.dialSocket(),
  };
  private readonly rpcManifests = splitConnectionManifest(
    hostRpcRegistry,
    RELEASED_FLOOR_METHOD_NAMES,
    SERVES_EVERY_INSTALLED_MAJOR,
  );
  private readonly completeStreamManifest: Readonly<
    Record<string, { readonly major: number; readonly minor: number }>
  >;
  private readonly omittedStreamMethods: readonly string[];
  private readonly omittedStreamMethodsByBackend: Readonly<
    Record<string, readonly string[]>
  >;
  private readonly statusSnapshotsByBackend: Readonly<
    Partial<Record<string, Record<string, unknown>>>
  >;
  private readonly streamVersionOverrides: Readonly<
    Record<string, { readonly major: number; readonly minor: number }>
  >;
  private readonly omittedRpcMethodsByBackend: Readonly<
    Record<string, readonly string[]>
  >;
  private acknowledgeOpen: boolean;
  /** A scripted server's view of the frames; none for a rig that only reads sockets. */
  observer: PoolWireObserver | null = null;
  private readonly subscriptionWaiters = new Set<
    (socket: PoolEndpointSocket, subscription: PoolTaskSubscription) => void
  >();
  /** Capabilities the pool's OPEN_ACK advertises. */
  advertisedCapabilities: readonly string[] = [];
  /** A scripted answer to a unary REQUEST other than the liveness probe. */
  requestHandler:
    | ((
        socket: PoolEndpointSocket,
        streamId: number,
        json: Record<string, unknown>,
      ) => void)
    | null = null;
  private readonly backendForPhysicalDial: (dialIndex: number) => string;

  constructor(
    readonly url: string,
    options: {
      readonly omittedStreamMethods: readonly string[];
      readonly omittedStreamMethodsByBackend?: Readonly<
        Record<string, readonly string[]>
      >;
      readonly statusSnapshotsByBackend?: Readonly<
        Partial<Record<string, Record<string, unknown>>>
      >;
      /** A version the pool's answer serves a method at, in place of the complete manifest's. */
      readonly streamVersionOverrides?: Readonly<
        Record<string, { readonly major: number; readonly minor: number }>
      >;
      /** RPC methods a backend's answer leaves out; one the app's floor needs ends the session on `INCOMPATIBLE`. */
      readonly omittedRpcMethodsByBackend?: Readonly<
        Record<string, readonly string[]>
      >;
      readonly acknowledgeOpen: boolean;
      readonly backendForPhysicalDial?: (dialIndex: number) => string;
    },
  ) {
    this.backendForPhysicalDial =
      options.backendForPhysicalDial ?? (() => "pool-endpoint");
    const completeManifest = buildStreamManifest(
      hostStreamRpcRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    this.completeStreamManifest = completeManifest;
    this.omittedStreamMethods = options.omittedStreamMethods;
    this.omittedStreamMethodsByBackend =
      options.omittedStreamMethodsByBackend ?? {};
    this.statusSnapshotsByBackend = options.statusSnapshotsByBackend ?? {};
    this.streamVersionOverrides = {
      // The scripted status snapshots predate task pair selection.
      [epicStatusSubscribeV13.method]: epicStatusSubscribeV13.schemaVersion,
      ...options.streamVersionOverrides,
    };
    this.omittedRpcMethodsByBackend = options.omittedRpcMethodsByBackend ?? {};
    this.acknowledgeOpen = options.acknowledgeOpen;
    const advertised =
      this.rpcManifests.manifest[POOL_HOST_STATUS_CONTRACT.method];
    const { major, minor } = POOL_HOST_STATUS_CONTRACT.schemaVersion;
    if (advertised.major !== major || advertised.minor !== minor) {
      throw new Error(
        "the pool's host.status answer must be written for the version the fake advertises",
      );
    }
  }

  /** The next physical dial: what the factory hands the transport, and what a stubbed native `WebSocket` adapts. */
  dialSocket(): PoolEndpointSocket {
    const backendId = this.backendForPhysicalDial(this.sockets.length);
    const socket = new FakePoolEndpointSocket(this, backendId);
    this.sockets.push(socket);
    queueMicrotask(() => socket.openFromServer());
    return socket;
  }

  /** The newest matching subscription on `socket`, or the next one to arrive. */
  subscription(
    socket: PoolEndpointSocket,
    accepts: (subscription: PoolTaskSubscription) => boolean,
  ): Promise<PoolTaskSubscription> {
    const held = socket.subscriptions.findLast(accepts);
    if (held !== undefined) return Promise.resolve(held);
    return new Promise((resolve) => {
      const waiter = (
        from: PoolEndpointSocket,
        subscription: PoolTaskSubscription,
      ): void => {
        if (from !== socket || !accepts(subscription)) return;
        this.subscriptionWaiters.delete(waiter);
        resolve(subscription);
      };
      this.subscriptionWaiters.add(waiter);
    });
  }

  setAcknowledgeOpen(acknowledge: boolean): void {
    this.acknowledgeOpen = acknowledge;
  }

  openTransport(
    userId: string,
    bearer: BearerSourceProvider,
  ): PoolTransportForTest {
    const entry = poolHostDirectoryEntry(this.url);
    if (entry === null || entry.hostId !== POOL_HOST_ID) {
      throw new Error("expected a pool directory entry");
    }
    const remoteTransport = createPoolHostTransport({
      entry,
      userId,
      bearer,
      cloudAuthorized: () => true,
      auth: null,
      clock: null,
      rpcRegistry: hostRpcRegistry,
      streamRegistry: hostStreamRpcRegistry,
      webSocketFactory: this.websocketFactory,
      requestId: (() => {
        let sequence = 0;
        return () => `pool-test-${(sequence += 1)}`;
      })(),
      clientIdentity: TEST_CLIENT_IDENTITY,
      windowLineageId: nextPoolConnectionLineageId,
      proactiveWakeEligible: true,
      readsTaskUnavailable: true,
    });
    if (remoteTransport === null) {
      throw new Error("expected the real pool transport to build");
    }
    remoteTransport.session.start();
    const durableTransport: AttributableDurableStreamTransport = {
      wsStreamClient: remoteTransport.streamClient,
      close: () => remoteTransport.streamClient.close("pool-test-close"),
      closeWithReason: (reason) => remoteTransport.streamClient.close(reason),
    };
    return { durableTransport, remoteTransport };
  }

  receiveClientFrame(socket: PoolEndpointSocket, bytes: Uint8Array): void {
    const frame = decodeMuxFrame(bytes);
    const message = socket.clientReassembler.accept(frame);
    if (message === null) return;
    if (
      message.type === MuxFrameType.OPEN &&
      message.streamId === SESSION_CONTROL_STREAM_ID
    ) {
      this.receiveOpen(socket, message.json);
      return;
    }
    if (message.type === MuxFrameType.CLOSE) {
      socket.clientClosedStreamIds.push(message.streamId);
      return;
    }
    if (message.type === MuxFrameType.STREAM_FRAME && message.json !== null) {
      this.observer?.onClientStreamFrame(
        socket,
        message.streamId,
        message.json,
        message.binary,
      );
      return;
    }
    if (message.type === MuxFrameType.REQUEST) {
      this.answerRequest(socket, message.streamId, message.json);
      return;
    }
    if (message.type === MuxFrameType.SUBSCRIBE) {
      this.receiveSubscribe(socket, message.streamId, message.json);
    }
  }

  /**
   * A live pool answers the session's liveness probe, so no suite reaches a
   * new socket through a silence the real pool would never leave.
   */
  private answerRequest(
    socket: PoolEndpointSocket,
    streamId: number,
    json: Record<string, unknown> | null,
  ): void {
    if (json === null) return;
    if (json.method !== HOST_STATUS_LIVENESS_PROBE.method) {
      this.requestHandler?.(socket, streamId, json);
      return;
    }
    socket.sendResponse(streamId, {
      requestId: json.requestId,
      method: HOST_STATUS_LIVENESS_PROBE.method,
      result: POOL_HOST_STATUS_RESULT,
      error: null,
    });
  }

  private receiveSubscribe(
    socket: PoolEndpointSocket,
    streamId: number,
    json: Record<string, unknown> | null,
  ): void {
    if (json !== null) this.observer?.onSubscribe(socket, streamId, json);
    const method = json?.method;
    if (typeof method !== "string") return;
    const subscription = { method, streamId };
    socket.subscriptions.push(subscription);
    for (const waiter of this.subscriptionWaiters) waiter(socket, subscription);
    if (method !== "epic.status.subscribe") return;
    const statusSnapshot = this.statusSnapshotsByBackend[socket.backendId];
    if (statusSnapshot !== undefined) {
      socket.sendStreamFrame(streamId, statusSnapshot, null);
    }
  }

  private receiveOpen(
    socket: PoolEndpointSocket,
    open: Record<string, unknown> | null,
  ): void {
    socket.opens.push({
      windowLineageId:
        typeof open?.windowLineageId === "string" ? open.windowLineageId : null,
      bearer: typeof open?.bearer === "string" ? open.bearer : "",
      authzPresent:
        open !== null && Object.prototype.hasOwnProperty.call(open, "authz"),
      authz: open?.authz ?? null,
      capabilities: Array.isArray(open?.capabilities)
        ? open.capabilities.filter(
            (capability): capability is string =>
              typeof capability === "string",
          )
        : [],
    });
    if (this.acknowledgeOpen) {
      queueMicrotask(() => socket.sendOpenAck());
    }
  }

  openAckPayload(backendId: string) {
    const omittedStreamMethods = new Set([
      ...this.omittedStreamMethods,
      ...(this.omittedStreamMethodsByBackend[backendId] ?? []),
    ]);
    return {
      manifest: {
        rpc: Object.fromEntries(
          Object.entries(this.rpcManifests.manifest).filter(
            ([method]) =>
              !(this.omittedRpcMethodsByBackend[backendId] ?? []).includes(
                method,
              ),
          ),
        ),
        optionalRpc: this.rpcManifests.optionalManifest,
        stream: Object.fromEntries(
          Object.entries({
            ...this.completeStreamManifest,
            ...this.streamVersionOverrides,
          }).filter(([method]) => !omittedStreamMethods.has(method)),
        ),
      },
      capabilities: this.advertisedCapabilities,
    };
  }
}

class FakePoolEndpointSocket implements PoolEndpointSocket {
  onopen: ((event: WebSocketOpenEvent) => void) | null = null;
  onmessage: ((event: StreamWebSocketMessageEvent) => void) | null = null;
  onerror: ((event: WebSocketErrorEvent) => void) | null = null;
  onclose: ((event: WebSocketCloseEvent) => void) | null = null;
  readonly clientReassembler = new ChunkReassembler(undefined);
  readonly subscriptions: PoolTaskSubscription[] = [];
  readonly opens: PoolOpenObservation[] = [];
  readonly openAckStreamMethods: string[][] = [];
  readonly clientClosedStreamIds: number[] = [];
  clientCloseCount = 0;
  private readonly serverSequenceByStream = new Map<number, number>();
  private closedByServer = false;
  private closedByClient = false;

  constructor(
    readonly endpoint: FakePoolEndpoint,
    readonly backendId: string,
  ) {}

  send(data: string | Uint8Array): void {
    this.endpoint.sendAttempts.push(this);
    if (typeof data === "string") {
      if (data !== SOCKET_KEEPALIVE_PING) {
        throw new Error(
          "the direct pool transport must send mux binary frames",
        );
      }
      // A live pool answers the socket keepalive, as the relay does.
      queueMicrotask(() => {
        if (this.closedByServer || this.closedByClient) return;
        this.onmessage?.({ type: "text", data: SOCKET_KEEPALIVE_PONG });
      });
      return;
    }
    if (!this.closedByServer && !this.closedByClient) {
      this.endpoint.receiveClientFrame(this, data);
    }
  }

  get serverClosed(): boolean {
    return this.closedByServer;
  }

  get clientSocketClosed(): boolean {
    return this.closedByClient;
  }

  close(_code: number, _reason: string): void {
    this.clientCloseCount += 1;
    this.closedByClient = true;
  }

  openFromServer(): void {
    if (this.closedByServer || this.closedByClient) return;
    this.onopen?.({ type: "open" });
  }

  closeFromServer(): void {
    if (this.closedByServer || this.closedByClient) return;
    this.closedByServer = true;
    this.onclose?.({ code: 1011, reason: "endpoint-closed", wasClean: false });
  }

  sendOpenAck(): void {
    const payload = this.endpoint.openAckPayload(this.backendId);
    this.openAckStreamMethods.push(Object.keys(payload.manifest.stream));
    this.sendServerFrame(
      MuxFrameType.OPEN_ACK,
      SESSION_CONTROL_STREAM_ID,
      payload,
      null,
    );
  }

  sendStreamFrame(
    streamId: number,
    envelope: Record<string, unknown>,
    binary: Uint8Array | null,
  ): void {
    this.sendServerFrame(MuxFrameType.STREAM_FRAME, streamId, envelope, binary);
  }

  sendFatal(streamId: number, details: Record<string, unknown>): void {
    this.sendServerFrame(MuxFrameType.FATAL, streamId, { details }, null);
  }

  sendResponse(streamId: number, json: Record<string, unknown>): void {
    this.sendServerFrame(MuxFrameType.RESPONSE, streamId, json, null);
  }

  private sendServerFrame(
    type: MuxFrame["type"],
    streamId: number,
    json: Record<string, unknown>,
    binary: Uint8Array | null,
  ): void {
    const message: OutboundMessage = {
      type,
      streamId,
      qos: QosClass.INTERACTIVE,
      json,
      binary,
    };
    const source = new OutboundChunkSource(
      message,
      () => {
        const sequence = this.serverSequenceByStream.get(streamId) ?? 0;
        this.serverSequenceByStream.set(streamId, sequence + 1);
        return sequence;
      },
      false,
    );
    while (!source.done) {
      const bytes = encodeMuxFrame(source.nextFrame());
      this.onmessage?.({ type: "binary", data: bytes });
    }
  }
}

/** A host FATAL's details as they ride the wire. */
export function wireFatal(code: string, retryable: boolean) {
  return {
    code,
    reason: code,
    incompatibleMethods: null,
    upgradeGuidance: null,
    retryable,
  };
}

/**
 * The app's own unary messenger stack (door-aware retrying with three
 * attempts, over the auth-aware messenger) on a real `RemoteSession` dialing
 * `endpoint`.
 */
export function realPoolMessengerStack(
  endpoint: FakePoolEndpoint,
  userId: string,
): IHostMessenger<HostRpcRegistry> {
  const bearerSource = {
    identity: { userId },
    getBearerToken: () => "pool-test-bearer",
  };
  const transport = endpoint.openTransport(userId, () => bearerSource);
  const auth: RefusalAwareAuthRevalidator = {
    revalidateExpectedBearer: () => Promise.resolve("rejected"),
    revalidateRefusedBearer: () => Promise.resolve("rejected"),
    admissionOf: () => () => undefined,
  };
  return recordingRefusedHost(
    createDoorAwareRetryingMessenger(
      createAuthAwareMessenger(
        transport.remoteTransport.messenger,
        auth,
        "always",
      ),
      DEFAULT_TRANSPORT_RETRY_POLICY,
      hostNobodySignedIn,
      new Set(),
    ),
  );
}
