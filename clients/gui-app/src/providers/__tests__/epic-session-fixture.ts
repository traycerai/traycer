import * as Y from "yjs";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { EPIC_LANE_METHODS } from "@traycer-clients/shared/epic-lanes";
import type { EpicStateSnapshotFrame } from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type { EpicStatusSnapshotFrame } from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import type { IStreamSession } from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  createRecordingStreamClient,
  type RecordedSession,
} from "@traycer-clients/shared/replica-runtime/worker/test-support/recording-stream-client";
import type {
  ParamsOf,
  StreamMethodSupport,
} from "@traycer-clients/shared/host-transport/ws-stream-client";
import type { StreamParamsProvider } from "@traycer-clients/shared/host-transport/i-stream-client";
import {
  epicStateSubscribeServerFrameSchemaV11,
  epicStateSubscribeV11,
} from "@traycer/protocol/host/epic/state-subscribe";
import {
  epicStatusSubscribeServerFrameSchemaV11,
  epicStatusSubscribeV11,
} from "@traycer/protocol/host/epic/status-subscribe";
import { fakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";

export interface EpicSessionFixture {
  /** The host-side source used to build the records snapshot. */
  readonly sourceRoot: Y.Doc;
  readonly manifest: ReadonlyArray<{
    readonly method: keyof HostStreamRpcRegistry & string;
    readonly support: StreamMethodSupport;
  }>;
  readonly supportReads: ReadonlyArray<string>;
  readonly transportSupportReads: ReadonlyArray<string>;
  readonly support: (method: string) => StreamMethodSupport;
  readonly stateStreams: ReadonlyArray<RecordedSession>;
  readonly statusStreams: ReadonlyArray<RecordedSession>;
  readonly artifactStreams: ReadonlyArray<RecordedSession>;
  readonly opens: {
    readonly legacy: number;
    readonly state: number;
    readonly status: number;
    readonly artifact: number;
  };
  waitForStateStream(index: number): Promise<void>;
  openLaneStreams(index: number): void;
  deliverLaneSnapshots(index: number): void;
  dispose(): void;
}

const AUTHORITY_EPOCH = "fixture-authority-epoch";

/**
 * The host's state-lane boundary, represented in the fixture by the same
 * JSON-only frame contract the real `EpicLaneSession.snapshotFrame` emits.
 *
 * Reading the title from `sourceRoot` makes the source relationship
 * observable in the provider test. The root's `attachments` map has no field
 * in this contract, so it cannot cross this boundary with the projected state.
 */
function stateSnapshot(sourceRoot: Y.Doc): EpicStateSnapshotFrame {
  const title: unknown = sourceRoot.getMap("epic").get("title");
  if (typeof title !== "string") {
    throw new Error("expected the source root to hold an epic title");
  }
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
      meta: { title, updatedAt: 1 },
    },
  });
  if (parsed.kind !== "snapshot") {
    throw new Error(`expected a state snapshot, got ${parsed.kind}`);
  }
  return parsed;
}

function statusSnapshot(): EpicStatusSnapshotFrame {
  const parsed = epicStatusSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch: AUTHORITY_EPOCH,
    securityEpoch: 1,
    permissionRole: "editor",
    cloudSyncStatus: "connected",
    dirty: false,
    migration: null,
    deletion: { state: "none" },
  });
  if (parsed.kind !== "snapshot") {
    throw new Error(`expected a status snapshot, got ${parsed.kind}`);
  }
  return parsed;
}

