import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { StreamDialTiming } from "./stream-websocket";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import {
  SESSION_CLOSED_FATAL_CODE,
  SESSION_NOT_READY_FATAL_CODE,
} from "@traycer/protocol/framework/stream-ws-protocol";

/**
 * Interface for a single open `/stream` subscription. Returned by
 * `WsStreamClient.subscribe(...)` once it has declared a streaming method on
 * the connection. The shape is intentionally generic - the discriminated
 * frame shape authored by each contract (`epicSubscribeServerFrameSchema`,
 * `notificationsSubscribeServerFrameSchema`, ...) is applied above this
 * layer by the typed wrappers that consume it.
 *
 * Lifecycle:
 *   - The session opens lazily on `WsStreamClient.subscribe(...)` - the
 *     client dials, runs the open/openAck handshake, mirrors the
 *     compatibility check, then re-declares the same streaming method with
 *     its current parameters on every reconnect so the consumer never
 *     re-subscribes by hand.
 *   - Inbound text envelopes are delivered through `onServerFrame` paired
 *     with a binary payload iff `envelope.hasBinaryPayload === true`
 *     (per the `/stream` wire protocol - a binary WS frame is the payload
 *     of the immediately preceding text envelope).
 *   - Outbound frames are sent through `sendClientFrame`. When the caller
 *     supplies a non-null binary payload the transport emits the text
 *     envelope immediately followed by a binary frame.
 *   - Status changes flow through `onStatusChange` so callers can surface a
 *     connection indicator without owning the reconnect loop themselves.
 *   - `close()` is idempotent and stops further reconnect attempts.
 */
export type StreamConnectionStatus =
  | "connecting"
  | "open"
  | "reconnecting"
  | "closed";

/**
 * Reason surfaced alongside `"closed"` transitions so the consumer can
 * distinguish between caller-initiated teardown and fatal-error closes
 * originating from the host or the mirror compatibility check.
 */
export type StreamCloseReason =
  | { readonly kind: "caller" }
  | {
      readonly kind: "fatalError";
      readonly details: FatalErrorDetails;
      /** Set only when this close is a sign-in verdict; every other fatal close sets null. */
      readonly signInVerdict: StreamSignInVerdict | null;
    };

/** A judged sign-in, as a stream's terminal close names it. */
export interface StreamSignInVerdict {
  /** hostSignInKey of the sign-in judged rejected. */
  readonly signIn: string;
}

/**
 * Whether a close reason PROVES the connected host cannot serve this session's
 * method at all - the fatal class that is a statement about the host's
 * CAPABILITY rather than about this attempt.
 *
 * A remote session also exposes manifest-derived capability evidence after its
 * `openAck`, but this remains the terminal proof for a stream already being
 * opened. The local `StreamSession` reaches the same close through its mirror
 * check, so a caller reading this gets one answer on both transports.
 *
 * Deliberately a WHITELIST rather than "any fatal". `CLIENT_CLOSED` (a late
 * subscribe on a torn-down client), `UNAUTHORIZED`, `STREAM_MESSAGE_TOO_LARGE`
 * and the transport timeouts all arrive through this same
 * channel and say nothing about what the host can serve. Reading any of them as
 * incompatibility would pin a permanent "this host is too old" verdict on a
 * failure the next dial clears - and worse, on hosts that are perfectly capable.
 *
 * `INCOMPATIBLE` is the whole list, because it is the whole set that is
 * actually emitted here: `checkStreamMethodCompatibility` (both the local
 * mirror check and `RemoteSession.openSubscription`) is the only producer of a
 * capability fatal on a stream. `DOWNGRADE_UNSUPPORTED` reads like a member and
 * is NOT one - it is a `DowngradeResult` error on a unary RPC result, never a
 * `FatalErrorDetails.code` - so adding it would widen this to a code that
 * cannot arrive, which no test could ever hold honest. `FatalErrorDetails.code`
 * is an open `string` by design (older hosts must be able to send codes we do
 * not know), so this cannot be a total switch; it is a membership test, and it
 * must only name codes with a real emitter.
 */
export function isMethodIncompatibleClose(
  reason: StreamCloseReason | null,
): boolean {
  if (reason === null || reason.kind !== "fatalError") {
    return false;
  }
  return reason.details.code === "INCOMPATIBLE";
}

/**
 * Whether an incompatibility close is explicitly attributed to `method`.
 *
 * A connection-wide protocol skew may carry the same `INCOMPATIBLE` code with
 * no per-method details. Consumers must not treat that as proof that one
 * optional method is absent, because doing so can incorrectly enter a legacy
 * fallback instead of surfacing the connection incompatibility.
 */
export function isIncompatibleCloseForMethod(
  reason: StreamCloseReason | null,
  method: string,
): boolean {
  if (!isMethodIncompatibleClose(reason) || reason?.kind !== "fatalError") {
    return false;
  }
  return (
    reason.details.incompatibleMethods?.some(
      (details) => details.method === method,
    ) === true
  );
}

