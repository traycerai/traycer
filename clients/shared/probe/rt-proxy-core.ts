/**
 * probe/rt-p1 and probe/rt-p2 only (never merged). The app-local proxy the
 * probes put in front of one Electron partition, in the posture of the
 * phone's `HostPageProxy.swift`:
 *
 * - listens on 127.0.0.1, a random port;
 * - every request head must carry a `Proxy-Authorization: Basic` credential
 *   the harness minted; otherwise 407 with a `Basic` challenge and the
 *   connection closes, and nothing upstream is opened;
 * - one connection carries one target; a CONNECT (or an upgrade) turns the
 *   rest of the connection into a raw pipe; absolute-form heads are rewritten
 *   to origin-form with the proxy headers removed;
 * - a CONNECT is answered only once the upstream is open.
 *
 * Destinations: a loopback name (`localhost`, `*.localhost`, `127.0.0.1`,
 * `[::1]`) goes to `openLoopback` (the VM, through the grant and tunnel);
 * any other loopback-looking literal is refused in both modes; everything
 * else is dialled from this Mac in mode A and refused in mode B, where
 * nothing is resolved or dialled.
 *
 * Every accepted connection and every head is logged by the caller's `log`.
 * A credential is logged by its label only, never by value.
 */
import net from "node:net";
import { promises as dns } from "node:dns";
import type { Duplex } from "node:stream";

export type ProbeDestinationMode = "A" | "B";
export type ProbeLoopbackAddress = "localhost" | "127.0.0.1" | "::1";

export interface ProbeCredential {
  /** Logged; never the secret. */
  readonly label: string;
  /** Which grant's task the connection belongs to (P2). */
  readonly taskKey: string;
}

export interface ProbeLoopbackRequest {
  readonly connId: number;
  readonly host: string;
  readonly port: number;
  readonly address: ProbeLoopbackAddress;
  readonly credential: ProbeCredential;
}

export type ProbeLogEvent = Record<string, unknown>;

export interface ProbeProxyDeps {
  /** The realm of the next challenge (P2 row 7 varies it per challenge). */
  readonly realm: () => string;
  readonly lookupCredential: (
    proxyAuthorization: string | null,
  ) => ProbeCredential | null;
  readonly mode: () => ProbeDestinationMode;
  /** Resolves once the upstream accepted the connection; rejects if it never does. */
  readonly openLoopback: (request: ProbeLoopbackRequest) => Promise<Duplex>;
  readonly log: (event: ProbeLogEvent) => void;
}

export interface ProbeProxyStats {
  readonly accepted: number;
  readonly challenged: number;
  readonly upstreamsOpen: number;
  readonly upstreamsPeak: number;
  readonly upstreamsOpened: number;
  readonly loopbackOpened: number;
  readonly directOpened: number;
  readonly refused: number;
  readonly bytesToUpstream: number;
  readonly bytesFromUpstream: number;
  /** Open time (ms since epoch) of every upstream, for per-minute counts. */
  readonly upstreamOpenTimes: readonly number[];
}

export interface ProbeProxy {
  readonly port: number;
  stats(): ProbeProxyStats;
  resetStats(): void;
  /** Destroys every live client connection (and with it its upstream). */
  dropAll(): number;
  close(): Promise<void>;
}

const MAX_HEAD_BYTES = 64 * 1024;
const HEAD_DEADLINE_MS = 15_000;

interface ParsedHead {
  readonly method: string;
  readonly target: string;
  readonly version: string;
  /** Raw header lines, in order. */
  readonly headers: readonly string[];
}

interface Target {
  readonly host: string;
  readonly port: number;
}

type Classified =
  | { readonly kind: "loopback"; readonly address: ProbeLoopbackAddress }
  | { readonly kind: "loopback-literal" }
  | { readonly kind: "remote" };

export function normaliseHost(host: string): string {
  let name = host.toLowerCase();
  if (name.startsWith("[") && name.endsWith("]")) name = name.slice(1, -1);
  if (name.endsWith(".")) name = name.slice(0, -1);
  return name;
}

/** Exported for the probe's own unit check. */
export function classifyHost(rawHost: string): Classified {
  const host = normaliseHost(rawHost);
  if (host === "localhost" || host.endsWith(".localhost")) {
    return { kind: "loopback", address: "localhost" };
  }
  if (host === "127.0.0.1") return { kind: "loopback", address: "127.0.0.1" };
  if (host === "::1") return { kind: "loopback", address: "::1" };
  if (isLoopbackOrUnspecifiedIp(host)) return { kind: "loopback-literal" };
  return { kind: "remote" };
}

