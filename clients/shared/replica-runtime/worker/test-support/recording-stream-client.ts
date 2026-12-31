/**
 * A real `IStreamClient` that records instead of dialling.
 *
 * Not a mock of the proxy - a stand-in for the SOCKET, which is the only thing
 * a suite cannot have. Every session it hands back is a genuine `IStreamSession`
 * with working handler registration, so the proxy host under test wires and
 * drives production objects; what is faked is the wire beneath them.
 *
 * The recorded lists are what the leak pin reads: `openCount` alone cannot tell
 * "three sessions, three closes" from "three sessions, one closed three times",
 * and those are different bugs.
 */
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  IStreamClient,
  StreamParamsProvider,
} from "@traycer-clients/shared/host-transport/i-stream-client";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamCloseReason,
  StreamConnectionStatus,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { ParamsOf } from "@traycer-clients/shared/host-transport/ws-stream-client";
import { stateStreamNeedsSelection } from "@traycer/protocol/host-transport/remote/stream-codec";

export interface RecordedSession {
  readonly method: string;
  /** `null` for the plain `subscribe` form, which freezes its params. */
  readonly paramsProvider: (() => unknown) | null;
  readonly initialParams: unknown;
  /** The minimum a `subscribeWithParamsProviderAtVersion` open asked for; `null` otherwise. */
  readonly requiredVersion: SchemaVersion | null;
  /** Frames the proxy host sent on this session. */
  readonly sent: Array<{
    readonly envelope: StreamFrameEnvelope;
    readonly binaryPayload: Uint8Array | null;
  }>;
  reconnectCount(): number;
  closeCount(): number;
  /** Drives a server frame into whatever handler the host installed. */
  emitFrame(
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array | null,
  ): void;
  /** Drives a status transition, reading the version the test set. */
  emitStatus(
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
  ): void;
  /**
   * Drives the `reconnecting` transition a retryable close causes, carrying
   * the host's details as its retry cause (see `StatusChangeHandler`).
   */
  emitRetryableReconnect(retryCause: FatalErrorDetails): void;
  /**
   * Drives the `reconnecting` / `open` transitions of a resumable stream,
   * carrying the host's continuity as the fourth argument.
   */
  emitContinuity(
    status: StreamConnectionStatus,
    continuity: "held" | "continued" | null,
  ): void;
  setNegotiatedVersion(version: SchemaVersion | null): void;
  /** Re-reads the provider, as a wire re-subscribe would. */
  readParams(): unknown;
  /**
   * A fresh wire declaration, as the transport makes it: a pinned session's
   * provider is claimed first, and a spent claim ends the session with
   * `STREAM_DECLARATION_REQUIRES_SELECTION` and no params read (`null`).
   * Continuing a held subscription is not a declaration, so it never calls this.
   */
  declare(): unknown;
}

interface PinnedOpen {
  readonly version: SchemaVersion;
  readonly claim: (() => boolean) | undefined;
  readonly read: (negotiated: SchemaVersion | null) => unknown;
}

export interface RecordingStreamClient {
  readonly client: IStreamClient<HostStreamRpcRegistry>;
  opened(): readonly RecordedSession[];
  /** Total `close()` calls across every session it handed out. */
  closedCount(): number;
  methodVersion(method: string): SchemaVersion | null;
  setMethodVersion(method: string, version: SchemaVersion | null): void;
}

