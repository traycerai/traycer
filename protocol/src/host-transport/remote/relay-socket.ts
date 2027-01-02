import type { DialPriority } from "../dial-priority";
import type {
  IStreamWebSocketFactory,
  StreamWebSocketLike,
  StreamWebSocketMessageEvent,
} from "../stream-websocket";
import {
  whenDialStarted,
  type WebSocketCloseEvent,
  type WebSocketErrorEvent,
} from "../websocket";
import type { TimerHandle, IntervalHandle } from "../timers";
import { assertRelayAttachUrlSecure } from "@traycer/protocol/host-transport/relay-attach-url";
import { createRelayPathEstimator } from "@traycer/protocol/host-transport/relay-liveness";
import {
  SOCKET_KEEPALIVE_PING,
  SOCKET_KEEPALIVE_PONG,
} from "@traycer/protocol/framework/ws-protocol";
import {
  RELAY_DIAL_TIMEOUT_MS,
  RELAY_AWAITING_PING_INTERVAL_MS,
  RELAY_AWAITING_PONG_TIMEOUT_MS,
  RELAY_PING_INTERVAL_MS,
  RELAY_PING_TICK_MS,
  RELAY_AWAITING_DEADLINE_CAP_MULTIPLE,
  RELAY_PONG_TIMEOUT_MS,
} from "./config";

// Each authenticated client socket to the relay carries one assigned sid and
// one Noise session. Noise and mux run above this transport. Binary frames
// carry only ciphertext because the relay already knows the socket's sid.
// The URL-only factory needs the ?grant=<jws> fallback for the client grant
// instead of the preferred Sec-WebSocket-Protocol header. Wait for attach_ack
// and renew in-band with reauth.
//
// The direct pool leg attaches on open without a grant. Keep ping/pong and
// wake detection, but ignore relay control messages. Only the relay has
// authority to park or end a session by reporting a detach or a lost peer.

/**
 * Identify a probe timeout by the close event's code and reason, never by
 * matching log text. The outstanding probe's policy decides immediate redial.
 */
export const RELAY_WAKE_PROBE_TIMEOUT_CLOSE_CODE = 4006;
export const RELAY_WAKE_PROBE_TIMEOUT_CLOSE_REASON = "relay-wake-probe-timeout";
/**
 * The one code for a leg this client gives up while it keeps the session. The
 * relay parks a session on it; 1000 would close the session for good.
 */
export const RELAY_RELINK_CLOSE_CODE = 4007;
export const RELAY_RELINK_CLOSE_REASON = "relay-relink";
const RELAY_DIAL_TIMEOUT_CLOSE_REASON = "relay-dial-timeout";
const RELAY_SOCKET_ERROR_CLOSE_REASON = "relay-socket-error";
const RELAY_MISSED_PONGS_CLOSE_REASON = "relay-missed-pongs";
const RELAY_PING_SEND_FAILED_CLOSE_REASON = "relay-ping-send-failed";

/**
 * The reasons this client itself ends a leg with. Any other reason came from
 * the other end of the socket and can be any text.
 */
export const RELAY_CLIENT_CLOSE_REASONS: ReadonlySet<string> = new Set([
  RELAY_WAKE_PROBE_TIMEOUT_CLOSE_REASON,
  RELAY_RELINK_CLOSE_REASON,
  RELAY_DIAL_TIMEOUT_CLOSE_REASON,
  RELAY_SOCKET_ERROR_CLOSE_REASON,
  RELAY_MISSED_PONGS_CLOSE_REASON,
  RELAY_PING_SEND_FAILED_CLOSE_REASON,
]);

/** The relay Worker's bound on the whole `prev` value. */
const RELAY_PREV_MAX_CHARS = 64;

/**
 * Keep `prev=<code>:<slug>` within 64 characters after `=`. Normalize spaced
 * reasons to lowercase ASCII letters and digits separated by hyphens. Invalid
 * formatting loses the whole value. The Worker reports unknown codes as `other`
 * and unknown reasons on known codes as `<code>:other`.
 */
export function relayPrevQueryValue(code: number, reason: string): string {
  const head = `${code}:`;
  const slug = reason
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, Math.max(0, RELAY_PREV_MAX_CHARS - head.length))
    .replace(/-+$/, "");
  return `${head}${slug}`;
}

