import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  connect,
  createServer,
  isIP,
  type Server,
  type Socket,
} from "node:net";
import { log } from "../../app/logger";
import {
  classifyAuthority,
  isMacLocalAddress,
  type RemoteEgressMode,
} from "./remote-destination";
import type {
  RemoteTunnel,
  RemoteTunnelFailure,
  RemoteTunnelHandlers,
  RemoteTunnelTarget,
} from "./remote-host-link";

const MAX_HEAD_BYTES = 64 * 1024;
/** A connection must have sent its whole request head by then. */
const HEAD_DEADLINE_MS = 15_000;
/** How long a refused connection may linger after its answer was written. */
const REFUSAL_LINGER_MS = 5_000;
/**
 * How long a direct dial may take before it gives way to the destination's
 * next resolved address. The last address has no such bound: it is dialled
 * the way a single address always was.
 */
export const DIRECT_DIAL_ATTEMPT_MS = 3_000;
/** RFC 9110 section 9.1: a method is a case-sensitive token. */
const REQUEST_LINE = /^([!#$%&'*+\-.^_`|~0-9A-Za-z]+) (\S+) (HTTP\/1\.[01])$/;
const CONNECT_ESTABLISHED = "HTTP/1.1 200 Connection Established\r\n\r\n";
const HOP_BY_HOP_HEADERS: ReadonlySet<string> = new Set([
  "proxy-authorization",
  "proxy-connection",
  "connection",
  "keep-alive",
]);

/**
 * The credential main minted for one partition in this app run. It
 * authenticates the partition, not a tab: Chromium caches one proxy
 * credential per partition and sends it on every connection of every tab and
 * worker in it.
 */
export interface ProxyCredential {
  readonly user: string;
  readonly secret: string;
}

export function mintProxyCredential(): ProxyCredential {
  return {
    user: randomBytes(16).toString("hex"),
    secret: randomBytes(32).toString("base64url"),
  };
}

export interface ResolvedAddress {
  readonly address: string;
  readonly family: number;
}

export interface RemoteProxyListenerDeps {
  /** The partition this listener serves; log lines name it and nothing else. */
  readonly partition: string;
  readonly mode: RemoteEgressMode;
  /** The partition's current credential, `null` once it has been invalidated. */
  readonly credential: () => ProxyCredential | null;
  /**
   * One connection through the home computer: to its loopback, or, in
   * `via-home` mode, to a site it opens.
   */
  readonly connectHome: (
    target: RemoteTunnelTarget,
    handlers: RemoteTunnelHandlers,
  ) => RemoteTunnel;
  /** Resolves a name for a destination dialled from the Mac (`direct` only). */
  readonly lookup: (host: string) => Promise<readonly ResolvedAddress[]>;
}

/**
 * One remote partition's proxy: a listener on `127.0.0.1`, on its own random
 * port, owned by main. The partition's proxy configuration names this port and
 * no other, so a connection belongs to the partition whose listener accepted
 * it, whatever tab or worker made it.
 *
 * It accepts `CONNECT` and absolute-form requests, and admits only a
 * connection that carries this partition's credential: anything else gets 407
 * and nothing upstream. The credential stays although the port already names
 * the partition, because any other local process can reach a `127.0.0.1`
 * port.
 *
 * Loopback goes to the home computer; see {@link classifyAuthority} for what
 * that covers and what is refused. Every other destination is dialled from
 * the Mac in `direct` mode and by the home in `via-home` mode. Nothing listens
 * on another interface, and no service port of the home is forwarded onto the
 * Mac.
 */
export class RemoteProxyListener {
  private readonly server: Server;
  private readonly sockets = new Set<Socket>();
  private readonly realm = `traycer-${randomBytes(8).toString("hex")}`;
  private boundPort: number | null = null;

  constructor(private readonly deps: RemoteProxyListenerDeps) {
    this.server = createServer({ allowHalfOpen: true }, (socket) => {
      this.onConnection(socket);
    });
  }

  /** Binds `127.0.0.1` on a port the OS picks; answers that port. */
  listen(): Promise<number> {
    return new Promise((resolve, reject) => {
      const onError = (error: Error): void => {
        reject(error);
      };
      this.server.once("error", onError);
      this.server.listen({ host: "127.0.0.1", port: 0 }, () => {
        this.server.off("error", onError);
        const address = this.server.address();
        if (address === null || typeof address === "string") {
          reject(new Error("the proxy listener has no port"));
          return;
        }
        this.boundPort = address.port;
        resolve(address.port);
      });
    });
  }

  get port(): number | null {
    return this.boundPort;
  }

  /** Destroys every connection, admitted or not; the listener keeps accepting. */
  destroySockets(): void {
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
  }

  /** Stops accepting and destroys every connection. Final. */
  close(): void {
    this.server.close();
    this.destroySockets();
  }

  private track(socket: Socket): void {
    this.sockets.add(socket);
    socket.once("close", () => {
      this.sockets.delete(socket);
    });
    socket.on("error", () => {
      socket.destroy();
    });
  }

  private onConnection(socket: Socket): void {
    this.track(socket);
    socket.setNoDelay(true);
    let buffered = Buffer.alloc(0);
    const deadline = setTimeout(() => {
      socket.destroy();
    }, HEAD_DEADLINE_MS);
    socket.once("close", () => {
      clearTimeout(deadline);
    });
    const onData = (chunk: Buffer): void => {
      buffered = Buffer.concat([buffered, chunk]);
      const end = buffered.indexOf("\r\n\r\n");
      if (end === -1 && buffered.length <= MAX_HEAD_BYTES) return;
      socket.off("data", onData);
      socket.pause();
      clearTimeout(deadline);
      if (end === -1 || end > MAX_HEAD_BYTES) {
        this.refuse(socket, 431);
        return;
      }
      this.admit(
        socket,
        buffered.subarray(0, end).toString("latin1"),
        buffered.subarray(end + 4),
      );
    };
    socket.on("data", onData);
  }

  private admit(socket: Socket, head: string, rest: Buffer): void {
    const lines = head.split("\r\n");
    const requestLine = REQUEST_LINE.exec(lines[0] ?? "");
    if (requestLine === null) {
      this.refuse(socket, 400);
      return;
    }
    const [, method, target, version] = requestLine;
    const headers: { readonly name: string; readonly line: string }[] = [];
    for (const line of lines.slice(1)) {
      const colon = line.indexOf(":");
      if (colon <= 0) {
        this.refuse(socket, 400);
        return;
      }
      headers.push({ name: line.slice(0, colon).trim().toLowerCase(), line });
    }
    if (!this.isAuthorized(headers)) {
      this.refuse(socket, 407);
      return;
    }
    const isConnect = method === "CONNECT";
    let authority: string;
    let defaultPort: number | null;
    let firstBytes: Buffer;
    if (isConnect) {
      authority = target;
      defaultPort = null;
      firstBytes = rest;
    } else {
      const absolute = parseAbsoluteTarget(target);
      if (absolute === null) {
        this.refuse(socket, 400);
        return;
      }
      authority = absolute.authority;
      defaultPort = 80;
      // One request per connection: the next request on a reused proxy
      // connection may name another destination, so the origin is told to
      // close after its answer and the browser opens a new connection.
      const forwarded = [
        `${method} ${absolute.path} ${version}`,
        ...headers
          .filter((header) => !HOP_BY_HOP_HEADERS.has(header.name))
          .map((header) => header.line),
        "Connection: close",
        "",
        "",
      ].join("\r\n");
      firstBytes = Buffer.concat([Buffer.from(forwarded, "latin1"), rest]);
    }
    const destination = classifyAuthority(authority, defaultPort);
    if (destination === null) {
      this.refuse(socket, 400);
      return;
    }
    if (destination.kind === "loopback-literal") {
      this.refusePolicy(socket, "loopback-literal");
      return;
    }
    if (destination.kind === "loopback") {
      this.toHome(
        socket,
        isConnect,
        {
          kind: "loopback",
          port: destination.port,
          address: destination.address,
        },
        firstBytes,
      );
      return;
    }
    if (this.deps.mode === "via-home") {
      this.toHome(
        socket,
        isConnect,
        { kind: "egress", host: destination.host, port: destination.port },
        firstBytes,
      );
      return;
    }
    void this.direct(
      socket,
      isConnect,
      destination.host,
      destination.port,
      firstBytes,
    );
  }

  private isAuthorized(
    headers: readonly { readonly name: string; readonly line: string }[],
  ): boolean {
    const credential = this.deps.credential();
    if (credential === null) return false;
    const presented = headers.filter(
      (header) => header.name === "proxy-authorization",
    );
    if (presented.length !== 1) return false;
    const value = presented[0].line
      .slice(presented[0].line.indexOf(":") + 1)
      .trim();
    const expected = Buffer.from(
      `Basic ${Buffer.from(`${credential.user}:${credential.secret}`, "utf8").toString("base64")}`,
      "latin1",
    );
    const actual = Buffer.from(value, "latin1");
    return (
      actual.length === expected.length && timingSafeEqual(actual, expected)
    );
  }

  private toHome(
    socket: Socket,
    isConnect: boolean,
    target: RemoteTunnelTarget,
    firstBytes: Buffer,
  ): void {
    let opened = false;
    const tunnel = this.deps.connectHome(target, {
      onOpen: () => {
        opened = true;
        if (isConnect) socket.write(CONNECT_ESTABLISHED);
        const backpressured =
          firstBytes.length > 0 && !tunnel.write(firstBytes);
        socket.on("data", (chunk: Buffer) => {
          if (!tunnel.write(chunk)) socket.pause();
        });
        socket.once("end", () => {
          tunnel.end();
        });
        if (!backpressured) socket.resume();
      },
      onData: (bytes) => {
        socket.write(bytes, () => {
          tunnel.ackConsumed(1);
        });
      },
      onEnd: () => {
        socket.end();
      },
      onDrain: () => {
        socket.resume();
      },
      onFinished: () => {
        socket.end();
      },
      onFailed: (failure) => {
        if (opened) socket.destroy();
        else this.refuse(socket, statusForFailure(failure));
      },
    });
    socket.once("close", () => {
      tunnel.close();
    });
  }

  private async direct(
    socket: Socket,
    isConnect: boolean,
    host: string,
    port: number,
    firstBytes: Buffer,
  ): Promise<void> {
    let addresses: readonly ResolvedAddress[];
    if (isIP(host) !== 0) {
      addresses = [{ address: host, family: isIP(host) }];
    } else {
      try {
        addresses = await this.deps.lookup(host);
      } catch {
        this.refuse(socket, 502);
        return;
      }
    }
    // A name that resolves to the Mac itself would reach the Mac's own
    // loopback: refused, whichever of its addresses that is.
    if (addresses.some((resolved) => isMacLocalAddress(resolved.address))) {
      this.refusePolicy(socket, "loopback-literal");
      return;
    }
    this.dialDirect(socket, isConnect, addresses, port, firstBytes);
  }

  /**
   * Dials the destination's resolved addresses in order until one connects:
   * a name commonly resolves to an address this network cannot reach (an
   * IPv6 one on an IPv4-only network) ahead of one it can. Every address was
   * checked above, so none of them is the Mac's own.
   */
  private dialDirect(
    socket: Socket,
    isConnect: boolean,
    addresses: readonly ResolvedAddress[],
    port: number,
    firstBytes: Buffer,
  ): void {
    const [next, ...rest] = addresses;
    if (next === undefined || socket.destroyed) {
      this.refuse(socket, 502);
      return;
    }
    const upstream = connect({ host: next.address, port });
    this.track(upstream);
    let connected = false;
    const giveWay =
      rest.length === 0
        ? null
        : setTimeout(() => {
            upstream.destroy();
          }, DIRECT_DIAL_ATTEMPT_MS);
    const onClientClose = (): void => {
      upstream.destroy();
    };
    socket.once("close", onClientClose);
    upstream.once("connect", () => {
      connected = true;
      if (giveWay !== null) clearTimeout(giveWay);
      if (isConnect) socket.write(CONNECT_ESTABLISHED);
      if (firstBytes.length > 0) upstream.write(firstBytes);
      socket.pipe(upstream);
      upstream.pipe(socket);
      socket.resume();
    });
    upstream.once("close", (hadError) => {
      if (giveWay !== null) clearTimeout(giveWay);
      if (connected) {
        if (hadError) socket.destroy();
        else socket.end();
        return;
      }
      socket.off("close", onClientClose);
      if (rest.length > 0 && !socket.destroyed) {
        this.dialDirect(socket, isConnect, rest, port, firstBytes);
        return;
      }
      this.refuse(socket, 502);
    });
  }

  private refusePolicy(socket: Socket, reason: string): void {
    log.debug("[remote-network] proxy refused a destination", {
      partition: this.deps.partition,
      reason,
    });
    this.refuse(socket, 403);
  }

  private refuse(socket: Socket, status: number): void {
    if (socket.destroyed) return;
    const lines = [
      `HTTP/1.1 ${status} ${STATUS_TEXT[status] ?? "Error"}`,
      "Content-Length: 0",
      "Connection: close",
      "Proxy-Connection: close",
    ];
    if (status === 407) {
      lines.push(`Proxy-Authenticate: Basic realm="${this.realm}"`);
    }
    // Whatever the client still sends is read and dropped, so closing does
    // not reset the connection under the answer.
    socket.removeAllListeners("data");
    socket.on("data", () => undefined);
    socket.resume();
    socket.end(`${lines.join("\r\n")}\r\n\r\n`);
    const linger = setTimeout(() => {
      socket.destroy();
    }, REFUSAL_LINGER_MS);
    socket.once("close", () => {
      clearTimeout(linger);
    });
  }
}

const STATUS_TEXT: Readonly<Record<number, string>> = {
  400: "Bad Request",
  403: "Forbidden",
  407: "Proxy Authentication Required",
  431: "Request Header Fields Too Large",
  502: "Bad Gateway",
  504: "Gateway Timeout",
};

function statusForFailure(failure: RemoteTunnelFailure): number {
  return failure === "timeout" ? 504 : 502;
}

function parseAbsoluteTarget(
  target: string,
): { readonly authority: string; readonly path: string } | null {
  if (!target.toLowerCase().startsWith("http://")) return null;
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return null;
  }
  if (url.username !== "" || url.password !== "") return null;
  return { authority: url.host, path: `${url.pathname}${url.search}` };
}