export function isLoopbackOrUnspecifiedIp(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return address.startsWith("127.") || address === "0.0.0.0";
  if (family === 6) {
    const lower = address.toLowerCase();
    if (lower === "::" || lower === "::1") return true;
    const mapped = /^::ffff:(.*)$/.exec(lower);
    if (mapped === null) return false;
    const tail = mapped[1] ?? "";
    if (net.isIP(tail) === 4) return isLoopbackOrUnspecifiedIp(tail);
    // ::ffff:7f00:1 style
    return tail.startsWith("7f") || tail === "0:0";
  }
  return false;
}

function parseHead(bytes: Buffer): ParsedHead | null {
  const text = bytes.toString("latin1");
  const lines = text.split("\r\n");
  const requestLine = lines[0] ?? "";
  const parts = requestLine.split(" ");
  if (parts.length !== 3) return null;
  const [method, target, version] = parts as [string, string, string];
  if (!version.startsWith("HTTP/")) return null;
  return {
    method,
    target,
    version,
    headers: lines.slice(1).filter((line) => line.length > 0),
  };
}

function headerValue(head: ParsedHead, name: string): string | null {
  const wanted = name.toLowerCase();
  for (const line of head.headers) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    if (line.slice(0, colon).trim().toLowerCase() === wanted) {
      return line.slice(colon + 1).trim();
    }
  }
  return null;
}

function parseAuthority(authority: string): Target | null {
  // host:port, [v6]:port
  const match = /^(\[[^\]]+\]|[^:]+):(\d{1,5})$/.exec(authority);
  if (match === null) return null;
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
  return { host: match[1] ?? "", port };
}

function absoluteTarget(
  head: ParsedHead,
): { readonly target: Target; readonly path: string } | null {
  let url: URL;
  try {
    url = new URL(head.target);
  } catch {
    return null;
  }
  if (url.protocol !== "http:") return null;
  const port = url.port === "" ? 80 : Number(url.port);
  return {
    target: { host: url.hostname, port },
    path: `${url.pathname}${url.search}`,
  };
}

function sameTarget(a: Target, b: Target): boolean {
  return normaliseHost(a.host) === normaliseHost(b.host) && a.port === b.port;
}

function originFormHead(head: ParsedHead, path: string): Buffer {
  const kept = head.headers.filter((line) => {
    const name = line.slice(0, line.indexOf(":")).trim().toLowerCase();
    return name !== "proxy-authorization" && name !== "proxy-connection";
  });
  return Buffer.from(
    `${head.method} ${path} ${head.version}\r\n${kept.join("\r\n")}\r\n\r\n`,
    "latin1",
  );
}

function isUpgrade(head: ParsedHead): boolean {
  const connection = headerValue(head, "connection");
  return (
    connection !== null &&
    connection.toLowerCase().split(",").some((token) => token.trim() === "upgrade") &&
    headerValue(head, "upgrade") !== null
  );
}

/**
 * Re-writes what the page sends on one absolute-form connection: each head to
 * origin-form, bodies through as they are. A head for another target, or
 * without a known credential, fails the connection.
 */
class RequestRewriter {
  private phase:
    | { readonly kind: "head" }
    | { readonly kind: "body"; remaining: number }
    | { readonly kind: "chunk-size" }
    | { readonly kind: "chunk-data"; remaining: number }
    | { readonly kind: "trailer" }
    | { readonly kind: "raw" } = { kind: "head" };
  private pending: Buffer = Buffer.alloc(0);
  heads = 0;

  constructor(
    private readonly target: Target,
    private readonly onHead: (head: ParsedHead, index: number) => boolean,
  ) {}