/**
 * Preserve new relay kill reasons so older clients can retry unknown
 * transport losses. Known reasons such as `revoked` need specific handling.
 */
export type RelayKillReason =
  | "reauth_timeout"
  | "revoked"
  | "host_gone"
  | "suspended"
  | "policy_violation"
  /**
   * The host can no longer serve this Noise session and wants a fresh
   * handshake. Keep `not-host-evidence` provenance, but retry at the current
   * backoff rung because the host is alive and the congestion cap need not
   * apply.
   */
  | "session_reset"
  | (string & {});

export interface RelaySocketHandlers {
  /**
   * The relay assigned this client session its `sid`; bridging is live.
   * `resumeKey` is the key that claims `sid` back after this leg is lost, or
   * `null` from a relay that cannot park. A secret: never log it.
   */
  readonly onAttachAck: (sid: number, resumeKey: string | null) => void;
  /**
   * The socket reached WebSocket open, the point from which the relay owes
   * its `attach_ack` (`ATTACH_ACK_TIMEOUT_MS`). The wait before it is bounded
   * by the dial timer of this socket, which starts at the dial gate grant.
   */
  readonly onOpen: () => void;
  /** An opaque inbound DATA frame (Noise transport bytes for the layer above). */
  readonly onData: (ciphertext: Uint8Array) => void;
  /** Optional diagnostic: exact UTF-8 payload size, never the control text. */
  readonly onTextBytes?: (bytes: number) => void;
  /** The host's uplink dropped — pause; the same Noise session resumes on re-attach. */
  readonly onHostDetached: () => void;
  /** The host's uplink (re)attached — resume sends on the existing Noise session. */
  readonly onHostAttached: () => void;
  readonly onReauthAck: () => void;
  /** The peer is gone / the session was killed — the session must full-resume. */
  readonly onPeerGone: (reason: RelayKillReason) => void;
  /** A recoverable relay protocol error (no close). */
  readonly onError: (code: string, message: string) => void;
  /** The socket dropped (any cause) — the session reconnects from backoff. */
  readonly onClose: (info: {
    readonly code: number;
    readonly reason: string;
  }) => void;
}

export interface RelayLegEnd {
  readonly code: number;
  readonly reason: string;
}

/** Claims a parked relay session back onto a new leg. The key is a secret. */
export interface RelayResumeClaim {
  readonly sid: number;
  readonly key: string;
}

type RelayWrite = "sent" | "withheld" | "failed";

type RelayOperation =
  | "dial"
  | "claim"
  | "handshake"
  | "open"
  | "resume"
  | "replay"
  | "request"
  | "subscribe"
  | "continuation"
  | "maintenance"
  | "reauth";

export interface RelayPermission {
  readonly kind: RelayOperation;
  readonly leg: object;
  readonly attached: boolean;
  readonly streamId: number | null;
}

interface RelayLegOptions {
  // permit and dialCurrent are synchronous state reads that neither close the relay nor throw.
  /** The opening generation or the particular claim that owns this dial. */
  readonly dialCurrent?: () => boolean;
  readonly permit?: (operation: RelayPermission) => boolean;
  readonly attached?: (leg: RelaySocket) => boolean;
  readonly priority?: DialPriority;
  readonly attachBaseUrl: string;
  readonly grantJws: string;
  /**
   * Telemetry for the last attached leg, initially null. A dial that
   * never attached leaves this unchanged.
   */
  readonly previousLeg: RelayLegEnd | null;
  /** The session this dial claims back, or `null` for a fresh attach. */
  readonly resumeClaim: RelayResumeClaim | null;
  readonly webSocketFactory: IStreamWebSocketFactory;
  readonly handlers: RelaySocketHandlers;
}

interface DirectLegOptions {
  /** The peer's own `wss:` URL; no grant rides on it. */
  readonly directUrl: string;
  readonly webSocketFactory: IStreamWebSocketFactory;
  readonly handlers: RelaySocketHandlers;
}

interface LocalLegOptions {
  readonly localUrl: string;
  readonly webSocketFactory: IStreamWebSocketFactory;
  readonly handlers: RelaySocketHandlers;
  readonly onText: (text: string) => void;
  readonly sendPing: () => boolean | null;
}

export type RelaySocketOptions =
  | RelayLegOptions
  | DirectLegOptions
  | LocalLegOptions;

