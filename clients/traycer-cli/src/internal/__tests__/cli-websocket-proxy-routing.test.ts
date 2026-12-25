import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import {
  connect,
  createServer as createTcpServer,
  type Socket,
} from "node:net";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getGlobalDispatcher, setGlobalDispatcher } from "undici";
import type { StreamWebSocketLike } from "@traycer-clients/shared/host-transport/ws-stream-factory";
import {
  createCliWebSocketFactory,
  createCliLocalStreamWebSocketFactory,
  createCliStreamWebSocketFactory,
} from "../cli-websocket";
import { installEnvProxyDispatcher } from "../../net/env-proxy";

const proxyEnvironment = [
  "HTTP_PROXY",
  "http_proxy",
  "HTTPS_PROXY",
  "https_proxy",
  "NO_PROXY",
  "no_proxy",
] as const;

function waitForOpen(socket: StreamWebSocketLike): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("WebSocket open timed out")),
      3000,
    );
    socket.onopen = () => {
      clearTimeout(timeout);
      resolve();
    };
    socket.onerror = (event) => {
      clearTimeout(timeout);
      reject(new Error(event.message));
    };
  });
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("Expected a TCP listener");
  return address.port;
}

/** An origin that accepts every WebSocket upgrade, recording each path and socket. */
function createUpgradeOrigin(): {
  readonly origin: Server;
  readonly upgradePaths: string[];
  readonly upgradedSockets: Duplex[];
} {
  const upgradePaths: string[] = [];
  const upgradedSockets: Duplex[] = [];
  const origin = createServer();
  origin.on("upgrade", (request, socket) => {
    upgradePaths.push(request.url ?? "");
    upgradedSockets.push(socket);
    const key = request.headers["sec-websocket-key"];
    if (typeof key !== "string") {
      socket.destroy();
      return;
    }
    const accept = createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
  });
  return { origin, upgradePaths, upgradedSockets };
}