  /** Bytes for the upstream, or null when the connection must fail. */
  feed(input: Buffer): Buffer | null {
    this.pending = this.pending.length === 0 ? input : Buffer.concat([this.pending, input]);
    const out: Buffer[] = [];
    for (;;) {
      const phase = this.phase;
      if (phase.kind === "raw") {
        out.push(this.pending);
        this.pending = Buffer.alloc(0);
        break;
      }
      if (phase.kind === "head") {
        const end = this.pending.indexOf("\r\n\r\n");
        if (end < 0) {
          if (this.pending.length > MAX_HEAD_BYTES) return null;
          break;
        }
        const head = parseHead(this.pending.subarray(0, end));
        this.pending = this.pending.subarray(end + 4);
        if (head === null) return null;
        const parsed = absoluteTarget(head);
        if (parsed === null || !sameTarget(parsed.target, this.target)) return null;
        if (!this.onHead(head, this.heads)) return null;
        this.heads += 1;
        out.push(originFormHead(head, parsed.path));
        if (isUpgrade(head)) {
          this.phase = { kind: "raw" };
          continue;
        }
        const transferEncoding = headerValue(head, "transfer-encoding");
        if (transferEncoding !== null && transferEncoding.toLowerCase().includes("chunked")) {
          this.phase = { kind: "chunk-size" };
          continue;
        }
        const length = Number(headerValue(head, "content-length") ?? "0");
        if (!Number.isFinite(length) || length < 0) return null;
        this.phase = length > 0 ? { kind: "body", remaining: length } : { kind: "head" };
        continue;
      }
      if (phase.kind === "body" || phase.kind === "chunk-data") {
        if (this.pending.length === 0) break;
        const take = Math.min(phase.remaining, this.pending.length);
        out.push(this.pending.subarray(0, take));
        this.pending = this.pending.subarray(take);
        phase.remaining -= take;
        if (phase.remaining === 0) {
          this.phase = phase.kind === "body" ? { kind: "head" } : { kind: "chunk-size" };
        }
        continue;
      }
      // chunk-size or trailer: one CRLF-terminated line at a time.
      const lineEnd = this.pending.indexOf("\r\n");
      if (lineEnd < 0) {
        if (this.pending.length > 8192) return null;
        break;
      }
      const line = this.pending.subarray(0, lineEnd).toString("latin1");
      out.push(this.pending.subarray(0, lineEnd + 2));
      this.pending = this.pending.subarray(lineEnd + 2);
      if (phase.kind === "trailer") {
        if (line.length === 0) this.phase = { kind: "head" };
        continue;
      }
      const size = Number.parseInt(line.split(";")[0] ?? "", 16);
      if (!Number.isFinite(size) || size < 0) return null;
      // Data plus its trailing CRLF; a zero chunk is followed by the trailer.
      this.phase = size === 0 ? { kind: "trailer" } : { kind: "chunk-data", remaining: size + 2 };
    }
    return Buffer.concat(out);
  }
}

async function dialDirect(target: Target): Promise<net.Socket> {
  const host = normaliseHost(target.host);
  const addresses =
    net.isIP(host) !== 0
      ? [{ address: host, family: net.isIP(host) }]
      : await dns.lookup(host, { all: true, verbatim: true });
  const first = addresses[0];
  if (first === undefined) throw new Error("no address");
  // A name that resolves to this Mac's loopback is the falsifier itself:
  // never dial it, in either mode.
  if (addresses.some((entry) => isLoopbackOrUnspecifiedIp(entry.address))) {
    throw Object.assign(new Error("resolves to loopback"), { code: "PROBE_LOOPBACK_NAME" });
  }
  return await new Promise<net.Socket>((resolve, reject) => {
    const socket = net.connect({ host: first.address, port: target.port, family: first.family });
    socket.once("connect", () => {
      socket.removeListener("error", reject);
      resolve(socket);
    });
    socket.once("error", reject);
  });
}