export class RelaySocket {
  private readonly handlers: RelaySocketHandlers;
  private readonly permit: RelayLegOptions["permit"];
  private readonly attached: RelayLegOptions["attached"];
  private readonly leg = {};
  /** A direct leg: the socket's open is the attach, and control frames are dropped. */
  private readonly direct: boolean;
  private readonly local: {
    readonly onText: (text: string) => void;
    readonly sendPing: () => boolean | null;
  } | null;
  private socket: StreamWebSocketLike | null;
  private opened = false;
  private closed = false;
  /** Dequeued by {@link cancelQueuedDial} before it ever dialed. */
  private dequeued = false;
  private dialTimer: TimerHandle | null = null;
  private pingTimer: IntervalHandle | null = null;
  /**
   * Armed exactly while a wake-time ping is outstanding, and disarmed by the
   * next inbound frame - so its survival to the deadline IS the verdict. See
   * {@link pokeKeepalive}.
   */
  private probeTimer: TimerHandle | null = null;
  /**
   * Monotonically increasing identity of the current wake-probe arm. Bumped
   * when an arm is raised AND when one is retired by an inbound answer, so a
   * scheduled deadline callback can prove it still speaks for the live arm.
   */
  private probeArmToken = 0;
  /** When the current arm's (possibly joined-earlier) deadline fires. */
  private probeDeadlineAt = 0;
  /**
   * True from the moment an arm is raised until an inbound frame answers it.
   * Deliberately NOT cleared by `close()` - see `pokeKeepalive`'s contract.
   */
  private probeUnanswered = false;
  /** The current arm's effective failure policy (upgrade-only merged). */
  private probeImmediateRedialOnFailure = false;
  /** Last time ANY frame arrived from the relay (pong, control, or data). */
  private lastInboundAt: number;
  /**
   * A send in an inbound handler can share the frame's millisecond.
   * Comparing timestamps would lose that send, applying the idle deadline
   * (60 s floor) instead of the fast one (12 s floor). Track event order.
   */
  private awaitingResponse = false;
  /** When the current unanswered-send run began; the fast deadline's origin. */
  private awaitingSince = 0;
  /**
   * {@link lastInboundAt} and {@link awaitingSince} with every sleep left in.
   * They say whether a sleep would have ended this leg. The other two can't:
   * the wake signal or a turn may have taken the sleep out of them before the
   * turn that would have ended it.
   */
  private lastInboundByTheClock: number;
  private awaitingSinceByTheClock = 0;
  private lastPingSentAt = 0;
  /** When the keepalive last had its scheduled turn; see {@link discountClockJumps}. */
  private lastTickAt = 0;
  /** Set by {@link surviveSleeps}; until then a long sleep ends this leg. */
  private onSleptThrough: (() => void) | null = null;
  /** A sleep that would have ended this leg did not, and the host has not answered since. */
  private sleptThrough = false;
  /**
   * Each leg measures its own path. The estimate can only lengthen
   * the two liveness deadlines beyond their respective floors.
   */
  private readonly path = createRelayPathEstimator();

