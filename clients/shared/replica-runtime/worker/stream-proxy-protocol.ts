/**
 * The frame-level stream proxy: what crosses so the worker can hold an
 * `IStreamClient` while the real socket stays on the main thread.
 *
 * The transport does NOT move, and two facts decided that. `buildHostStreamClient`
 * has a remote branch reaching `acquireRemoteSession`, a module-scoped
 * process-wide cache in which the RPC messenger, every durable stream client and
 * the app-wide client share exactly ONE `RemoteSession` per (hostId, userId) -
 * one Noise handshake, one relay socket, one re-auth loop. A worker importing
 * that module gets a second one, outside the process-wide wake sweep, and mobile
 * is remote-only. Second: the expensive decode is already ABOVE this seam.
 * `WsStreamClient` parses only the generic method-frame envelope and hands
 * `(envelope, binaryPayload)` onward, so the method-typed zod decode and the Yjs
 * apply are worker-side once the typed wrappers move - which is the point.
 *
 * Every member of `IStreamClient` / `IStreamSession` is therefore an EVENT or a
 * PUSH. There are no worker->main calls at all:
 *
 *   - every worker->main member returns `void` on the interface
 *     (`sendClientFrame`, `requestReconnect`, `close`);
 *   - the two that return a value (`subscribe`, `subscribeWithParamsProvider`)
 *     return an `IStreamSession` the worker CONSTRUCTS ITSELF, which is what the
 *     worker-assigned {@link StreamProxyOpen.streamId} buys - no reply is needed,
 *     so the synchronous return the interface promises is honoured without a
 *     round trip;
 *   - the schema-version reads are SYNCHRONOUS (`SchemaVersion | null`), and a
 *     call cannot answer a synchronous read, so they are pushed replicas.
 *
 * Payloads are structured-clone-safe by construction rather than by convention.
 * `StreamFrameEnvelope` is the parsed JSON of a text WS frame, so it round-trips
 * by definition; `SchemaVersion` is `{ major, minor }`; `StreamCloseReason`
 * carries `FatalErrorDetails`, which is strings and plain nested records. Only
 * the binary payload needs care, and it is TRANSFERRED - see
 * {@link StreamProxyFrame.binaryPayload}.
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
 * The methods this proxy serves - the three the epic runtime's wrappers open,
 * and no others.
 *
 * A CLOSED union is what makes the proxy writable without a single assertion.
 * A general `IStreamClient` proxy would have to turn a wire `method: string`
 * back into `keyof Registry & string` and `params: unknown` into
 * `ParamsOf<Registry, Method>`, and there is no cast-free construction for that
 * over a versioned registry. Over three known members there is: one table entry
 * per method, each checked against that method's own schema.
 *
 * `satisfies` rather than a type annotation, and the difference is the whole
 * point: an annotation would widen the keys to the registry's entire method set
 * and the union would stop being closed. This way the literal keys survive AND
 * a typo is a compile error, because the registry is what they are checked
 * against.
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
 * The open-request schema each method's params are narrowed with, main-side.
 *
 * Names each contract DIRECTLY rather than indexing the registry, because there
 * is no latest-line accessor for a stream registry - `versioned-stream-rpc.ts`
 * exports only `defineStreamRpcContract`, `defineVersionedStreamRpcRegistry`
 * and `validateVersionedStreamRpcRegistry`, and `getLatestContract` is typed for
 * the separately-branded unary registry. The existing down-translation reaches
 * its line by hand WITH a cast (`ws-stream-client.ts:2653`); naming the exported
 * contract avoids both the cast and a new protocol export.
 *
 * `parse()` returns that schema's `_output`. `ParamsOf<Registry, M>` is
 * `ExtractOpenRequest`, which `infer`s across every line and version and is
 * therefore a UNION of all of them - so the latest line's output is one member
 * of it and assigns with nothing asserted.
 *
 * THE DRIFT THIS OPENS, and why a pin guards it: these names are written by
 * hand. When a method grows a new line the worker, built from the registry,
 * emits latest-line params while this table still parses with the old schema -
 * a strict schema rejects the open, a loose one silently strips the new field,
 * and NEITHER is a compile error, because `ParamsOf`'s union still contains the
 * old output. The identity pin in
 * the proxy's suite compares each entry against the registry's highest
 * line/version and reddens when one is added.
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
 * The close a subscribe outside the union produces.
 *
 * Its OWN code, never `INCOMPATIBLE`: that one is read by
 * `isMethodIncompatibleClose` as a capability verdict about the connected host,
 * and reporting it here would pin a permanent "this host is too old" on a host
 * that is perfectly capable of a method the PROXY simply does not carry.
 */
export const STREAM_PROXY_UNKNOWN_METHOD_CODE = "PROXY_METHOD_NOT_CARRIED";

/**
 * The close a guarded body open produces when the
 * stream transport cannot pin a schema version. Terminal, so the caller skips
 * the read rather than open it unguarded; its own code for the same reason as
 * {@link STREAM_PROXY_UNKNOWN_METHOD_CODE}.
 */