/**
 * Whether a fatal close on `method` is a host-side session LIFECYCLE refusal:
 * the host could not serve this subscribe at this moment, and says nothing
 * about the chat. Both transports retry it on their ordinary backoff instead
 * of going terminal, and publish its details as the `retryCause` of the
 * `reconnecting` transition (see `SESSION_NOT_READY_FATAL_CODE`).
 *
 * `chat.subscribe` only, because the codes are the chat session's. A host
 * that sends them without `retryable` is one released before they were
 * flagged; on any other method they carry no such meaning and keep their
 * terminal reading.
 */
export function isRetryableSessionLifecycleFatal(
  method: string,
  details: FatalErrorDetails,
): boolean {
  return (
    method === "chat.subscribe" &&
    (details.code === SESSION_NOT_READY_FATAL_CODE ||
      details.code === SESSION_CLOSED_FATAL_CODE)
  );
}

/**
 * Frame envelope shape exposed to session consumers. The `kind` discriminant
 * plus `hasBinaryPayload` is the minimum the transport needs to route each
 * frame; every other field is contract-specific and is preserved verbatim
 * from the wire so the typed wrappers can narrow against their Zod schema.
 */
export type StreamFrameEnvelope = {
  readonly kind: string;
  readonly hasBinaryPayload: boolean;
  readonly [key: string]: unknown;
};

export type ServerFrameHandler = (
  envelope: StreamFrameEnvelope,
  binaryPayload: Uint8Array | null,
) => void;

/**
 * What a status transition means for the subscription behind the stream, which
 * the status alone cannot say: the status is what a person should be told, and
 * this is what a consumer should do with its state.
 *
 * - `"held"`, on `reconnecting`: the connection is down, so the host must not
 *   read as live, but it holds this subscription and its frames continue in
 *   order on a resume. Keep per-cycle state. Frames sent now queue.
 *   A stream held before its first frame arrived is the exception on both
 *   counts: frames sent now drop as on any `reconnecting`, and its first frame
 *   brings `open` with `null`, because that snapshot really is coming. Such a
 *   stream also hears each claim mint that produces no grant while the
 *   session relinks, as another `"held"` carrying the mint's `retryCause`. A
 *   claim dial that fails after its mint succeeded tells it nothing. A relink
 *   that outlasts `RESUME_HOLD_MS` turns it with `null`, and every later
 *   failed mint of that relink does the same.
 * - `"continued"`, on `open`: the same subscription went on. No re-subscribe
 *   ran and no snapshot is coming, so this does not start a cycle.
 * - `null`, on every other transition, including a `reconnecting` that follows
 *   `"held"`: the subscription is gone, and the next `open` is a fresh cycle.
 *
 * Its own argument because `reconnecting` and `open` have to keep meaning what
 * they say to every reader of the status. A listener that takes three
 * parameters never sees this one. Only a session that negotiated resume sends
 * anything but `null`.
 */
export type StreamContinuity = "held" | "continued" | null;

/**
 * `retryCause` is the host's reason for a RETRYABLE close, delivered on the
 * `reconnecting` transition that close causes, and `null` on every other
 * transition. A consumer that counts failed attempts records it (the chat
 * store's `PreSnapshotRetryEvidence.code`).
 *
 * It is its own argument, not a `StreamCloseReason`, because that type
 * describes a CLOSE and is read that way: readers across the clients check
 * `reason.kind` without checking the status first (the browser view maps any
 * `fatalError` to failed, and several subscription hooks read anything but
 * `caller` as a failure), so a reason on a `reconnecting` transition would
 * turn every retry into a failure there. A listener that takes two
 * parameters never sees this one.
 *
 * `continuity` says whether this transition belongs to one subscription that
 * outlives the outage; see {@link StreamContinuity}.
 */
export type StatusChangeHandler = (
  status: StreamConnectionStatus,
  reason: StreamCloseReason | null,
  retryCause: FatalErrorDetails | null,
  continuity: StreamContinuity,
) => void;

/** Local diagnostic sample. Only the first SUBSCRIBE write may fill it. */
export interface StreamDialCapture {
  dial: StreamDialTiming | undefined;
}

export interface IStreamSession {
  /**
   * The carrier of a resumable stream can be detached while its first frame
   * is still arriving. A consumer that cannot queue edits across a rebuild
   * can check attachment separately from the subscription's open cycle.
   */
  readonly hostAttachment?: {
    isHostAttached(): boolean;
    /** Includes the initial detach, before the connection status changes. */
    subscribeAttachmentChange(listener: () => void): () => void;
  };
  captureFirstSubscribeDial?(capture: StreamDialCapture): void;
  /** Method support from this session's current handshake, if exposed. */
  getHandshakeMethodSupport?(method: string): boolean | null;
  /** The pool handshake used for this stream's most recent subscribe attempt. */
  getPoolStreamHandshake?(): ReadonlyMap<string, SchemaVersion> | null;