  constructor(options: RelaySocketOptions) {
    this.handlers = options.handlers;
    this.direct = "directUrl" in options || "localUrl" in options;
    this.local =
      "localUrl" in options
        ? { onText: options.onText, sendPing: options.sendPing }
        : null;
    this.lastInboundAt = Date.now();
    this.lastInboundByTheClock = this.lastInboundAt;
    // Before the URL is built, let alone dialed: the grant goes into the query
    // string below. `beginConnectGuarded` catches a synchronous throw out of
    // this constructor and re-arms the backoff loop. A direct leg carries no
    // grant, but its mux frames - the bearer in `open` included - are not
    // sealed by anything but TLS, so it passes the same gate.
    let dialUrl: string;
    if ("localUrl" in options) {
      assertRelayAttachUrlSecure(options.localUrl);
      dialUrl = options.localUrl;
    } else if ("directUrl" in options) {
      assertRelayAttachUrlSecure(options.directUrl);
      dialUrl = options.directUrl;
    } else {
      assertRelayAttachUrlSecure(options.attachBaseUrl);
      dialUrl = withAttachQuery(
        options.attachBaseUrl,
        options.grantJws,
        options.previousLeg,
        options.resumeClaim,
      );
    }
    const priority =
      "directUrl" in options || "localUrl" in options
        ? "interactive"
        : (options.priority ?? "interactive");
    this.permit = "permit" in options ? options.permit : undefined;
    this.attached = "attached" in options ? options.attached : undefined;
    const kind =
      "resumeClaim" in options && options.resumeClaim !== null
        ? "claim"
        : "dial";
    const dialCurrent =
      "dialCurrent" in options ? options.dialCurrent : undefined;
    const current = (): boolean => !this.closed && dialCurrent?.() !== false;
    const admitted = (): boolean => this.permits(kind, null) && current();
    if (!admitted()) throw new Error("Relay dial withheld");
    const socket = options.webSocketFactory.create(dialUrl, priority);
    // The gate defers even an immediately available slot until after wiring.
    if (this.permit || dialCurrent) socket.setDialAdmission?.(admitted);
    this.socket = socket;
    this.wireSocket(socket);
    // Time queued for a dial slot says nothing about the relay.
    whenDialStarted(socket, () => {
      if (socket !== this.socket) {
        return;
      }
      this.dialTimer = setTimeout(() => {
        this.dialTimer = null;
        if (!this.opened) {
          this.fail(4000, RELAY_DIAL_TIMEOUT_CLOSE_REASON);
        }
      }, RELAY_DIAL_TIMEOUT_MS);
    });
    // A factory can also retire its caller before the session owns the leg.
    if (!current()) {
      this.close(1000, "dial-retired");
      throw new Error("Relay dial retired");
    }
  }

  get dialTiming(): StreamWebSocketLike["dialTiming"] {
    return this.socket?.dialTiming;
  }

  setQueuedPriority(priority: DialPriority): void {
    this.socket?.setDialPriority?.(priority);
  }

  /**
   * Silently cancel a queued dial and keep returning true once dequeued.
   * Trust the gate's ticket so we never close a newly granted socket and
   * release its slot to the next waiter.
   */
  cancelQueuedDial(): boolean {
    if (this.dequeued) return true;
    const socket = this.socket;
    if (socket === null || socket.cancelDial?.() !== true) return false;
    this.dequeued = true;
    this.close(1000, "withdrawn-before-dialing");
    return true;
  }

  permits(kind: RelayOperation, streamId: number | null): boolean {
    return (
      this.permit?.({
        kind,
        leg: this.leg,
        streamId,
        attached: this.attached?.(this) === true,
      }) ?? true
    );
  }

  private write(
    socket: StreamWebSocketLike,
    data: string | Uint8Array,
    kind: RelayOperation,
    streamId: number | null,
  ): RelayWrite {
    if (!this.permits(kind, streamId)) return "withheld";
    if (socket !== this.socket) return "failed";
    try {
      socket.send(data);
      return "sent";
    } catch {
      return "failed";
    }
  }

  sendData(ciphertext: Uint8Array): boolean {
    return this.sendOperation(ciphertext, "handshake", null) === "sent";
  }

  /** A refused operation must never enter socket-loss recovery. Only a
   * transport failure permits the session to replay its counted gap. */
  sendOperation(
    data: Uint8Array | string,
    kind: RelayOperation,
    streamId: number | null,
  ): RelayWrite {
    const socket = this.socket;
    if (socket === null || !this.opened) return "failed";
    const result = this.write(socket, data, kind, streamId);
    if (result === "sent") this.noteOutbound();
    return result;
  }

  sendLocalText(text: string): boolean {
    const socket = this.socket;
    if (this.local === null || socket === null || !this.opened) return false;
    try {
      socket.send(text);
      this.noteOutbound();
      return true;
    } catch {
      return false;
    }
  }

  /** Re-presents a fresh attach grant in-band on the live socket (§4b). */
  sendReauth(grantJws: string): boolean {
    return (
      this.sendOperation(
        JSON.stringify({ type: "reauth", grant: grantJws }),
        "reauth",
        null,
      ) === "sent"
    );
  }

