/**
 * Keep the socket on main. RPC and stream clients share a RemoteSession per
 * identity through a module cache. A worker would open a second relay socket,
 * handshake and reauthenticate outside the wake sweep. Mobile is remote-only.
 * Main forwards generic envelopes and bytes so the worker can run typed
 * validation and apply Yjs updates.
 *
 * Stream operations use events without round trips. The worker creates sessions
 * locally and reads pushed schema versions to satisfy synchronous callers.
 * JSON envelopes, versions and close details are structured-cloneable records.
 * Transfer binary payloads as described on {@link StreamProxyFrame}.
 */
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  epicStateSubscribeV14,
  epicStateSubscribeV20,
} from "@traycer/protocol/host/epic/state-subscribe";
import { epicStatusSubscribeV10 } from "@traycer/protocol/host/epic/status-subscribe";
import { artifactSubscribeV19 } from "@traycer/protocol/host/epic/artifact-subscribe";
import type {
  StreamCloseReason,
  StreamConnectionStatus,
  StreamContinuity,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type { ParamsOf } from "@traycer-clients/shared/host-transport/ws-stream-client";

/**
 * Keep the set closed so main can validate wire params against each method's
 * schema without casts. `satisfies` checks spelling against the registry
 * without widening the keys to include methods the proxy cannot serve.
 */
export const EPIC_WORKER_STREAM_METHODS = {
  "epic.state.subscribe": true,
  "epic.status.subscribe": true,
  "artifact.subscribe": true,
} satisfies Partial<Record<keyof HostStreamRpcRegistry & string, true>>;

export type EpicWorkerStreamMethod = keyof typeof EPIC_WORKER_STREAM_METHODS;

export const EPIC_WORKER_STREAM_METHOD_LIST: readonly EpicWorkerStreamMethod[] =
  Object.keys(EPIC_WORKER_STREAM_METHODS).filter(
    (key): key is EpicWorkerStreamMethod =>
      Object.hasOwn(EPIC_WORKER_STREAM_METHODS, key),
  );

type SingleMajorMethod = Exclude<
  EpicWorkerStreamMethod,
  "epic.state.subscribe"
>;

export const OPEN_PARAMS_SCHEMA_SOURCES = {
  "epic.status.subscribe": epicStatusSubscribeV10,
  "artifact.subscribe": artifactSubscribeV19,
} satisfies Record<SingleMajorMethod, { readonly openRequestSchema: unknown }>;

/**
 * Name the single-major contracts directly. The stream registry lacks a typed
 * latest-contract accessor and the unary helper takes a different registry.
 * `ParamsOf` includes every version, so an outdated parser still type-checks
 * but may reject new opens or strip fields. The proxy test checks schema
 * identity against the advertised version for each of these methods.
 */
export const OPEN_PARAMS_PARSERS: {
  readonly [M in SingleMajorMethod]: (
    value: unknown,
  ) => ParamsOf<HostStreamRpcRegistry, M>;
} = {
  "epic.status.subscribe": (value) =>
    OPEN_PARAMS_SCHEMA_SOURCES["epic.status.subscribe"].openRequestSchema.parse(
      value,
    ),
  "artifact.subscribe": (value) =>
    OPEN_PARAMS_SCHEMA_SOURCES["artifact.subscribe"].openRequestSchema.parse(
      value,
    ),
};

/**
 * The worker can offer a cursor before the real socket has chosen the wire
 * major. It pushes both candidates so each subscribe can use that socket's
 * version without a worker round trip. A plain subscribe has just one candidate.
 */
export function parseStateOpenParams(
  value: unknown,
  version: SchemaVersion | null,
  withParamsProvider: boolean,
): ParamsOf<HostStreamRpcRegistry, "epic.state.subscribe"> {
  const major = version?.major;
  if (major !== 1 && major !== 2) throw new Error("Unknown state stream major");
  const key = major === 1 ? "state1" : "state2";
  let params = value;
  if (withParamsProvider) {
    if (typeof value !== "object" || value === null || !(key in value))
      throw new Error("State stream params are missing the negotiated major");
    params = Object.getOwnPropertyDescriptor(value, key)?.value;
  }
  const schema =
    major === 1
      ? epicStateSubscribeV14.openRequestSchema
      : epicStateSubscribeV20.openRequestSchema;
  return schema.parse(params);
}

/**
 * Use a distinct code for methods outside the proxy. An INCOMPATIBLE close
 * could be mistaken for a host capability failure.
 */
export const STREAM_PROXY_UNKNOWN_METHOD_CODE = "PROXY_METHOD_NOT_CARRIED";

/**
 * The close a guarded body open produces when the
 * stream transport cannot pin a schema version. Terminal, so the caller skips
 * the read rather than open it unguarded; its own code for the same reason as
 * {@link STREAM_PROXY_UNKNOWN_METHOD_CODE}.
 */
export const STREAM_PROXY_CANNOT_PIN_CODE = "PROXY_CANNOT_PIN_VERSION";

/** The worker assigns streamId so subscribe can return synchronously. */
export interface StreamProxyOpen {
  readonly streamId: number;
  readonly method: string;
  /**
   * Seed main's provider in the open event. A separate push could arrive
   * after the first wire subscribe.
   */
  readonly params: unknown;
  /**
   * Support both plain opens (e.g. epic.status.subscribe) and providers.
   * WsStreamClient calls providers synchronously, so main reads the last
   * pushed params on each wire subscribe, including reconnects. The worker
   * refreshes them after handling status changes. A reconnect can race a
   * push and offer an older state vector, from which the CRDT can converge.
   */
  readonly withParamsProvider: boolean;
  /** A task-selected state open asks main for this line and one declaration. */
  readonly requiredStateVersion?: SchemaVersion;
  /** The main-side status cycle the task used to select this state line. */
  readonly stateSelectionCycle?: number;
  /**
   * A state open made before the task's status has answered. It may be declared
   * once, as long as no status on this connection names another state line.
   */
  readonly stateAheadOfStatus?: true;
}

/** A fresh reading of a worker-side params provider. */
export interface StreamProxyParams {
  readonly streamId: number;
  readonly params: unknown;
}

/**
 * Both directions transfer Yjs bytes via takeBytesForTransfer to avoid a copy
 * on the hot path. Copy partial views first to protect sibling views and keep
 * neighbouring bytes private. Validate bytes with parseStreamProxyFrame.
 */
export interface StreamProxyFrame {
  /** Private to the bridge. Main stamps the records answer with its opening. */
  readonly artifactCycle?: number;
  /** Only on a write that depends on that answer. Never part of the envelope. */
  readonly placing?: { readonly cycle: number; readonly expires: number };
  readonly streamId: number;
  readonly envelope: StreamFrameEnvelope;
  readonly binaryPayload: Uint8Array | null;
  /** Main's current authorization proof for a status frame, or null if retired. */
  readonly selectionCycle?: number | null;
}

/**
 * For real session transitions, send {@link StreamProxySessionVersion} first.
 * WsStreamClient sets the version before open and clears it before reconnecting
 * so the worker's status handler can read the corresponding value immediately.
 */
export interface StreamProxyStatus {
  readonly streamId: number;
  readonly status: StreamConnectionStatus;
  readonly reason: StreamCloseReason | null;
  /** The transition's retry cause (see `StatusChangeHandler`). */
  readonly retryCause: FatalErrorDetails | null;
  readonly continuity: StreamContinuity;
  /** The main-thread session's `hasSentOpenRequest()` at this transition. */
  readonly openRequestSent: boolean;
  /** Preserves an attested proof when a held status subscription continues. */
  readonly selectionCycle?: number;
  /** Only supplied for a status stream's open transition. */
  readonly handshakeSupport?: Readonly<
    Partial<Record<EpicWorkerStreamMethod, boolean>>
  >;
}

/** The per-SESSION negotiated version, replicated for a synchronous read. */
export interface StreamProxySessionVersion {
  readonly streamId: number;
  readonly version: SchemaVersion | null;
}

/** The worker's snapshot of the main thread's negotiated stream capabilities. */
export interface StreamProxyManifest {
  /** Per method in the closed union, plus the answer for anything else. */
  readonly methodVersions: ReadonlyArray<{
    readonly method: string;
    readonly version: SchemaVersion | null;
  }>;
  readonly methodSupport: ReadonlyArray<{
    readonly method: string;
    readonly support: "unknown" | "supported" | "unsupported";
  }>;
}

/**
 * Both directions report why a stale or foreign frame failed validation.
 * Silent drops look like an idle host. Avoid `instanceof Uint8Array` because
 * structured clones can come from another realm (Node in jsdom). Check the
 * internal view slot and type tag together to reject DataView and Int16Array
 * before they cause a distant Yjs decode failure.
 */
export type StreamProxyFrameParse =
  | { readonly ok: true; readonly frame: StreamProxyFrame }
  | { readonly ok: false; readonly reason: string };

export function parseStreamProxyFrame(value: unknown): StreamProxyFrameParse {
  if (typeof value !== "object" || value === null) {
    return { ok: false, reason: "frame is not an object" };
  }
  const candidate: Record<string, unknown> = { ...value };
  const { streamId, envelope, binaryPayload } = candidate;
  if (typeof streamId !== "number") {
    return { ok: false, reason: "streamId is not a number" };
  }
  if (typeof envelope !== "object" || envelope === null) {
    return { ok: false, reason: "envelope is not an object" };
  }
  const envelopeRecord: Record<string, unknown> = { ...envelope };
  if (typeof envelopeRecord.kind !== "string") {
    return { ok: false, reason: "envelope.kind is not a string" };
  }
  if (typeof envelopeRecord.hasBinaryPayload !== "boolean") {
    return { ok: false, reason: "envelope.hasBinaryPayload is not a boolean" };
  }
  if (binaryPayload !== null && !isTransferredBytes(binaryPayload)) {
    return {
      ok: false,
      reason: "binaryPayload is neither null nor Uint8Array",
    };
  }
  return {
    ok: true,
    frame: {
      streamId,
      envelope: {
        ...envelopeRecord,
        kind: envelopeRecord.kind,
        hasBinaryPayload: envelopeRecord.hasBinaryPayload,
      },
      binaryPayload,
    },
  };
}

function isTransferredBytes(value: unknown): value is Uint8Array {
  return (
    ArrayBuffer.isView(value) &&
    Object.prototype.toString.call(value) === "[object Uint8Array]"
  );
}

/** Identifies one session for the members that carry nothing else. */
export interface StreamProxyStreamRef {
  readonly streamId: number;
}