  /**
   * Sends a client frame authored by the active streaming contract. The
   * transport emits the JSON-encoded envelope first, followed (when
   * `binaryPayload !== null`) by a binary WS frame carrying the raw bytes.
   *
   * If the connection is mid-reconnect the frame is dropped on the floor -
   * streaming contracts are fire-and-forget by design (decision #9 in the
   * tech plan), and Y.js CRDT convergence absorbs any missed update once
   * the socket returns. A stream that is `held` (see {@link StreamContinuity})
   * is the exception: the frame queues, reaches the host after the resume, and
   * is discarded only if the session rebuilds instead.
   */
  sendClientFrame(
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array | null,
  ): void;

  /**
   * Installs the single handler that receives every non-control server
   * frame. The envelope is the parsed JSON of the text WS frame; the
   * binary payload is `null` unless `envelope.hasBinaryPayload` is `true`,
   * in which case it is the companion binary WS frame that followed.
   *
   * Only one handler may be installed; installing a second replaces the
   * first (matching the native WebSocket `onmessage` contract).
   */
  onServerFrame(handler: ServerFrameHandler): void;

  /**
   * Installs the single connection-status handler. Fired on every
   * transition of the reconnect state machine so UI can surface an
   * indicator without owning the lifecycle.
   */
  onStatusChange(handler: StatusChangeHandler): void;

  /**
   * Asks this session to discard its current socket and reconnect through its
   * existing backoff state machine. Consumers keep the same session and never
   * create their own reconnect loop. No-op when there is no current socket or
   * the session has already been closed.
   */
  requestReconnect(): void;

  /**
   * Whether this session's subscribe frame - its open request - has been
   * handed to a socket, on any connection. Never resets.
   *
   * Every transport re-sends a session's open request on each reconnect. For a
   * stream whose open request STARTS work (an import, a deletion), a re-send
   * after the host received the first one starts that work again. Read inside
   * the `reconnecting` transition, which every transport emits before it
   * re-sends: `true` means the host may have the request, so the replay must
   * not go out; `false` means nothing was sent, and the replay is the request
   * the person made.
   *
   * It turns `true` on the send, not on `open` and not on a frame from the
   * host: the host acts on a request whose answer may never arrive.
   */
  hasSentOpenRequest(): boolean;

  /**
   * The schema version THIS session negotiated for its method, or `null` before
   * the handshake has settled (and again after a disconnect drops it).
   *
   * Takes no method argument: a session is bound to one streaming method for
   * life, so the method is already implied.
   *
   * Prefer this over `IHostStreamClient.getMethodSchemaVersion(method)`
   * ANYWHERE a specific session's frames are being parsed, gated, or sent. That
   * accessor is client-wide per method: `reconcileMethodSchemaVersion` reports
   * whichever live session for the method it reaches first, so with two streams
   * open on one client - two repos, two chat tabs - it can describe the OTHER
   * one. The skew is not exotic; a reconnect may reach a new host incarnation
   * and renegotiate one session while its sibling keeps the version it had.
   *
   * `null` must be treated as "not yet known", never as a floor or a ceiling:
   * fall back to the same conservative default the caller would use before any
   * handshake, and never to the client-wide value - that reintroduces exactly
   * the skew this exists to remove.
   */
  getNegotiatedSchemaVersion(): SchemaVersion | null;

  /**
   * Tears down the session: cancels any pending reconnect backoff, closes
   * the current socket (if any), and transitions status to `"closed"`.
   * Idempotent.
   */
  close(): void;
}

/**
 * A session that says when its transport waits out a backoff before its next
 * dial or attach, apart from its status: a `reconnecting` alone does not say
 * whether the next attempt follows at once. No status reader counts it.
 */
export interface BackoffSignalling {
  /**
   * Told each time this session enters backoff. Not told for an attempt that
   * follows at once, including a recovery's own timed redial after a
   * `rotated`, nor at a terminal end, which `closed` reports. Returns the
   * unsubscribe.
   */
  onBackoffEntered(listener: () => void): () => void;
}

/** Whether `session` says when it enters backoff ({@link BackoffSignalling}). */
export function signalsBackoff(
  session: IStreamSession,
): session is IStreamSession & BackoffSignalling {
  return (
    "onBackoffEntered" in session &&
    typeof session.onBackoffEntered === "function"
  );
}

/**
 * What a transport can currently say about whether the connected host serves
 * a stream method: `"unknown"` until the handshake (or a subscribe attempt)
 * has produced evidence either way.
 */
export type StreamMethodSupport = "unknown" | "supported" | "unsupported";
