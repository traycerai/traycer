import {
  EGRESS_HOST_MAX_CHARS,
  LOOPBACK_NOT_ADMITTED_CODE,
  LOOPBACK_TARGET_REFUSED_CODE,
  type LoopbackAddress,
} from "@traycer/protocol/host/loopback-tunnel";
import type { StreamMethodSupport } from "@traycer/protocol/host-transport/stream-session";
import {
  openEgressTunnel,
  openLoopbackSessionTunnel,
  type HostTunnel,
  type HostTunnelHandlers,
  type HostTunnelResetReason,
  type TunnelStreamClient,
} from "@traycer-clients/shared/host-transport/remote/tunnel-client";

/**
 * A page's connect timeout while the session to its computer is redialling:
 * the window a session resumes within (`rt-p6`, A4). It decides nothing about
 * the session and ends nothing but the one held connection.
 */
export const REMOTE_CONNECT_TIMEOUT_MS = 30_000;

export interface LoopbackTarget {
  readonly port: number;
  readonly address: LoopbackAddress;
}

export interface EgressTarget {
  readonly host: string;
  readonly port: number;
}

export interface RemoteHostSupport {
  readonly ready: boolean;
  readonly loopback: StreamMethodSupport;
  readonly egress: StreamMethodSupport;
}

export type ProbeSupportResult =
  | {
      readonly kind: "settled";
      readonly loopback: "supported" | "unsupported";
      readonly egress: "supported" | "unsupported";
    }
  | { readonly kind: "no-session" }
  | { readonly kind: "unavailable" };

/**
 * Main's relay session to one computer, as the link uses it. In production it
 * is a view onto the shared `(host, account)` session every main-process
 * consumer of that computer rides.
 */
export interface TunnelSessionPort extends TunnelStreamClient {
  isReady(): boolean;
  isClosed(): boolean;
  /** The loopback tunnel method against this connection's manifest and capabilities. */
  tunnelSupport(): StreamMethodSupport;
  /** The home-egress tunnel method against this connection's manifest and capabilities. */
  egressSupport(): StreamMethodSupport;
  /** Every ready boundary: a first open, a resume, a replacement session. */
  onReady(listener: () => void): () => void;
  onSupportChange(listener: () => void): () => void;
  /** The terminal close, with the verdict when the host gave one. */
  onClosed(listener: (terminal: boolean) => void): () => void;
  /** Releases this view; the shared session lives on for its other users. */
  close(): void;
}

/** Why one connection failed. Only the proxy reads it, to answer the page. */
export type RemoteTunnelFailure =
  /** The host refused this target (`LOOPBACK_TARGET_REFUSED` or another verdict). */
  | "refused"
  /** The host does not carry this stream on this session. */
  | "unsupported"
  /** The open tunnel reset: the session reconnected or the host closed it. */
  | "reset"
  /** The connection waited past the page's connect timeout without a ready session. */
  | "timeout"
  /** The link ended (account change, sign-out, removal, not admitted, quit). */
  | "ended";

export interface RemoteTunnelHandlers {
  readonly onOpen: () => void;
  readonly onData: (bytes: Uint8Array) => void;
  readonly onEnd: () => void;
  readonly onDrain: () => void;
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
  /**
   * The session can no longer serve this computer: the host said this session
   * is not admitted, or closed it with a verdict. The owner tears the
   * partition's network down; nothing is retried here.
   */
  readonly onEndedForGood: () => void;
  /** Fires when the active session's ready/method support snapshot updates. */
  readonly onSupportChange: (support: RemoteHostSupport) => void;
}

type TunnelRequest =
  | { readonly kind: "loopback"; readonly target: LoopbackTarget }
  | { readonly kind: "egress"; readonly target: EgressTarget };

type ConnectionState =
  | { readonly kind: "held"; readonly timer: NodeJS.Timeout }
  | { readonly kind: "open"; readonly tunnel: HostTunnel }
  | { readonly kind: "done" };

interface Connection {
  readonly request: TunnelRequest;
  readonly handlers: RemoteTunnelHandlers;
  state: ConnectionState;
}

const CLOSED_TUNNEL: RemoteTunnel = {
  write: () => false,
  end: () => undefined,
  ackConsumed: () => undefined,
  close: () => undefined,
};

/**
 * One (account, computer)'s connections, each one tunnel stream on main's
 * relay session to that computer.
 *
 * A connection that arrives while the session is down, not yet opened or
 * reconnecting is HELD, never refused at once and never dialled direct. It
 * ends on the session's own outcome first: it opens its stream the moment the
 * session is usable again (resumed or replaced), and fails at once when the
 * session ends for good. While the session is still redialling it also has
 * the page's connect timeout.
 *
 * Nothing is held between connections: no grant, no task, no count.
 */
export class RemoteHostLink {
  private session: TunnelSessionPort | null = null;
  private stopSessionListeners: readonly (() => void)[] = [];
  private readonly connections = new Set<Connection>();
  private ended = false;

  constructor(private readonly deps: RemoteHostLinkDeps) {}

  isEnded(): boolean {
    return this.ended;
  }

  currentSupport(): RemoteHostSupport | null {
    const session = this.session;
    if (session === null || session.isClosed()) return null;
    return supportSnapshot(session);
  }

  connect(
    target: LoopbackTarget,
    handlers: RemoteTunnelHandlers,
  ): RemoteTunnel {
    return this.connectRequest({ kind: "loopback", target }, handlers);
  }

