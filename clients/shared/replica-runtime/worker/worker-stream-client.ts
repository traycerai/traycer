/**
 * The worker's `IStreamClient`: a real implementation whose frames cross the
 * bridge instead of a socket.
 *
 * Everything the interface promises SYNCHRONOUSLY is answered from worker-side
 * state, which is what makes the proxy possible at all: `subscribe` returns a
 * session object built here and now (the `streamId` is ours, so nothing has to
 * be awaited), and both schema-version reads answer from replicas the main
 * thread pushes.
 *
 * Frames and statuses for a `streamId` this client no longer holds are DROPPED
 * silently. That is not laziness - it is the only safe answer. A frame can be
 * in flight when a session closes, and a worker that was replaced leaves its
 * predecessor's frames arriving at a live successor; a throw here would be an
 * unhandled error inside a `message` listener with no route back to anyone.
 */
import type { ArtifactWriteSession } from "@traycer-clients/shared/host-transport/artifact-stream-client";
import type { EpicStateDeclarationSession } from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  IStreamClient,
  StreamParamsProvider,
} from "@traycer-clients/shared/host-transport/i-stream-client";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { ParamsOf } from "@traycer-clients/shared/host-transport/ws-stream-client";
import type { StreamProxyWorkerEvent } from "./bridge-protocol";
import {
  parseStreamProxyFrame,
  type StreamProxyFrame,
  type StreamProxyManifest,
  type StreamProxyStatus,
} from "./stream-proxy-protocol";
import { takeBytesForTransfer, NO_TRANSFER } from "./transferable-bytes";

/**
 * What the client needs from its owner to put an event on the wire.
 *
 * The NARROWED family, not the whole worker->main union. This client produces
 * exactly the five `stream/*` kinds and nothing else, so the wide type was
 * over-declaration - and not harmless: it is what let an owner hand the
 * proxy host un-narrowed events, which is the reason that host carried a
 * `default` arm swallowing anything it did not recognise.
 */
export type StreamProxyEmit = (
  event: StreamProxyWorkerEvent,
  transfer: readonly ArrayBuffer[],
) => void;

export interface WorkerStreamClientHandle {
  readonly client: IStreamClient<HostStreamRpcRegistry>;
  hasStatusSelectionProof(): boolean;
  /**
   * A frame from main, for one session. Validated before delivery and dropped
   * (with its reason) if the payload is not bytes or the session is gone.
   */
  deliverFrame(frame: StreamProxyFrame): void;
  /** A status transition from main. Dropped if that session is gone. */
  deliverStatus(transition: StreamProxyStatus): void;
  /** The per-session negotiated version, pushed before its status. */
  deliverSessionVersion(streamId: number, version: SchemaVersion | null): void;
  deliverStateDeclaration(streamId: number): void;
  /** Client-wide versions, support and the doc arm. */
  deliverManifest(manifest: StreamProxyManifest): void;
  /** The last manifest main pushed, or `null` before the first. */
  manifest(): StreamProxyManifest | null;
  /** Fires whenever a manifest lands - the worker's `subscribeSupport`. */
  subscribeManifest(listener: () => void): () => void;
  /**
   * Closes every session this client opened, and tells main to close the real
   * ones. Called on worker teardown: a session left open on main is a socket
   * subscription with nothing behind it.
   */
  disposeAll(): void;
}

interface ProxiedSession {
  readonly session: IStreamSession;
  deliverFrame(frame: StreamProxyFrame): void;
  deliverStatus(transition: StreamProxyStatus): void;
  setVersion(version: SchemaVersion | null): void;
  noteStateDeclaration(): void;
  /** Re-reads a params provider, if this session has one, and returns it. */
  readParams(): { readonly has: boolean; readonly params: unknown };
  markClosed(): void;
  isClosed(): boolean;
}