describe("CLI stream WebSocket proxy routing", () => {
  afterEach(async () => {
    // A test that fails before its own cleanup still must not leak the process dispatcher.
    const dispatcher = getGlobalDispatcher();
    setGlobalDispatcher(originalDispatcher);
    if (dispatcher !== originalDispatcher) await dispatcher.close();
    restoreProxyEnvironment();
  });

  const originalDispatcher = getGlobalDispatcher();
  const originalEnvironment = new Map(
    proxyEnvironment.map((name) => [name, process.env[name]]),
  );

  function restoreProxyEnvironment(): void {
    for (const name of proxyEnvironment) {
      const value = originalEnvironment.get(name);
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }

  it("does not schedule a close grace timer for a synchronously closed CONNECTING socket", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    try {
      const socket = createCliWebSocketFactory().create(
        "ws://127.0.0.1:1/rpc",
        "interactive",
      );
      await socket.dialStarted;
      socket.close(1000, "cancel connecting socket");

      expect(
        setTimeoutSpy.mock.calls.filter(([, delay]) => delay === 500),
      ).toHaveLength(0);
    } finally {
      setTimeoutSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("bypasses HTTP_PROXY for local /stream and keeps proxy routing for relay /stream", async () => {
    const tunnelAuthorities: string[] = [];
    const { origin, upgradePaths, upgradedSockets } = createUpgradeOrigin();

    const proxy = createServer((_request, response) => {
      response.writeHead(502).end();
    });
    proxy.on("connect", (request, client, head) => {
      const authority = request.url ?? "";
      tunnelAuthorities.push(authority);
      const separator = authority.lastIndexOf(":");
      const host = authority.slice(0, separator);
      const port = Number(authority.slice(separator + 1));
      const upstream = connect(port, host, () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) upstream.write(head);
        client.pipe(upstream);
        upstream.pipe(client);
      });
      upstream.on("error", () => client.destroy());
      client.on("error", () => upstream.destroy());
    });

    const originPort = await listen(origin);
    const proxyPort = await listen(proxy);
    const proxyUrl = `http://127.0.0.1:${proxyPort}`;
    const streamUrl = `ws://127.0.0.1:${originPort}/stream`;
    let localSocket: StreamWebSocketLike | undefined;
    let relaySocket: StreamWebSocketLike | undefined;

    try {
      process.env.HTTP_PROXY = proxyUrl;
      process.env.http_proxy = "";
      process.env.HTTPS_PROXY = proxyUrl;
      process.env.https_proxy = "";
      process.env.NO_PROXY = "";
      process.env.no_proxy = "";
      expect(installEnvProxyDispatcher(process.env)).toBe("HTTP_PROXY");

      localSocket = createCliLocalStreamWebSocketFactory().create(
        streamUrl,
        "interactive",
      );
      await waitForOpen(localSocket);
      expect(upgradePaths).toEqual(["/stream"]);
      expect(tunnelAuthorities).toEqual([]);

      relaySocket = createCliStreamWebSocketFactory().create(
        streamUrl,
        "interactive",
      );
      await waitForOpen(relaySocket);
      expect(upgradePaths).toEqual(["/stream", "/stream"]);
      expect(tunnelAuthorities).toEqual([`127.0.0.1:${originPort}`]);
    } finally {
      localSocket?.close(1000, "test complete");
      relaySocket?.close(1000, "test complete");
      for (const socket of upgradedSockets) socket.destroy();
      proxy.closeAllConnections();
      origin.closeAllConnections();
      await Promise.all([
        new Promise<void>((resolve) => proxy.close(() => resolve())),
        new Promise<void>((resolve) => origin.close(() => resolve())),
      ]);
    }
  });

  it("accepts the managed stream door on the local host and upgrades at that path", async () => {
    const { origin, upgradePaths, upgradedSockets } = createUpgradeOrigin();
    const originPort = await listen(origin);
    let socket: StreamWebSocketLike | undefined;
    try {
      socket = createCliLocalStreamWebSocketFactory().create(
        `ws://127.0.0.1:${originPort}/cli-auth/v1/stream`,
        "interactive",
      );
      await waitForOpen(socket);
      expect(upgradePaths).toEqual(["/cli-auth/v1/stream"]);
    } finally {
      socket?.close(1000, "test complete");
      for (const upgraded of upgradedSockets) upgraded.destroy();
      origin.closeAllConnections();
      await new Promise<void>((resolve) => origin.close(() => resolve()));
    }
  });

  it("closes a CONNECT tunnel when the wss origin TLS handshake is stalled", async () => {
    const tunnelAuthorities: string[] = [];
    const originSockets = new Set<Socket>();
    const tunnelSockets = new Set<Duplex>();
    let resolveTlsClientHello: () => void = () => undefined;
    const tlsClientHello = new Promise<void>((resolve) => {
      resolveTlsClientHello = resolve;
    });
    let resolveTunnelClosed: () => void = () => undefined;
    const tunnelClosed = new Promise<void>((resolve) => {
      resolveTunnelClosed = resolve;
    });
    let cleaningUp = false;
    const origin = createTcpServer();
    origin.on("connection", (socket) => {
      originSockets.add(socket);
      socket.once("data", resolveTlsClientHello);
      socket.once("close", () => {
        originSockets.delete(socket);
        if (!cleaningUp) resolveTunnelClosed();
      });
    });
    const proxy = createServer((_request, response) => {
      response.writeHead(502).end();
    });
    proxy.on("connect", (request, client, head) => {
      tunnelAuthorities.push(request.url ?? "");
      const separator = (request.url ?? "").lastIndexOf(":");
      const host = (request.url ?? "").slice(0, separator);
      const port = Number((request.url ?? "").slice(separator + 1));
      const upstream = connect(port, host, () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) upstream.write(head);
        client.pipe(upstream);
        upstream.pipe(client);
      });
      tunnelSockets.add(client);
      tunnelSockets.add(upstream);
      client.on("close", () => tunnelSockets.delete(client));
      upstream.on("close", () => tunnelSockets.delete(upstream));
      client.on("error", () => upstream.destroy());
      upstream.on("error", () => client.destroy());
    });

    const originPort = await new Promise<number>((resolve) =>
      origin.listen(0, "127.0.0.1", () => {
        const address = origin.address();
        if (address === null || typeof address === "string")
          throw new Error("Expected a TCP listener");
        resolve(address.port);
      }),
    );
    const proxyPort = await listen(proxy);
    const proxyUrl = `http://127.0.0.1:${proxyPort}`;
    let socket: StreamWebSocketLike | undefined;

    try {
      process.env.HTTP_PROXY = proxyUrl;
      process.env.http_proxy = "";
      process.env.HTTPS_PROXY = proxyUrl;
      process.env.https_proxy = "";
      process.env.NO_PROXY = "";
      process.env.no_proxy = "";
      expect(installEnvProxyDispatcher(process.env)).toBe("HTTP_PROXY");
      socket = createCliStreamWebSocketFactory().create(
        `wss://127.0.0.1:${originPort}/stream`,
        "interactive",
      );

      let helloDeadline: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          tlsClientHello,
          new Promise<never>((_, reject) => {
            helloDeadline = setTimeout(
              () => reject(new Error("TLS ClientHello timed out")),
              3_000,
            );
          }),
        ]);
      } finally {
        if (helloDeadline !== undefined) clearTimeout(helloDeadline);
      }
      expect(tunnelAuthorities).toEqual([`127.0.0.1:${originPort}`]);
      socket.close(1000, "cancel stalled TLS");
      let closeDeadline: NodeJS.Timeout | undefined;
      const timelyClose = await Promise.race([
        tunnelClosed.then(() => true),
        new Promise<boolean>((resolve) => {
          closeDeadline = setTimeout(() => resolve(false), 1_000);
        }),
      ]);
      if (closeDeadline !== undefined) clearTimeout(closeDeadline);
      expect(timelyClose).toBe(true);
      expect(origin.listening).toBe(true);
    } finally {
      cleaningUp = true;
      socket?.close(1000, "test cleanup");
      for (const tunnel of tunnelSockets) tunnel.destroy();
      for (const originSocket of originSockets) originSocket.destroy();
      proxy.closeAllConnections();
      await Promise.all([
        new Promise<void>((resolve) => proxy.close(() => resolve())),
        new Promise<void>((resolve) => origin.close(() => resolve())),
      ]);
    }
  });
});