export const STREAM_PROXY_CANNOT_PIN_CODE = "PROXY_CANNOT_PIN_VERSION";

/**
 * Opens one subscription.
 *
 * The `streamId` is assigned by the WORKER, and that is load-bearing rather than
 * a detail. `IStreamClient.subscribe` returns an `IStreamSession`
 * SYNCHRONOUSLY; if main assigned the id, the worker would have to await one
 * before handing back a session, and there is no `await` at that call site.
 */
export interface StreamProxyOpen {
  readonly streamId: number;
  readonly method: string;
  /**
   * The params for the first wire subscribe.
   *
   * Carried even when {@link withParamsProvider} is set, which removes an
   * ordering hazard rather than duplicating state: main's provider closure is
   * SEEDED from this value, so it always has something to return. Pushing the
   * first params separately would leave a window in which main subscribes with
   * nothing.
   */
  readonly params: unknown;
  /**
   * `true` for `subscribeWithParamsProvider`, so main re-reads its held value
   * before every wire subscribe including a reconnect re-declare.
   *
   * Three of the four wrappers use the provider form and one
   * (`epic.status.subscribe`) does not, so both `IStreamClient` members are
   * load-bearing; a proxy implementing only the provider form would look
   * complete against three of four factories.
   *
   * The provider itself cannot cross - `WsStreamClient` invokes it
   * SYNCHRONOUSLY inside subscribe (`ws-stream-client.ts:1930`), so main cannot
   * ask the worker and wait. The worker pushes instead
   * ({@link StreamProxyParams}), re-reading on every status transition it
   * observes, which is when a re-declare is imminent.
   *
   * ACCEPTED COST, and it is real: a reconnect that re-declares between a
   * worker-side state change and the push reporting it uses the previous
   * params. For an epic offering its root state that means offering a slightly
   * older state vector, which the CRDT converges from. Staleness, not loss -
   * but not nothing, and it must not be described as nothing.
   */
  readonly withParamsProvider: boolean;
  /** A task-selected state open asks main for this line and one declaration. */
  readonly requiredStateVersion?: SchemaVersion;
  /** The main-side status cycle the task used to select this state line. */
  readonly stateSelectionCycle?: number;
}

/** A fresh reading of a worker-side params provider. */
export interface StreamProxyParams {
  readonly streamId: number;
  readonly params: unknown;
}

/**
 * One frame, in whichever direction it is travelling.
 *
 * `binaryPayload` is TRANSFERRED, never copied - it is the Yjs update on the hot
 * path and copying it is the cost this relocation exists to avoid. The sender
 * hands it over through `takeBytesForTransfer`, which copies only when the view
 * does not own its whole buffer: transferring a partial view's buffer would
 * detach sibling views on the sending side and hand the receiver neighbouring
 * bytes it has no right to.
 *
 * The receiver must test it with `ArrayBuffer.isView` + `toStringTag`, NEVER
 * `instanceof`. A structured clone deserializes into the RECEIVING realm, and
 * under jsdom that realm is Node's while the module's binding is jsdom's - so
 * `instanceof` rejects a perfectly good payload. That is a validator whose
 * verdict depends on which realm minted the object, and it has already cost
 * this ticket one debugging round.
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
 * A status transition on one session.
 *
 * Delivered AFTER {@link StreamProxySessionVersion} for the same transition, so
 * a worker reacting to `open` already reads the version negotiated for it. That
 * ordering is achievable because the real session sets its version before it
 * transitions (`ws-stream-client.ts:1947` then `:1977`) and clears it on the
 * FIRST line of `resetForReconnect` (`:2430`), before the `reconnecting`
 * transition. Both edges were checked at source rather than assumed.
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
 * Narrows a received frame, on BOTH receive paths.
 *
 * One parser rather than one per direction, because the check that matters is
 * identical and a second copy is the one that gets written with `instanceof`.
 *
 * `instanceof Uint8Array` is the obvious spelling and it is WRONG here: it asks
 * "was this built by MY realm's constructor", and a structured clone
 * deserializes into the RECEIVING realm - which under jsdom is Node's while the
 * module's binding is jsdom's. That validator's verdict depends on which realm
 * minted the object, and it has already cost this ticket one debugging round.
 * `ArrayBuffer.isView` reads an internal slot and `toStringTag` is the type's
 * own, so both cross realms intact - and together they still reject a
 * `DataView` or an `Int16Array`, which is the point of checking at all.
 *
 * Returns the REASON on rejection rather than a bare `null`: a frame dropped
 * silently on a hot path is indistinguishable from a host that went quiet, and
 * this is the boundary a stale chunk or a foreign `postMessage` arrives at.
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
    // A `DataView` and an `Int16Array` both pass `ArrayBuffer.isView`; only the
    // tag separates them, and handing either to a typed consumer expecting Yjs
    // bytes produces a decode failure far from here.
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
