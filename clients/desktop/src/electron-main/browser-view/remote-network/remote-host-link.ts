import {
  LOOPBACK_NOT_ADMITTED_CODE,
  LOOPBACK_TARGET_REFUSED_CODE,
  type LoopbackAddress,
} from "@traycer/protocol/host/loopback-tunnel";
import { EGRESS_NOT_ADMITTED_CODE } from "@traycer/protocol/host/page-egress";
import type {
  IStreamSession,
  StreamMethodSupport,
} from "@traycer/protocol/host-transport/stream-session";
import {
  openHostTunnel,
  type HostTunnel,
  type HostTunnelResetReason,
} from "@traycer/protocol/host-transport/remote/tunnel-client";

/**
 * Allow the session resume window for a page connection during redial. Expiry
 * ends only that held connection and leaves the session alone.
 */
export const REMOTE_CONNECT_TIMEOUT_MS = 30_000;

export interface LoopbackTarget {
  readonly port: number;
  readonly address: LoopbackAddress;
}

/** A site the computer opens from where it is, looked up there by name. */
export interface EgressTarget {
  readonly host: string;
  readonly port: number;
}

export type RemoteTunnelTarget =
  | ({ readonly kind: "loopback" } & LoopbackTarget)
  | ({ readonly kind: "egress" } & EgressTarget);

export interface RemoteStreamSupport {
  readonly loopback: boolean;
  readonly egress: boolean;
}

/**
 * Main's relay session to one computer, as the link uses it. In production it
 * is a view onto the shared `(host, account)` session every main-process
 * consumer of that computer rides.
 */
export interface TunnelSessionPort {
  isReady(): boolean;
  /**
   * Ready with the host attached right now. Unlike `isReady()` this is false
   * inside the session's resume mask, where the host is away and a new
   * tunnel would be dropped at the mask's end.
   */
  isHostAttached(): boolean;
  isClosed(): boolean;
  /** The loopback method against this connection's manifest and capabilities. */
  tunnelSupport(): StreamMethodSupport;
  /** The page egress method, read the same way and on its own. */
  egressSupport(): StreamMethodSupport;
  openTunnelStream(target: LoopbackTarget): IStreamSession;
  openEgressStream(target: EgressTarget): IStreamSession;
  /**
   * Every edge where `isHostAttached()` turns true: a first open, a resume
   * (one inside the resume mask included), a replacement session.
   */
  onReady(listener: () => void): () => void;
  onSupportChange(listener: () => void): () => void;
  /** The terminal close, with the verdict when the host gave one. */
  onClosed(listener: (terminal: boolean) => void): () => void;
  /** Releases this view; the shared session lives on for its other users. */
  close(): void;
}

/** Why one connection failed. Only the proxy reads it, to answer the page. */
export type RemoteTunnelFailure =
  /** The host refused this target, or could not reach it. */
  | "refused"
  /** The host does not carry this stream on this session. */
  | "unsupported"
  /** The open tunnel reset: the session rebuilt instead of resuming, or the host closed it. */
  | "reset"
  /** The connection waited past the connect timeout while the session redialled. */
  | "timeout"
  /** The session ended for good, or never could be opened. */
  | "ended";

export interface RemoteTunnelHandlers {
  readonly onOpen: () => void;
  /** One inbound slice; owe one `ackConsumed(1)` once it has been drained. */
  readonly onData: (bytes: Uint8Array) => void;
  readonly onEnd: () => void;
  readonly onDrain: () => void;
  /** Both directions ended cleanly. Terminal. */
  readonly onFinished: () => void;
  /** Terminal; at most one of `onFinished` / `onFailed` fires. */
  readonly onFailed: (failure: RemoteTunnelFailure) => void;
}

export interface RemoteTunnel {
  /** Only after `onOpen`. `false` = stop reading until `onDrain`. */
  write(bytes: Uint8Array): boolean;
  end(): void;
  ackConsumed(frames: number): void;
  /** The page's side went away. Fires no handler. */
  close(): void;
}

export interface RemoteHostLinkDeps {
  /**
   * Acquires main's session to the computer, or `null` when main cannot open
   * one now (no verified account, no directory row). Called whenever a
   * connection needs a session and the link holds none that is alive.
   */
  readonly openSession: () => TunnelSessionPort | null;
  /** A session may be displaced before the directory notification arrives. */
  readonly current: (session: TunnelSessionPort) => boolean;
  /**
   * The session can no longer serve this computer: the host said this session
   * is not admitted, or closed it with a verdict. The owner tears the
   * partition's network down; nothing is retried here.
   */
  readonly onEndedForGood: () => void;
}

type ConnectionState =
  | { readonly kind: "held"; readonly timer: NodeJS.Timeout }
  | { readonly kind: "open"; readonly tunnel: HostTunnel }
  | { readonly kind: "done" };

interface Connection {
  readonly target: RemoteTunnelTarget;
  readonly handlers: RemoteTunnelHandlers;
  state: ConnectionState;
}