  /**
   * Probe an open socket on wake. Intervals pause during a freeze and a
   * dropped socket can still look open. Check the idle deadline immediately,
   * then try a ping. The caller chooses a shorter probe timeout based on
   * the wake evidence, e.g. a mobile resume may warrant a faster verdict
   * than a desktop wake.
   *
   * Concurrent wake signals share one unanswered probe without another
   * probe ping. Keep the earliest deadline and allow immediate redial to
   * be enabled but never revoked by a joiner, regardless of arrival order.
   *
   * Any inbound frame retires the probe. Use the arm token to ignore stale
   * callbacks because lastInboundAt can reflect socket open or a previous
   * probe's answer. The next probe starts with its own policy.
   *
   * Timeout goes through {@link fail}. Preserve unanswered state and
   * policy across close. The session reads the policy for any loss
   * during the probe, including errors and missed pongs.
   * A new dial owns a fresh socket.
   */
  pokeKeepalive(
    probeTimeoutMs: number,
    immediateRedialOnFailure: boolean,
  ): void {
    if (this.closed || !this.opened) {
      return;
    }
    const now = Date.now();
    if (this.probeTimer !== null) {
      this.probeImmediateRedialOnFailure =
        this.probeImmediateRedialOnFailure || immediateRedialOnFailure;
      const joinedDeadlineAt = now + probeTimeoutMs;
      if (joinedDeadlineAt < this.probeDeadlineAt) {
        this.probeDeadlineAt = joinedDeadlineAt;
        clearTimeout(this.probeTimer);
        this.probeTimer = setTimeout(
          this.probeDeadlineCallback(this.probeArmToken),
          probeTimeoutMs,
        );
      }
      return;
    }
    // Neither a local veto nor a failed ping earns a silence deadline.
    if (!this.runKeepaliveTick() || this.closed) return;
    this.probeArmToken += 1;
    this.probeUnanswered = true;
    this.probeImmediateRedialOnFailure = immediateRedialOnFailure;
    this.probeDeadlineAt = now + probeTimeoutMs;
    this.probeTimer = setTimeout(
      this.probeDeadlineCallback(this.probeArmToken),
      probeTimeoutMs,
    );
  }

  /**
   * The deadline for one specific arm, pinned by token: a callback whose arm
   * has been retired (answered, or re-armed later) finds a different token
   * and does nothing, however late the runtime delivers it.
   */
  private probeDeadlineCallback(token: number): () => void {
    return () => {
      if (this.closed || token !== this.probeArmToken) {
        return;
      }
      this.probeTimer = null;
      this.fail(
        RELAY_WAKE_PROBE_TIMEOUT_CLOSE_CODE,
        RELAY_WAKE_PROBE_TIMEOUT_CLOSE_REASON,
      );
    };
  }

  /**
   * The session reads this after close. Once an inbound frame answers the
   * probe, its policy no longer applies to subsequent losses.
   */
  hasUnansweredImmediateRedialProbe(): boolean {
    return this.probeUnanswered && this.probeImmediateRedialOnFailure;
  }

  /**
   * Whether this leg reached WebSocket open. Retained after close so drop
   * accounting can distinguish a lost live leg from a failed dial.
   */
  hasOpened(): boolean {
    return this.opened;
  }