export function createWorkerStreamClient(
  emit: StreamProxyEmit,
  /** Where a rejected frame's reason goes. Required, for the same reason. */
  onReject: (reason: string) => void,
): WorkerStreamClientHandle {
  const sessions = new Map<number, ProxiedSession>();
  const manifestListeners = new Set<() => void>();
  let lastManifest: StreamProxyManifest | null = null;
  let nextStreamId = 1;
  let currentStatus: { streamId: number; cycle: number } | null = null;

  function open<Method extends keyof HostStreamRpcRegistry & string>(
    method: Method,
    readParams: () => unknown,
    withParamsProvider: boolean,
    requiredStateVersion: SchemaVersion | undefined,
  ): IStreamSession {
    const streamId = nextStreamId;
    nextStreamId += 1;

    let frameHandler: ServerFrameHandler | null = null;
    let statusHandler: StatusChangeHandler | null = null;
    let negotiated: SchemaVersion | null = null;
    let handshakeSupport: Readonly<Partial<Record<string, boolean>>> | null =
      null;
    let openRequestSent = false;
    let closed = false;

    let stateDeclarations = 0;
    let stateRedeclareHandler: (() => void) | null = null;
    let artifactCycle = -1;
    function postFrame(
      envelope: StreamProxyFrame["envelope"],
      binaryPayload: Uint8Array | null,
      expires: number | null,
    ): void {
      if (closed) return;
      const prepared =
        binaryPayload === null ? null : takeBytesForTransfer(binaryPayload);
      emit(
        {
          kind: "stream/send",
          frame: {
            streamId,
            envelope,
            binaryPayload: prepared === null ? null : prepared.bytes,
            ...(expires === null
              ? {}
              : { placing: { cycle: artifactCycle, expires } }),
          },
        },
        prepared === null ? NO_TRANSFER : prepared.transfer,
      );
    }
    const session: EpicStateDeclarationSession & ArtifactWriteSession = {
      onStateRedeclare(handler): void {
        stateRedeclareHandler = handler;
      },
      sendClientFrame(envelope, binaryPayload) {
        postFrame(envelope, binaryPayload, null);
      },
      sendPlacedFrame(envelope, bytes, expires) {
        postFrame(envelope, bytes, expires);
      },
      onServerFrame(handler): void {
        // Replaces, matching the native `onmessage` contract the interface
        // documents - not an additive subscription.
        frameHandler = handler;
      },
      onStatusChange(handler): void {
        statusHandler = handler;
      },
      requestReconnect(): void {
        if (closed) return;
        emit({ kind: "stream/reconnect", stream: { streamId } }, NO_TRANSFER);
      },
      getNegotiatedSchemaVersion(): SchemaVersion | null {
        return negotiated;
      },
      getHandshakeMethodSupport(method): boolean | null {
        return handshakeSupport?.[method] ?? null;
      },
      // As of the last status main relayed. The worker's close reaches main
      // only after the transport re-sent, so a stream whose open request
      // starts work cannot stop that replay from here; every method this
      // proxy carries is a read subscription.
      hasSentOpenRequest(): boolean {
        return openRequestSent;
      },
      close(): void {
        if (closed) return;
        closed = true;
        sessions.delete(streamId);
        if (currentStatus?.streamId === streamId) currentStatus = null;
        emit({ kind: "stream/close", stream: { streamId } }, NO_TRANSFER);
      },
    };

    sessions.set(streamId, {
      session,
      deliverFrame: ({ envelope, binaryPayload, artifactCycle: cycle }) => {
        if (envelope.kind === "sessionRecords") artifactCycle = cycle ?? -1;
        frameHandler?.(envelope, binaryPayload);
      },
      deliverStatus: (transition) => {
        const { status, reason, retryCause, continuity } = transition;
        openRequestSent = transition.openRequestSent;
        handshakeSupport = transition.handshakeSupport ?? null;
        statusHandler?.(status, reason, retryCause, continuity);
      },
      setVersion: (version) => {
        negotiated = version;
      },
      noteStateDeclaration: () => {
        stateDeclarations += 1;
        if (stateDeclarations > 1) stateRedeclareHandler?.();
      },
      readParams: () =>
        withParamsProvider
          ? { has: true, params: readParams() }
          : { has: false, params: null },
      markClosed: () => {
        closed = true;
      },
      isClosed: () => closed,
    });

    emit(
      {
        kind: "stream/open",
        open: {
          streamId,
          method,
          params: readParams(),
          withParamsProvider,
          requiredStateVersion,
          ...(requiredStateVersion !== undefined && currentStatus !== null
            ? { stateSelectionCycle: currentStatus.cycle }
            : {}),
        },
      },
      NO_TRANSFER,
    );
    return session;
  }

  const client: IStreamClient<HostStreamRpcRegistry> = {
    subscribe<Method extends keyof HostStreamRpcRegistry & string>(
      method: Method,
      params: ParamsOf<HostStreamRpcRegistry, Method>,
    ): IStreamSession {
      return open(method, () => params, false, undefined);
    },
    subscribeWithParamsProvider<
      Method extends keyof HostStreamRpcRegistry & string,
    >(
      method: Method,
      paramsProvider: StreamParamsProvider<HostStreamRpcRegistry, Method>,
    ): IStreamSession {
      if (method === "epic.state.subscribe") {
        // The state open shape varies by major. Main picks the candidate for
        // the actual wire version, including after re-declare.
        return open(
          method,
          () => ({
            state1: paramsProvider({ major: 1, minor: 0 }),
            state2: paramsProvider({ major: 2, minor: 0 }),
          }),
          true,
          undefined,
        );
      }
      // Other proxied methods have a single supported major.
      return open(method, () => paramsProvider(null), true, undefined);
    },
    subscribeWithParamsProviderAtVersion<
      Method extends keyof HostStreamRpcRegistry & string,
    >(
      method: Method,
      schemaVersion: SchemaVersion,
      paramsProvider: StreamParamsProvider<HostStreamRpcRegistry, Method>,
    ): IStreamSession {
      if (method !== "epic.state.subscribe")
        throw new Error(`The worker cannot pin stream method '${method}'`);
      return open(
        method,
        () => paramsProvider(schemaVersion),
        true,
        schemaVersion,
      );
    },
    getMethodSchemaVersion<Method extends keyof HostStreamRpcRegistry & string>(
      method: Method,
    ): SchemaVersion | null {
      const entry = lastManifest?.methodVersions.find(
        (candidate) => candidate.method === method,
      );
      return entry === undefined ? null : entry.version;
    },
  };

  return {
    client,
    hasStatusSelectionProof: () => currentStatus !== null,
    deliverFrame(frame): void {
      const parsed = parseStreamProxyFrame(frame);
      if (!parsed.ok) {
        onReject(`stream/frame rejected: ${parsed.reason}`);
        return;
      }
      const { streamId } = parsed.frame;
      const entry = sessions.get(streamId);
      if (entry === undefined) return;
      if (frame.selectionCycle !== undefined) {
        if (currentStatus?.streamId === streamId) currentStatus = null;
        if (frame.selectionCycle !== null)
          currentStatus = { streamId, cycle: frame.selectionCycle };
      }
      entry.deliverFrame(
        frame.artifactCycle === undefined
          ? parsed.frame
          : { ...parsed.frame, artifactCycle: frame.artifactCycle },
      );
    },
    deliverStatus(transition): void {
      const { streamId, selectionCycle } = transition;
      const entry = sessions.get(streamId);
      if (entry === undefined) return;
      if (currentStatus?.streamId === streamId) currentStatus = null;
      if (selectionCycle !== undefined)
        currentStatus = { streamId, cycle: selectionCycle };
      entry.deliverStatus(transition);
      // A status transition is when a re-declare becomes imminent, so it is
      // where a params provider is re-read. Pushed AFTER the handler runs: the
      // handler is what applies the state the provider reads, so reading first
      // would report the value the reconnect was already going to use.
      const params = entry.readParams();
      if (!params.has || entry.isClosed()) return;
      emit(
        { kind: "stream/params", params: { streamId, params: params.params } },
        NO_TRANSFER,
      );
    },
    deliverSessionVersion(streamId, version): void {
      sessions.get(streamId)?.setVersion(version);
    },
    deliverStateDeclaration(streamId): void {
      sessions.get(streamId)?.noteStateDeclaration();
    },
    deliverManifest(manifest): void {
      lastManifest = manifest;
      for (const listener of [...manifestListeners]) listener();
    },
    manifest: () => lastManifest,
    subscribeManifest(listener): () => void {
      manifestListeners.add(listener);
      return () => {
        manifestListeners.delete(listener);
      };
    },
    disposeAll(): void {
      currentStatus = null;
      const outstanding = [...sessions.entries()];
      sessions.clear();
      for (const [streamId, entry] of outstanding) {
        entry.markClosed();
        emit({ kind: "stream/close", stream: { streamId } }, NO_TRANSFER);
      }
      manifestListeners.clear();
    },
  };
}