/**
 * One (account, computer)'s connections, each one tunnel stream on main's
 * relay session to that computer.
 *
 * A connection that arrives while the session is down, not yet opened,
 * reconnecting, or ready with its host away inside the resume mask is HELD,
 * never refused at once and never dialled direct. It ends on the session's
 * own outcome first: it opens its stream the moment the host is attached
 * again (resumed or replaced), and fails at once when the session ends for
 * good. While the session is still redialling it also has the page's connect
 * timeout.
 *
 * Nothing is held between connections: no grant, no task, no count.
 */
export class RemoteHostLink {
  private session: TunnelSessionPort | null = null;
  private stopSessionListeners: readonly (() => void)[] = [];
  private readonly connections = new Set<Connection>();
  private ended = false;

  constructor(private readonly deps: RemoteHostLinkDeps) {}

  hasSession(): boolean {
    return this.session !== null && !this.session.isClosed();
  }
  isAttached(): boolean {
    return this.session?.isHostAttached() ?? false;
  }

  isEnded(): boolean {
    return this.ended;
  }

  connect(
    target: RemoteTunnelTarget,
    handlers: RemoteTunnelHandlers,
  ): RemoteTunnel {
    const connection: Connection = {
      target,
      handlers,
      state: { kind: "done" },
    };
    const session = this.ended ? null : this.ensureSession();
    if (session === null) {
      // Deferred, so the caller holds the handle before any handler runs.
      queueMicrotask(() => {
        handlers.onFailed("ended");
      });
    } else if (
      session.isReady() &&
      supportFor(session, target) === "unsupported"
    ) {
      queueMicrotask(() => {
        handlers.onFailed("unsupported");
      });
    } else {
      this.connections.add(connection);
      if (isUsable(session, target)) this.start(connection, session);
      else this.hold(connection);
    }
    return {
      write: (bytes) =>
        connection.state.kind === "open"
          ? connection.state.tunnel.write(bytes)
          : false,
      end: () => {
        if (connection.state.kind === "open") connection.state.tunnel.end();
      },
      ackConsumed: (frames) => {
        if (connection.state.kind === "open") {
          connection.state.tunnel.ackConsumed(frames);
        }
      },
      close: () => {
        this.settle(connection);
      },
    };
  }

  /**
   * What the computer's session says about each of the two streams, once it
   * knows, after its first `openAck`; `no-session` when none could be opened;
   * `null` when the session closed or `timeoutMs` passed first. Opens the
   * session if needed.
   */
  probeSupport(
    timeoutMs: number,
  ): Promise<RemoteStreamSupport | "no-session" | null> {
    const session = this.ended ? null : this.ensureSession();
    if (session === null) return Promise.resolve("no-session");
    return new Promise((resolve) => {
      const stops: (() => void)[] = [];
      const finish = (answer: RemoteStreamSupport | null): void => {
        clearTimeout(timer);
        for (const stop of stops) stop();
        resolve(answer);
      };
      const check = (): void => {
        if (session.isClosed()) {
          finish(null);
          return;
        }
        const loopback = session.tunnelSupport();
        const egress = session.egressSupport();
        if (loopback === "unknown" || egress === "unknown") return;
        finish({
          loopback: loopback === "supported",
          egress: egress === "supported",
        });
      };
      const timer = setTimeout(() => {
        finish(null);
      }, timeoutMs);
      stops.push(
        session.onSupportChange(check),
        session.onClosed(() => {
          finish(null);
        }),
      );
      check();
    });
  }

  /** A new registration cannot take over a previous page's buffered bytes. */
  replaceSession(): void {
    if (this.ended) return;
    const prior = [...this.connections];
    this.releaseSession();
    for (const connection of prior) this.fail(connection, "reset");
  }

  /**
   * The session ended for good: sign-out, an account change, the computer
   * removed, or the host's refusal. Every connection fails now, held or open,
   * and the link takes no new ones.
   */
  end(): void {
    if (this.ended) return;
    this.ended = true;
    this.failAll("ended");
    this.releaseSession();
  }

  private ensureSession(): TunnelSessionPort | null {
    const current = this.session;
    if (current) {
      if (!current.isClosed() && this.deps.current(current)) return current;
      this.replaceSession();
      if (this.ended || this.session) return this.session;
    }
    const session = this.deps.openSession();
    if (session === null) return null;
    if (this.ended || this.session || !this.deps.current(session)) {
      session.close();
      return null;
    }
    this.session = session;
    const stops = [
      session.onReady(() => {
        this.startHeld(session);
      }),
      session.onSupportChange(() => {
        this.startHeld(session);
      }),
      session.onClosed((terminal) => {
        this.onSessionClosed(session, terminal);
      }),
    ];
    if (this.session !== session) {
      for (const stop of stops) stop();
      return null;
    }
    this.stopSessionListeners = stops;
    return session;
  }

  private releaseSession(): void {
    const session = this.session;
    this.session = null;
    for (const stop of this.stopSessionListeners) stop();
    this.stopSessionListeners = [];
    session?.close();
  }

  private onSessionClosed(session: TunnelSessionPort, terminal: boolean): void {
    if (session !== this.session) return;
    const prior = [...this.connections];
    const refused = terminal && this.deps.current(session);
    this.releaseSession();
    for (const connection of prior) this.fail(connection, "ended");
    if (refused && !this.session && !this.ended) this.deps.onEndedForGood();
  }