export async function startProbeProxy(deps: ProbeProxyDeps): Promise<ProbeProxy> {
  let nextConnId = 1;
  const live = new Set<net.Socket>();
  let stats = emptyStats();

  function emptyStats(): {
    accepted: number;
    challenged: number;
    upstreamsOpen: number;
    upstreamsPeak: number;
    upstreamsOpened: number;
    loopbackOpened: number;
    directOpened: number;
    refused: number;
    bytesToUpstream: number;
    bytesFromUpstream: number;
    upstreamOpenTimes: number[];
  } {
    return {
      accepted: 0,
      challenged: 0,
      upstreamsOpen: 0,
      upstreamsPeak: 0,
      upstreamsOpened: 0,
      loopbackOpened: 0,
      directOpened: 0,
      refused: 0,
      bytesToUpstream: 0,
      bytesFromUpstream: 0,
      upstreamOpenTimes: [],
    };
  }

  const server = net.createServer({ allowHalfOpen: true, noDelay: true }, (client) => {
    const connId = nextConnId++;
    const acceptedAt = Date.now();
    stats.accepted += 1;
    live.add(client);
    deps.log({ ev: "accept", conn: connId, from: client.remotePort });
    let head = Buffer.alloc(0);
    let settled = false;
    let upstream: Duplex | null = null;
    let upstreamCounted = false;
    let sentUp = 0;
    let sentDown = 0;
    const deadline = setTimeout(() => {
      if (!settled) finish("head-deadline");
    }, HEAD_DEADLINE_MS);

    const finish = (reason: string): void => {
      clearTimeout(deadline);
      if (!client.destroyed) client.destroy();
      if (upstream !== null && !upstream.destroyed) upstream.destroy();
      if (upstreamCounted) {
        upstreamCounted = false;
        stats.upstreamsOpen -= 1;
      }
      if (!live.delete(client)) return;
      deps.log({
        ev: "close",
        conn: connId,
        reason,
        up: sentUp,
        down: sentDown,
        ms: Date.now() - acceptedAt,
      });
    };

    const respond = (status: string, extra: readonly string[]): void => {
      client.end(
        `HTTP/1.1 ${status}\r\n${extra.map((line) => `${line}\r\n`).join("")}Content-Length: 0\r\nConnection: close\r\n\r\n`,
      );
    };

    client.on("error", () => finish("client-error"));
    client.on("close", () => finish("client-closed"));

    const onFirstData = (chunk: Buffer): void => {
      head = head.length === 0 ? chunk : Buffer.concat([head, chunk]);
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) {
        if (head.length > MAX_HEAD_BYTES) {
          client.removeListener("data", onFirstData);
          respond("431 Request Header Fields Too Large", []);
        }
        return;
      }
      client.removeListener("data", onFirstData);
      client.pause();
      settled = true;
      clearTimeout(deadline);
      const parsed = parseHead(head.subarray(0, end));
      const rest = head.subarray(end + 4);
      if (parsed === null) {
        deps.log({ ev: "bad-head", conn: connId });
        respond("400 Bad Request", []);
        return;
      }
      void admit(parsed, rest);
    };

    const admit = async (parsed: ParsedHead, rest: Buffer): Promise<void> => {
      const isConnect = parsed.method.toUpperCase() === "CONNECT";
      const absolute = isConnect ? null : absoluteTarget(parsed);
      const target = isConnect ? parseAuthority(parsed.target) : (absolute?.target ?? null);
      const presented = headerValue(parsed, "proxy-authorization");
      const credential = deps.lookupCredential(presented);
      const classified = target === null ? null : classifyHost(target.host);
      const targetLabel =
        target === null
          ? null
          : classified?.kind === "loopback" && absolute !== null
            ? `${normaliseHost(target.host)}:${target.port}${absolute.path}`
            : `${normaliseHost(target.host)}:${target.port}`;
      const headLog = {
        conn: connId,
        head: 0,
        kind: isConnect ? "CONNECT" : "absolute",
        target: targetLabel,
        cred: credential?.label ?? (presented === null ? "none" : "wrong"),
        reused: false,
        // P2's header variant: the tab main named in webRequest, if any.
        tab: headerValue(parsed, "x-rt-probe-tab"),
      };
      if (credential === null) {
        stats.challenged += 1;
        deps.log({ ev: "407", ...headLog, upstream: "none" });
        respond("407 Proxy Authentication Required", [
          `Proxy-Authenticate: Basic realm="${deps.realm()}"`,
        ]);
        return;
      }
      if (target === null || classified === null) {
        deps.log({ ev: "refused", ...headLog, why: "unparsable-target" });
        stats.refused += 1;
        respond("400 Bad Request", []);
        return;
      }
      const mode = deps.mode();
      if (classified.kind === "loopback-literal") {
        stats.refused += 1;
        deps.log({ ev: "refused", ...headLog, why: "loopback-literal", mode });
        respond("403 Forbidden", ["X-Probe-Refusal: loopback-literal"]);
        return;
      }
      if (classified.kind === "remote" && mode === "B") {
        stats.refused += 1;
        deps.log({ ev: "refused", ...headLog, why: "mode-b-remote", mode });
        respond("403 Forbidden", ["X-Probe-Refusal: mode-b"]);
        return;
      }
      const via = classified.kind === "loopback" ? "tunnel" : "direct";
      deps.log({ ev: "head", ...headLog, via, mode });
      try {
        upstream =
          classified.kind === "loopback"
            ? await deps.openLoopback({
                connId,
                host: normaliseHost(target.host),
                port: target.port,
                address: classified.address,
                credential,
              })
            : await dialDirect(target);
      } catch (error) {
        const code =
          error instanceof Error
            ? ((error as Error & { code?: string }).code ?? error.message)
            : String(error);
        stats.refused += 1;
        deps.log({ ev: "upstream-failed", conn: connId, via, code });
        if (!client.destroyed) respond("502 Bad Gateway", [`X-Probe-Upstream: ${code}`]);
        return;
      }
      if (client.destroyed) {
        upstream.destroy();
        return;
      }
      upstreamCounted = true;
      stats.upstreamsOpen += 1;
      stats.upstreamsOpened += 1;
      stats.upstreamOpenTimes.push(Date.now());
      if (via === "tunnel") stats.loopbackOpened += 1;
      else stats.directOpened += 1;
      stats.upstreamsPeak = Math.max(stats.upstreamsPeak, stats.upstreamsOpen);
      deps.log({ ev: "upstream-open", conn: connId, via, open: stats.upstreamsOpen });
      const up = upstream;
      up.on("error", () => finish("upstream-error"));
      up.on("close", () => finish("upstream-closed"));
      up.on("data", (data: Buffer) => {
        sentDown += data.length;
        stats.bytesFromUpstream += data.length;
        if (!client.write(data)) {
          up.pause();
          client.once("drain", () => up.resume());
        }
      });
      up.on("end", () => client.end());
      const sendUp = (bytes: Buffer): void => {
        if (bytes.length === 0) return;
        sentUp += bytes.length;
        stats.bytesToUpstream += bytes.length;
        if (!up.write(bytes)) {
          client.pause();
          up.once("drain", () => client.resume());
        }
      };
      let rewriter: RequestRewriter | null = null;
      // P2: read the first request inside a CONNECT tunnel once, when it is
      // plaintext HTTP (a ws:// upgrade), for the tab header main added.
      let innerSeen = Buffer.alloc(0);
      let innerDone = !isConnect;
      const peekInner = (bytes: Buffer): void => {
        if (innerDone) return;
        innerSeen = Buffer.concat([innerSeen, bytes]);
        const end = innerSeen.indexOf("\r\n\r\n");
        if (end === -1 && innerSeen.length < 16_384) return;
        innerDone = true;
        const text = end === -1 ? "" : innerSeen.subarray(0, end).toString("latin1");
        const plaintext = /^[A-Z]+ \S+ HTTP\/1\.[01]\r\n/.test(text);
        const match = /\r\nx-rt-probe-tab:\s*([^\r\n]*)/i.exec(text);
        deps.log({ ev: "inner-head", conn: connId, plaintext, tab: match?.[1]?.trim() ?? null });
        innerSeen = Buffer.alloc(0);
      };
      if (isConnect) {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        peekInner(rest);
        sendUp(rest);
      } else {
        rewriter = new RequestRewriter(target, (next, index) => {
          if (index === 0) return true;
          const nextPresented = headerValue(next, "proxy-authorization");
          const nextCredential = deps.lookupCredential(nextPresented);
          const nextAbsolute = absoluteTarget(next);
          deps.log({
            ev: "head",
            conn: connId,
            head: index,
            kind: "absolute",
            target:
              nextAbsolute === null
                ? null
                : via === "tunnel"
                  ? `${normaliseHost(target.host)}:${target.port}${nextAbsolute.path}`
                  : `${normaliseHost(target.host)}:${target.port}`,
            cred: nextCredential?.label ?? (nextPresented === null ? "none" : "wrong"),
            reused: true,
            tab: headerValue(next, "x-rt-probe-tab"),
            via,
          });
          return nextCredential !== null && nextCredential.taskKey === credential.taskKey;
        });
        const first = rewriter.feed(Buffer.concat([head.subarray(0, head.indexOf("\r\n\r\n") + 4), rest]));
        if (first === null) {
          finish("rewrite-refused");
          return;
        }
        sendUp(first);
      }
      client.on("data", (data: Buffer) => {
        if (rewriter === null) {
          peekInner(data);
          sendUp(data);
          return;
        }
        const out = rewriter.feed(data);
        if (out === null) {
          deps.log({ ev: "rewrite-refused", conn: connId });
          finish("rewrite-refused");
          return;
        }
        sendUp(out);
      });
      client.on("end", () => up.end());
      client.resume();
    };

    client.on("data", onFirstData);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port: 0 }, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  deps.log({ ev: "listening", port: address.port });
  return {
    port: address.port,
    stats: () => ({ ...stats, upstreamOpenTimes: [...stats.upstreamOpenTimes] }),
    resetStats: () => {
      const open = stats.upstreamsOpen;
      stats = emptyStats();
      stats.upstreamsOpen = open;
      stats.upstreamsPeak = open;
    },
    dropAll: () => {
      const count = live.size;
      for (const socket of [...live]) socket.destroy();
      return count;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of [...live]) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