export function createEpicSessionFixture(): EpicSessionFixture {
  const sourceRoot = new Y.Doc();
  sourceRoot.getMap("epic").set("title", "Fixture Epic");
  const manifest = EPIC_LANE_METHODS.map((method) => ({
    method,
    support: "supported" as const,
  }));
  const supportReads: string[] = [];
  const transportSupportReads: string[] = [];
  const openedSessions: RecordedSession[] = [];
  const support = (method: string): StreamMethodSupport => {
    supportReads.push(method);
    return (
      manifest.find((entry) => entry.method === method)?.support ?? "unknown"
    );
  };
  const sessionsFor = (method: string): ReadonlyArray<RecordedSession> =>
    openedSessions.filter((session) => session.method === method);
  const opens = {
    get legacy(): number {
      return sessionsFor("epic.subscribe").length;
    },
    get state(): number {
      return sessionsFor("epic.state.subscribe").length;
    },
    get status(): number {
      return sessionsFor("epic.status.subscribe").length;
    },
    get artifact(): number {
      return sessionsFor("artifact.subscribe").length;
    },
  };

  const stateOpenings = new Map<number, () => void>();
  const attested = new WeakSet<RecordedSession>();
  const openedRecords = new WeakSet<RecordedSession>();
  function attestStatus(status: RecordedSession): void {
    if (attested.has(status) || status.closeCount() > 0) return;
    attested.add(status);
    status.setNegotiatedVersion(epicStatusSubscribeV11.schemaVersion);
    status.emitStatus("open", null);
    status.emitFrame(statusSnapshot(), null);
  }

  function acceptRecords(state: RecordedSession): void {
    if (openedRecords.has(state) || state.closeCount() > 0) return;
    openedRecords.add(state);
    state.setNegotiatedVersion(epicStateSubscribeV11.schemaVersion);
    if (state.declare() === null)
      throw new Error("the state declaration was refused");
    state.emitStatus("open", null);
  }

  const durableTransports = fakeDurableStreamTransports();
  const previousOpener = durableTransports.opener;
  const opener = (hostId: string) => {
    const transport = previousOpener(hostId);
    const recording = createRecordingStreamClient();
    recording.setMethodVersion(
      epicStateSubscribeV11.method,
      epicStateSubscribeV11.schemaVersion,
    );
    recording.setMethodVersion(
      epicStatusSubscribeV11.method,
      epicStatusSubscribeV11.schemaVersion,
    );
    const capture = (open: () => IStreamSession): IStreamSession => {
      const previousCount = recording.opened().length;
      const session = open();
      const recorded = recording.opened().at(-1);
      if (
        recorded === undefined ||
        recording.opened().length !== previousCount + 1
      ) {
        throw new Error("expected one recorded stream session");
      }
      openedSessions.push(recorded);
      if (recorded.method === epicStatusSubscribeV11.method) {
        // A server can grant and select a lane without sending its records.
        queueMicrotask(() => attestStatus(recorded));
      }
      if (recorded.method === epicStateSubscribeV11.method) {
        const status = recording
          .opened()
          .find((entry) => entry.method === epicStatusSubscribeV11.method);
        if (status === undefined || !attested.has(status))
          throw new Error("state declared before its status lead");
        const index = opens.state - 1;
        stateOpenings.get(index)?.();
        stateOpenings.delete(index);
      }
      return session;
    };
    const subscribe = <Method extends keyof HostStreamRpcRegistry & string>(
      method: Method,
      params: ParamsOf<HostStreamRpcRegistry, Method>,
    ): IStreamSession =>
      capture(() => recording.client.subscribe(method, params));
    const subscribeWithParamsProvider = <
      Method extends keyof HostStreamRpcRegistry & string,
    >(
      method: Method,
      paramsProvider: StreamParamsProvider<HostStreamRpcRegistry, Method>,
    ): IStreamSession =>
      capture(() =>
        recording.client.subscribeWithParamsProvider(method, paramsProvider),
      );
    transport.wsStreamClient.subscribe = subscribe;
    transport.wsStreamClient.subscribeWithParamsProvider =
      subscribeWithParamsProvider;
    transport.wsStreamClient.subscribeWithParamsProviderAtVersion = <
      Method extends keyof HostStreamRpcRegistry & string,
    >(
      method: Method,
      version: SchemaVersion,
      paramsProvider: StreamParamsProvider<HostStreamRpcRegistry, Method>,
    ) =>
      capture(() => {
        const session = recording.client.subscribeWithParamsProviderAtVersion?.(
          method,
          version,
          paramsProvider,
        );
        if (session === undefined)
          throw new Error("fixture does not record pinned streams");
        return session;
      });
    transport.wsStreamClient.getMethodSupport = (method) => {
      transportSupportReads.push(method);
      return support(method);
    };
    return transport;
  };
  durableTransports.opener = opener;

  return {
    sourceRoot,
    manifest,
    supportReads,
    transportSupportReads,
    support,
    get stateStreams() {
      return sessionsFor("epic.state.subscribe");
    },
    get statusStreams() {
      return sessionsFor("epic.status.subscribe");
    },
    get artifactStreams() {
      return sessionsFor("artifact.subscribe");
    },
    opens,
    waitForStateStream: (index) => {
      if (index < opens.state) return Promise.resolve();
      return new Promise((resolve) => stateOpenings.set(index, resolve));
    },
    openLaneStreams: (index) => {
      const status = sessionsFor("epic.status.subscribe").at(index);
      if (status === undefined) throw new Error("expected a status stream");
      attestStatus(status);
      const state = sessionsFor("epic.state.subscribe").at(index);
      if (state === undefined)
        throw new Error("expected the selected state stream");
      acceptRecords(state);
    },
    deliverLaneSnapshots: (index) => {
      const state = sessionsFor("epic.state.subscribe").at(index);
      if (state === undefined || !openedRecords.has(state))
        throw new Error("expected an open state stream");
      state.emitFrame(stateSnapshot(sourceRoot), null);
    },
    dispose: () => {
      sourceRoot.destroy();
      if (durableTransports.opener === opener) {
        durableTransports.opener = previousOpener;
      }
    },
  };
}