  private hold(connection: Connection): void {
    connection.state = {
      kind: "held",
      timer: setTimeout(() => {
        if (connection.state.kind === "held") this.fail(connection, "timeout");
      }, REMOTE_CONNECT_TIMEOUT_MS),
    };
  }

  private startHeld(session: TunnelSessionPort): void {
    const held = [...this.connections].filter(
      (connection) => connection.state.kind === "held",
    );
    for (const connection of held) {
      if (session !== this.session) return;
      if (!this.deps.current(session)) {
        this.replaceSession();
        return;
      }
      if (connection.state.kind !== "held") continue;
      if (
        session.isReady() &&
        supportFor(session, connection.target) === "unsupported"
      ) {
        this.fail(connection, "unsupported");
      } else if (isUsable(session, connection.target)) {
        this.start(connection, session);
      }
    }
  }

  private start(connection: Connection, session: TunnelSessionPort): void {
    if (connection.state.kind === "held") clearTimeout(connection.state.timer);
    if (this.session !== session || !this.deps.current(session)) {
      this.connections.delete(connection);
      connection.state = { kind: "done" };
      queueMicrotask(() => connection.handlers.onFailed("reset"));
      return;
    }
    let tunnel: HostTunnel;
    try {
      tunnel = openHostTunnel(openStream(session, connection.target), {
        onOpen: () => {
          connection.handlers.onOpen();
        },
        onData: (bytes) => {
          connection.handlers.onData(bytes);
        },
        onEnd: () => {
          connection.handlers.onEnd();
        },
        onDrain: () => {
          connection.handlers.onDrain();
        },
        onFinished: () => {
          if (connection.state.kind !== "open") return;
          connection.state = { kind: "done" };
          this.connections.delete(connection);
          connection.handlers.onFinished();
        },
        onReset: (reason) => {
          if (this.session === session) this.onTunnelReset(connection, reason);
        },
      });
    } catch {
      connection.state = { kind: "done" };
      this.connections.delete(connection);
      queueMicrotask(() => {
        connection.handlers.onFailed("unsupported");
      });
      return;
    }
    if (session !== this.session || !this.connections.has(connection)) {
      tunnel.reset();
      return;
    }
    connection.state = { kind: "open", tunnel };
  }

  private onTunnelReset(
    connection: Connection,
    reason: HostTunnelResetReason,
  ): void {
    if (connection.state.kind !== "open") return;
    connection.state = { kind: "done" };
    this.connections.delete(connection);
    const code = reason.kind === "fatal" ? reason.details.code : null;
    if (
      code === LOOPBACK_NOT_ADMITTED_CODE ||
      code === EGRESS_NOT_ADMITTED_CODE
    ) {
      // Never retried: the host is closing this session at the same moment,
      // and the owner's teardown follows.
      const session = this.session;
      connection.handlers.onFailed("refused");
      if (session && this.session === session && this.deps.current(session))
        this.deps.onEndedForGood();
      return;
    }
    if (code === LOOPBACK_TARGET_REFUSED_CODE) {
      connection.handlers.onFailed("refused");
      return;
    }
    if (code === "INCOMPATIBLE") {
      connection.handlers.onFailed("unsupported");
      return;
    }
    connection.handlers.onFailed(reason.kind === "fatal" ? "refused" : "reset");
  }

  private failAll(failure: RemoteTunnelFailure): void {
    for (const connection of [...this.connections]) {
      this.fail(connection, failure);
    }
  }

  private fail(connection: Connection, failure: RemoteTunnelFailure): void {
    if (connection.state.kind === "done") return;
    this.settle(connection);
    connection.handlers.onFailed(failure);
  }

  /** Ends the connection on this side without telling its handlers. */
  private settle(connection: Connection): void {
    const state = connection.state;
    connection.state = { kind: "done" };
    this.connections.delete(connection);
    if (state.kind === "held") clearTimeout(state.timer);
    if (state.kind === "open") state.tunnel.reset();
  }
}

/**
 * A new tunnel opens only with the host attached. `isReady()` also answers
 * true inside the resume mask, and a tunnel opened there is reset when the
 * mask ends before the host returns: held instead, it opens on the resume.
 */
function isUsable(
  session: TunnelSessionPort,
  target: RemoteTunnelTarget,
): boolean {
  return (
    session.isHostAttached() && supportFor(session, target) === "supported"
  );
}

function supportFor(
  session: TunnelSessionPort,
  target: RemoteTunnelTarget,
): StreamMethodSupport {
  return target.kind === "loopback"
    ? session.tunnelSupport()
    : session.egressSupport();
}

/** The request is strict on the wire: it carries the target's own fields only. */
function openStream(
  session: TunnelSessionPort,
  target: RemoteTunnelTarget,
): IStreamSession {
  return target.kind === "loopback"
    ? session.openTunnelStream({ port: target.port, address: target.address })
    : session.openEgressStream({ host: target.host, port: target.port });
}