  close(code: number, reason: string): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.teardownTimers();
    const socket = this.socket;
    this.socket = null;
    if (socket === null) {
      return;
    }
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    try {
      socket.close(code, reason);
    } catch {
      // best-effort close
    }
  }

  private wireSocket(socket: StreamWebSocketLike): void {
    socket.onopen = () => {
      if (socket !== this.socket) {
        return;
      }
      this.opened = true;
      if (this.dialTimer !== null) {
        clearTimeout(this.dialTimer);
        this.dialTimer = null;
      }
      const now = Date.now();
      this.lastInboundAt = now;
      this.lastInboundByTheClock = now;
      this.awaitingResponse = false;
      this.awaitingSince = 0;
      this.lastPingSentAt = now;
      this.startKeepalive();
      this.handlers.onOpen();
      if (this.direct) {
        this.handlers.onAttachAck(0, null);
      }
    };
    socket.onmessage = (event: StreamWebSocketMessageEvent) => {
      if (socket !== this.socket) {
        return;
      }
      this.noteInbound();
      if (event.type === "binary") {
        this.handlers.onData(event.data);
        return;
      }
      if (this.handlers.onTextBytes !== undefined) {
        this.handlers.onTextBytes(
          new TextEncoder().encode(event.data).byteLength,
        );
      }
      this.handleTextFrame(event.data);
    };
    socket.onerror = (_event: WebSocketErrorEvent) => {
      if (socket !== this.socket) {
        return;
      }
      this.fail(4005, RELAY_SOCKET_ERROR_CLOSE_REASON);
    };
    socket.onclose = (event: WebSocketCloseEvent) => {
      if (socket !== this.socket) {
        return;
      }
      this.onSocketClosed(event.code, event.reason);
    };
  }

  private handleTextFrame(raw: string): void {
    if (this.local !== null) {
      this.local.onText(raw);
      return;
    }
    if (raw === SOCKET_KEEPALIVE_PONG) {
      // Every inbound frame proves liveness and clears a wake probe.
      // Only a pong can measure a round trip that we initiated.
      this.path.notePongReceived(Date.now());
      return;
    }
    if (raw === SOCKET_KEEPALIVE_PING) {
      // The relay auto-responds to pings; a relay-originated ping is not
      // expected, but answer it symmetrically to be safe.
      const socket = this.socket;
      if (socket !== null)
        this.write(socket, SOCKET_KEEPALIVE_PONG, "maintenance", null);
      return;
    }
    if (this.direct) {
      return;
    }
    const control = parseRelayControl(raw);
    if (control === null) {
      return;
    }
    this.dispatchControl(control);
  }

  private dispatchControl(control: RelayControlInbound): void {
    switch (control.type) {
      case "attach_ack":
        this.handlers.onAttachAck(control.sid, control.resumeKey);
        return;
      case "host_detached":
        this.handlers.onHostDetached();
        return;
      case "host_attached":
        this.handlers.onHostAttached();
        return;
      case "reauth_ack":
        this.handlers.onReauthAck();
        return;
      case "peer_gone":
      case "killed":
        this.handlers.onPeerGone(control.reason);
        return;
      case "error":
        this.handlers.onError(control.code, control.message);
        return;
    }
  }

  /**
   * Use the fast cadence while data, local text or reauth goes unanswered.
   * Counting keepalive pings would put idle background sessions on a
   * five-second cadence while awaiting each pong.
   */
  private isAwaitingResponse(): boolean {
    return this.awaitingResponse;
  }

  /**
   * Start the fast deadline at the first unanswered send. A healthy idle
   * socket's last pong may already be 25 s old, past the 12 s floor, so
   * timing from it could fail the socket as soon as the user types.
   */
  private noteOutbound(): void {
    if (this.awaitingResponse) {
      return;
    }
    this.awaitingResponse = true;
    this.awaitingSince = Date.now();
    this.awaitingSinceByTheClock = this.awaitingSince;
  }

  /**
   * Any inbound frame proves liveness. Clear the unanswered run and probe
   * before dispatch so a same-millisecond send in the handler starts a new
   * run.
   */
  private noteInbound(): void {
    this.lastInboundAt = Date.now();
    this.lastInboundByTheClock = this.lastInboundAt;
    this.awaitingResponse = false;
    this.clearProbe();
    if (this.sleptThrough) {
      this.sleptThrough = false;
      this.onSleptThrough?.();
    }
  }

  /**
   * From now on a sleep of the computer does not end this leg. Only for a host
   * on this computer that said it reads its open tasks again by itself after a
   * sleep: any other host does that only for a client that connects again.
   *
   * `onSleptThrough` runs with the host's first frame after a sleep that would
   * have ended the leg. Whoever waits for a reconnect to ask again hears of
   * the wake through it.
   */
  surviveSleeps(onSleptThrough: () => void): void {
    this.onSleptThrough = onSleptThrough;
  }

  /**
   * Whether the host has been silent too long, by `tooLong`. A sleep of the
   * computer is no part of that silence on a leg that survives it.
   */
  private missedDeadline(
    now: number,
    tooLong: (lastInboundAt: number, awaitingSince: number) => boolean,
  ): boolean {
    const byTheClock = tooLong(
      this.lastInboundByTheClock,
      this.awaitingSinceByTheClock,
    );
    this.discountClockJumps(now);
    if (!byTheClock || tooLong(this.lastInboundAt, this.awaitingSince)) {
      return byTheClock;
    }
    this.sleptThrough = true;
    return false;
  }

  /**
   * When both endpoints sleep together, discount clock jumps only on legs
   * that opted in. Require a full missed tick so a slightly late timer in
   * a hidden window still counts as silence.
   *
   * Subtract at most the excess delay that overlaps each silence, keeping
   * one tick or the actual silence if shorter. Repeated sleeps must still
   * let silence accumulate for a hung host. Clamp future timestamps after
   * a clock rollback so pings and timeouts need not wait for it to catch up.
   */
  private discountClockJumps(now: number): void {
    if (this.onSleptThrough === null) {
      return;
    }
    this.lastInboundAt = Math.min(this.lastInboundAt, now);
    this.awaitingSince = Math.min(this.awaitingSince, now);
    this.lastInboundByTheClock = Math.min(this.lastInboundByTheClock, now);
    this.awaitingSinceByTheClock = Math.min(this.awaitingSinceByTheClock, now);
    this.lastPingSentAt = Math.min(this.lastPingSentAt, now);
    const lateMs = now - this.lastTickAt - RELAY_PING_TICK_MS;
    if (lateMs < RELAY_PING_TICK_MS) {
      return;
    }
    const awake = (origin: number): number =>
      Math.max(origin, Math.min(origin + lateMs, now - RELAY_PING_TICK_MS));
    this.lastInboundAt = awake(this.lastInboundAt);
    this.awaitingSince = awake(this.awaitingSince);
  }

  private startKeepalive(): void {
    this.clearKeepalive();
    this.lastTickAt = Date.now();
    this.pingTimer = setInterval(() => {
      const now = Date.now();
      const awaiting = this.isAwaitingResponse();
      // Let jitter extend either deadline above its floor to avoid false
      // disconnects. Cap only the awaiting deadline so a stalled sample
      // cannot stretch the fast detector to the idle timeout.
      const floorMs = awaiting
        ? RELAY_AWAITING_PONG_TIMEOUT_MS
        : RELAY_PONG_TIMEOUT_MS;
      const derivedMs = this.path.deadlineMs(floorMs);
      const timeoutMs = awaiting
        ? Math.min(derivedMs, RELAY_AWAITING_DEADLINE_CAP_MULTIPLE * floorMs)
        : derivedMs;
      const missed = this.missedDeadline(
        now,
        (lastInboundAt, awaitingSince) => {
          const silentSince = awaiting
            ? Math.max(lastInboundAt, awaitingSince)
            : lastInboundAt;
          return now - silentSince >= timeoutMs;
        },
      );
      this.lastTickAt = now;
      if (missed) {
        this.fail(4004, RELAY_MISSED_PONGS_CLOSE_REASON);
        return;
      }
      const socket = this.socket;
      if (socket === null || !this.opened) {
        return;
      }
      const pingIntervalMs = awaiting
        ? RELAY_AWAITING_PING_INTERVAL_MS
        : RELAY_PING_INTERVAL_MS;
      if (now - this.lastPingSentAt < pingIntervalMs) {
        return;
      }
      this.lastPingSentAt = now;
      try {
        if (this.local === null) {
          if (!this.sendPing(socket)) return;
        } else {
          const sent = this.local.sendPing();
          if (sent === null) return;
          if (!sent) throw new Error("local ping not sent");
        }
        this.path.notePingSent(now);
      } catch {
        this.fail(4005, RELAY_PING_SEND_FAILED_CLOSE_REASON);
      }
    }, RELAY_PING_TICK_MS);
  }

  /**
   * On wake, fail an already stale leg without waiting out the probe.
   * Otherwise try to ping immediately, stamping lastPingSentAt so the
   * next scheduled tick won't send a duplicate.
   */
  private runKeepaliveTick(): boolean {
    if (this.closed || !this.opened) {
      return false;
    }
    const now = Date.now();
    const missed = this.missedDeadline(
      now,
      (lastInboundAt) =>
        now - lastInboundAt >= this.path.deadlineMs(RELAY_PONG_TIMEOUT_MS),
    );
    if (missed) {
      this.fail(4004, RELAY_MISSED_PONGS_CLOSE_REASON);
      return false;
    }
    const socket = this.socket;
    if (socket === null) {
      return false;
    }
    // Deliberately NOT timed into the estimator: this ping is sent at wake,
    // so its round trip carries the runtime's own resume cost and would
    // report the path as far worse than it is.
    this.path.retireRun();
    this.lastPingSentAt = Date.now();
    try {
      if (this.local === null) return this.sendPing(socket);
      if (this.local.sendPing() === false)
        throw new Error("local ping not sent");
      return true;
    } catch {
      this.fail(4005, RELAY_PING_SEND_FAILED_CLOSE_REASON);
      return false;
    }
  }

  private sendPing(socket: StreamWebSocketLike): boolean {
    const result = this.write(
      socket,
      SOCKET_KEEPALIVE_PING,
      "maintenance",
      null,
    );
    if (result === "failed")
      this.fail(4005, RELAY_PING_SEND_FAILED_CLOSE_REASON);
    return result === "sent";
  }

  private clearKeepalive(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  /**
   * Retire an answered probe. Invalidate late callbacks and clear the
   * immediate-redial policy so a later loss cannot inherit it.
   */
  private clearProbe(): void {
    if (this.probeTimer !== null) {
      clearTimeout(this.probeTimer);
      this.probeTimer = null;
    }
    if (this.probeUnanswered) {
      this.probeUnanswered = false;
      this.probeImmediateRedialOnFailure = false;
      this.probeArmToken += 1;
    }
  }

  private teardownTimers(): void {
    this.clearKeepalive();
    // Cancel the probe timer without calling clearProbe. The close
    // handler still needs the unanswered state and redial policy.
    if (this.probeTimer !== null) {
      clearTimeout(this.probeTimer);
      this.probeTimer = null;
    }
    if (this.dialTimer !== null) {
      clearTimeout(this.dialTimer);
      this.dialTimer = null;
    }
  }

  /** Local-side failure (timeout, error, missed pongs): close + notify drop. */
  private fail(code: number, reason: string): void {
    if (this.closed) {
      return;
    }
    this.close(code, reason);
    this.handlers.onClose({ code, reason });
  }

  private onSocketClosed(code: number, reason: string): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.teardownTimers();
    this.socket = null;
    this.handlers.onClose({ code, reason });
  }
}