  connectEgress(
    target: EgressTarget,
    handlers: RemoteTunnelHandlers,
  ): RemoteTunnel {
    if (
      target.host.length === 0 ||
      target.host.length > EGRESS_HOST_MAX_CHARS ||
      !Number.isInteger(target.port) ||
      target.port < 1 ||
      target.port > 65_535
    ) {
      queueMicrotask(() => {
        handlers.onFailed("refused");
      });
      return CLOSED_TUNNEL;
    }
    return this.connectRequest({ kind: "egress", target }, handlers);
  }

  private connectRequest(
    request: TunnelRequest,
    handlers: RemoteTunnelHandlers,
  ): RemoteTunnel {
    const connection: Connection = {
      request,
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
      supportFor(session, request) === "unsupported"
    ) {
      queueMicrotask(() => {
        handlers.onFailed("unsupported");
      });
    } else {
      this.connections.add(connection);
      if (isUsableFor(session, request)) this.start(connection, session);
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
   * What the computer's session says about both tunnel streams once settled:
   * `settled` after the first `openAck`; `no-session` when none could be
   * opened; `unavailable` when the session closed or `timeoutMs` passed first.
   * Opens the session if needed.
   */
  probeSupport(timeoutMs: number): Promise<ProbeSupportResult> {
    const session = this.ended ? null : this.ensureSession();
    if (session === null) return Promise.resolve({ kind: "no-session" });
    return new Promise((resolve) => {
      const stops: (() => void)[] = [];
      const finish = (answer: ProbeSupportResult): void => {
        clearTimeout(timer);
        for (const stop of stops) stop();
        resolve(answer);
      };
      const check = (): void => {
        if (session.isClosed()) {
          finish({ kind: "unavailable" });
          return;
        }
        const loopback = session.tunnelSupport();
        const egress = session.egressSupport();
        if (loopback !== "unknown" && egress !== "unknown") {
          finish({ kind: "settled", loopback, egress });
        }
      };
      const timer = setTimeout(() => {
        finish({ kind: "unavailable" });
      }, timeoutMs);
      stops.push(
        session.onSupportChange(check),
        session.onClosed(() => {
          finish({ kind: "unavailable" });
        }),
      );
      check();
    });
  }

  /**
   * The link to the computer was replaced (its directory row now names a new
   * key or relay address). Every socket of the old session is destroyed;
   * held connections stay held and open on the new session.
   */
  replaceSession(): void {
    if (this.ended) return;
    for (const connection of [...this.connections]) {
      if (connection.state.kind === "open") this.fail(connection, "reset");
    }
    this.releaseSession();
    if (this.connections.size > 0) {
      const session = this.ensureSession();
      if (session === null) this.failAll("ended");
      else {
        this.startHeld();
        this.deps.onSupportChange(supportSnapshot(session));
      }
    }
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
    if (current !== null && !current.isClosed()) return current;
    this.releaseSession();
    const session = this.deps.openSession();
    if (session === null) return null;
    this.session = session;
    const notifySupport = (): void => {
      this.startHeld();
      if (this.session === session && !session.isClosed()) {
        this.deps.onSupportChange(supportSnapshot(session));
      }
    };
    this.stopSessionListeners = [
      session.onReady(notifySupport),
      session.onSupportChange(notifySupport),
      session.onClosed((terminal) => {
        this.onSessionClosed(session, terminal);
      }),
    ];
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
    this.releaseSession();
    // The session will not come back: everything waiting on it fails now.
    this.failAll("ended");
    if (terminal) this.deps.onEndedForGood();
  }

  private hold(connection: Connection): void {
    connection.state = {
      kind: "held",
      timer: setTimeout(() => {
        if (connection.state.kind === "held") this.fail(connection, "timeout");
      }, REMOTE_CONNECT_TIMEOUT_MS),
    };
  }

  private startHeld(): void {
    const session = this.session;
    if (session === null) return;
    const held = [...this.connections].filter(
      (connection) => connection.state.kind === "held",
    );
    if (held.length === 0) return;
    for (const connection of held) {
      if (
        session.isReady() &&
        supportFor(session, connection.request) === "unsupported"
      ) {
        this.fail(connection, "unsupported");
      } else if (isUsableFor(session, connection.request)) {
        this.start(connection, session);
      }
    }
  }

  private start(connection: Connection, session: TunnelSessionPort): void {
    if (connection.state.kind === "held") clearTimeout(connection.state.timer);
    const tunnelHandlers: HostTunnelHandlers = {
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
        this.onTunnelReset(connection, reason);
      },
    };
    let tunnel: HostTunnel;
    try {
      tunnel =
        connection.request.kind === "loopback"
          ? openLoopbackSessionTunnel(
              session,
              connection.request.target,
              tunnelHandlers,
            )
          : openEgressTunnel(
              session,
              {
                host: connection.request.target.host,
                port: connection.request.target.port,
              },
              tunnelHandlers,
            );
    } catch {
      connection.state = { kind: "done" };
      this.connections.delete(connection);
      queueMicrotask(() => {
        connection.handlers.onFailed("unsupported");
      });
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
    if (code === LOOPBACK_NOT_ADMITTED_CODE) {
      // Never retried: the host is closing this session at the same moment,
      // and the owner's teardown follows.
      connection.handlers.onFailed("refused");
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

function supportSnapshot(session: TunnelSessionPort): RemoteHostSupport {
  return {
    ready: session.isReady(),
    loopback: session.tunnelSupport(),
    egress: session.egressSupport(),
  };
}

function supportFor(
  session: TunnelSessionPort,
  request: TunnelRequest,
): StreamMethodSupport {
  return request.kind === "loopback"
    ? session.tunnelSupport()
    : session.egressSupport();
}

function isUsableFor(
  session: TunnelSessionPort,
  request: TunnelRequest,
): boolean {
  return session.isReady() && supportFor(session, request) === "supported";
}
