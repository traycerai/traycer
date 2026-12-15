import { createConnection, type Socket } from "node:net";
import { connect as createTlsConnection } from "node:tls";

/**
 * Whether a URL's hostname is a literal address on this computer's loopback
 * interface: any IPv4 address in 127.0.0.0/8, or `[::1]` (as `URL.hostname`
 * gives it). A name such as `localhost` is refused: a resolver decides where a
 * name goes, and the guard must not depend on one.
 */
function isLoopbackHostname(hostname: string): boolean {
  if (hostname === "[::1]") return true;
  const octets = hostname.split(".");
  return (
    octets.length === 4 &&
    octets[0] === "127" &&
    octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255)
  );
}

/**
 * The one question {@link probeLocalHostEndpoint} asks.
 * - `upgrade`: does the endpoint complete the WebSocket upgrade the RPC client
 *   makes (a 101 with the upgrade, connection and accept headers)?
 * - `answer`: does its HTTP server answer a `HEAD` of `path` at all? Any
 *   status line is an answer.
 */
export type LocalHostEndpointQuestion =
  | { readonly kind: "upgrade" }
  | { readonly kind: "answer"; readonly path: string };

const UPGRADE_KEY = "dGhlIHNhbXBsZSBub25jZQ==";

/**
 * Asks the local host's published endpoint one question over one connection,
 * and only on this computer's own address: a URL that is not `ws:`/`wss:` on a
 * literal loopback address answers `false` before any connection is made.
 *
 * The endpoint is the one the pid record names, and that record is what
 * authenticates it; it is not certified by a public CA. A `wss` endpoint is
 * therefore reached over TLS without verifying its certificate, and the
 * loopback guard above is what keeps that from ever reaching another machine.
 * TLS is still required there: writing a request before the handshake
 * completes would make a `wss` host look unreachable. The local host today
 * publishes `ws://127.0.0.1:<port>` only (`traycer-host`'s RPC server serves
 * no TLS).
 */
export function probeLocalHostEndpoint(
  url: string,
  question: LocalHostEndpointQuestion,
  timeoutMs: number,
): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return Promise.resolve(false);
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    return Promise.resolve(false);
  }
  if (!isLoopbackHostname(parsed.hostname)) {
    return Promise.resolve(false);
  }
  const secure = parsed.protocol === "wss:";
  const port = parsed.port === "" ? (secure ? 443 : 80) : Number(parsed.port);
  if (!Number.isInteger(port) || port <= 0) {
    return Promise.resolve(false);
  }
  const host = parsed.hostname.replace(/^\[(.*)\]$/, "$1");
  const request =
    question.kind === "upgrade"
      ? [
          `GET ${parsed.pathname} HTTP/1.1`,
          `Host: ${parsed.host}`,
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Key: ${UPGRADE_KEY}`,
          "Sec-WebSocket-Version: 13",
          "",
          "",
        ]
      : [
          `HEAD ${question.path} HTTP/1.1`,
          `Host: ${parsed.host}`,
          "Connection: close",
          "",
          "",
        ];

  return new Promise((resolve) => {
    const socket: Socket = secure
      ? createTlsConnection({ host, port, rejectUnauthorized: false })
      : createConnection({ host, port });

    // One deadline for the whole probe, from the connection's start. A socket
    // timeout restarts on every chunk, so a peer sending a partial answer a
    // byte at a time would hold the probe open for as long as it kept sending.
    const deadline = setTimeout(() => settle(false), timeoutMs);
    const settle = (result: boolean): void => {
      clearTimeout(deadline);
      socket.removeAllListeners();
      socket.destroy();
      resolve(result);
    };

    socket.once(secure ? "secureConnect" : "connect", () => {
      socket.write(request.join("\r\n"));
    });
    let response = "";
    socket.on("data", (chunk: Buffer) => {
      response += chunk.toString("utf8");
      if (question.kind === "answer") {
        if (!response.includes("\r\n")) return;
        settle(/^HTTP\/1\.[01] \d{3}(?:\s|$)/.test(response));
        return;
      }
      if (!response.includes("\r\n\r\n")) return;
      settle(isUpgradeAccepted(response));
    });
    socket.once("error", () => settle(false));
    // A peer that closes without a complete answer is no answer, at once
    // rather than at the deadline.
    socket.once("close", () => settle(false));
  });
}

function isUpgradeAccepted(response: string): boolean {
  const [statusLine = "", ...headerLines] = response.split("\r\n");
  const headers = headerLines
    .filter((line) => line.includes(":"))
    .map((line) => {
      const separator = line.indexOf(":");
      return [
        line.slice(0, separator).trim().toLowerCase(),
        line
          .slice(separator + 1)
          .trim()
          .toLowerCase(),
      ] as const;
    });
  const upgrade = headers.find(([name]) => name === "upgrade")?.[1];
  const connection = headers.find(([name]) => name === "connection")?.[1];
  const accept = headers.find(([name]) => name === "sec-websocket-accept")?.[1];
  return (
    /^HTTP\/1\.1 101(?:\s|$)/.test(statusLine) &&
    upgrade === "websocket" &&
    connection?.includes("upgrade") === true &&
    typeof accept === "string" &&
    accept.length > 0
  );
}