/**
 * Appends the attach grant as a `?grant=` query param (fallback presentation),
 * `park=1` so the relay parks this leg's loss, `resume=<sid>:<key>` for a
 * claim, and `prev=<code>:<reason>` for the last leg that carried a session.
 */
function withAttachQuery(
  attachBaseUrl: string,
  grantJws: string,
  previousLeg: RelayLegEnd | null,
  resumeClaim: RelayResumeClaim | null,
): string {
  const separator = attachBaseUrl.includes("?") ? "&" : "?";
  const attach = `${attachBaseUrl}${separator}grant=${encodeURIComponent(grantJws)}&park=1`;
  const url =
    resumeClaim === null
      ? attach
      : `${attach}&resume=${encodeURIComponent(`${resumeClaim.sid}:${resumeClaim.key}`)}`;
  if (previousLeg === null) {
    return url;
  }
  return `${url}&prev=${encodeURIComponent(relayPrevQueryValue(previousLeg.code, previousLeg.reason))}`;
}

// -----------------------------------------------------------------------------
// Inbound relay→peer control parsing (mirror relay-do RelayControlMessage)
// -----------------------------------------------------------------------------

type RelayControlInbound =
  | { type: "attach_ack"; sid: number; resumeKey: string | null }
  | { type: "host_detached" }
  | { type: "host_attached" }
  | { type: "reauth_ack" }
  | { type: "peer_gone"; reason: RelayKillReason }
  | { type: "killed"; reason: RelayKillReason }
  | { type: "error"; code: string; message: string };

function parseRelayControl(raw: string): RelayControlInbound | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isControlRecord(parsed)) {
    return null;
  }
  const record = parsed;
  const type = record.type;
  if (type === "attach_ack" && record.role === "client") {
    return typeof record.sid === "number"
      ? {
          type: "attach_ack",
          sid: record.sid,
          resumeKey:
            typeof record.resumeKey === "string" ? record.resumeKey : null,
        }
      : null;
  }
  if (type === "host_detached") {
    return { type: "host_detached" };
  }
  if (type === "host_attached") {
    return { type: "host_attached" };
  }
  if (type === "reauth_ack") {
    return { type: "reauth_ack" };
  }
  if (
    (type === "peer_gone" || type === "killed") &&
    typeof record.reason === "string"
  ) {
    const reason: RelayKillReason = record.reason;
    return type === "peer_gone"
      ? { type: "peer_gone", reason }
      : { type: "killed", reason };
  }
  if (
    type === "error" &&
    typeof record.code === "string" &&
    typeof record.message === "string"
  ) {
    return { type: "error", code: record.code, message: record.message };
  }
  return null;
}

function isControlRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