export function createRecordingStreamClient(): RecordingStreamClient {
  const sessions: RecordedSession[] = [];
  const methodVersions = new Map<string, SchemaVersion | null>([
    ["epic.state.subscribe", { major: 1, minor: 0 }],
  ]);

  function build(
    method: string,
    paramsProvider: (() => unknown) | null,
    initialParams: unknown,
    pinned: PinnedOpen | null,
  ): { readonly session: IStreamSession; readonly recorded: RecordedSession } {
    let frameHandler: ServerFrameHandler | null = null;
    let statusHandler: StatusChangeHandler | null = null;
    let negotiated: SchemaVersion | null = null;
    let reconnects = 0;
    let closes = 0;
    const sent: RecordedSession["sent"] = [];

    const session: IStreamSession = {
      sendClientFrame(envelope, binaryPayload): void {
        sent.push({ envelope, binaryPayload });
      },
      onServerFrame(handler): void {
        frameHandler = handler;
      },
      onStatusChange(handler): void {
        statusHandler = handler;
      },
      hasSentOpenRequest(): boolean {
        return false;
      },
      requestReconnect(): void {
        reconnects += 1;
      },
      getNegotiatedSchemaVersion: () => negotiated,
      close(): void {
        closes += 1;
      },
    };

    const recorded: RecordedSession = {
      method,
      paramsProvider,
      initialParams,
      requiredVersion: pinned?.version ?? null,
      sent,
      reconnectCount: () => reconnects,
      closeCount: () => closes,
      emitFrame: (envelope, binaryPayload) => {
        frameHandler?.(envelope, binaryPayload);
      },
      emitStatus: (status, reason) => {
        statusHandler?.(status, reason, null, null);
      },
      emitRetryableReconnect: (retryCause) => {
        statusHandler?.("reconnecting", null, retryCause, null);
      },
      emitContinuity: (status, continuity) => {
        statusHandler?.(status, null, null, continuity);
      },
      setNegotiatedVersion: (version) => {
        negotiated = version;
      },
      readParams: () =>
        pinned !== null
          ? pinned.read(negotiated)
          : paramsProvider === null
            ? initialParams
            : paramsProvider(),
      declare: () => {
        if (pinned?.claim?.() === false) {
          statusHandler?.(
            "closed",
            {
              kind: "fatalError",
              details: stateStreamNeedsSelection(),
              signInVerdict: null,
            },
            null,
            null,
          );
          return null;
        }
        return pinned !== null
          ? pinned.read(negotiated)
          : paramsProvider === null
            ? initialParams
            : paramsProvider();
      },
    };
    return { session, recorded };
  }

  const client: IStreamClient<HostStreamRpcRegistry> = {
    subscribe<Method extends keyof HostStreamRpcRegistry & string>(
      method: Method,
      params: ParamsOf<HostStreamRpcRegistry, Method>,
    ): IStreamSession {
      const built = build(method, null, params, null);
      sessions.push(built.recorded);
      return built.session;
    },
    subscribeWithParamsProvider<
      Method extends keyof HostStreamRpcRegistry & string,
    >(
      method: Method,
      paramsProvider: StreamParamsProvider<HostStreamRpcRegistry, Method>,
    ): IStreamSession {
      // A real socket supplies its negotiated version on each wire declaration.
      const readParams = (): unknown =>
        paramsProvider(methodVersions.get(method) ?? null);
      const built = build(method, readParams, readParams(), null);
      sessions.push(built.recorded);
      return built.session;
    },
    subscribeWithParamsProviderAtVersion<
      Method extends keyof HostStreamRpcRegistry & string,
    >(
      method: Method,
      schemaVersion: SchemaVersion,
      paramsProvider: StreamParamsProvider<HostStreamRpcRegistry, Method>,
    ): IStreamSession {
      // Nothing is read at open: a declaration reads the provider, through
      // `declare()` or `readParams()`, as the wire does. It is told the
      // version this session negotiated (`setNegotiatedVersion`), else the
      // method's (`setMethodVersion`).
      const built = build(method, null, null, {
        version: schemaVersion,
        claim: paramsProvider.claimDeclaration,
        read: (negotiated) =>
          paramsProvider(negotiated ?? methodVersions.get(method) ?? null),
      });
      sessions.push(built.recorded);
      return built.session;
    },
    getMethodSchemaVersion<Method extends keyof HostStreamRpcRegistry & string>(
      method: Method,
    ): SchemaVersion | null {
      return methodVersions.get(method) ?? null;
    },
  };

  return {
    client,
    opened: () => sessions,
    closedCount: () =>
      sessions.reduce((total, session) => total + session.closeCount(), 0),
    methodVersion: (method) => methodVersions.get(method) ?? null,
    setMethodVersion: (method, version) => {
      methodVersions.set(method, version);
    },
  };
}
