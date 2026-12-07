// @vitest-environment node
import type { AddressInfo, NetConnectOpts, Server, Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RemoteEgressMode } from "../remote-destination";
import type {
  EgressTarget,
  LoopbackTarget,
  RemoteTunnel,
  RemoteTunnelHandlers,
} from "../remote-host-link";

interface DirectDialCall {
  readonly host: string;
  readonly port: number;
}

const netState = vi.hoisted(() => ({
  directDials: [] as DirectDialCall[],
  redirectToEchoPort: null as number | null,
  listenCalls: [] as Array<{ readonly host: string; readonly port: number }>,
  realConnect: null as ((opts: NetConnectOpts) => Socket) | null,
}));

vi.mock("node:net", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:net")>();
  netState.realConnect = actual.connect;
  return {
    ...actual,
    createServer: (
      options: Parameters<typeof actual.createServer>[0],
      listener: Parameters<typeof actual.createServer>[1],
    ): Server => {
      const server = actual.createServer(options, listener);
      const originalListen = server.listen.bind(server);
      server.listen = ((...args: Parameters<Server["listen"]>): Server => {
        const first = args[0];
        if (
          typeof first === "object" &&
          first !== null &&
          "host" in first &&
          typeof first.host === "string"
        ) {
          netState.listenCalls.push({
            host: first.host,
            port: typeof first.port === "number" ? first.port : 0,
          });
        }
        return originalListen(...args);
      }) as Server["listen"];
      return server;
    },
    connect: (options: NetConnectOpts): Socket => {
      if (
        typeof options === "object" &&
        "host" in options &&
        typeof options.host === "string" &&
        typeof options.port === "number"
      ) {
        netState.directDials.push({ host: options.host, port: options.port });
        if (netState.redirectToEchoPort !== null) {
          return actual.connect({
            host: "127.0.0.1",
            port: netState.redirectToEchoPort,
          });
        }
      }
      return actual.connect(options);
    },
  };
});

vi.mock("../../../app/logger", () => ({
  log: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
  describeLogError: (error: unknown) => String(error),
}));

import { LOOPBACK_NOT_ADMITTED_CODE } from "@traycer/protocol/host/loopback-tunnel";
import { createServer as createRawServer } from "node:net";
import { REMOTE_CONNECT_TIMEOUT_MS, RemoteHostLink } from "../remote-host-link";
import { FakeTunnelSessionPort } from "./tunnel-test-helpers";
import {
  mintProxyCredential,
  RemoteProxyListener,
  type ProxyCredential,
  type ResolvedAddress,
} from "../remote-proxy-listener";

interface RecordedTunnel {
  readonly target: LoopbackTarget;
  readonly written: Buffer[];
  ended: boolean;
  closed: boolean;
  readonly handlers: RemoteTunnelHandlers;
}

function authHeader(credential: ProxyCredential): string {
  const encoded = Buffer.from(
    `${credential.user}:${credential.secret}`,
    "utf8",
  ).toString("base64");
  return `Proxy-Authorization: Basic ${encoded}`;
}

async function startTcpServer(onConnection: (socket: Socket) => void): Promise<{
  readonly server: Server;
  readonly port: number;
  readonly close: () => Promise<void>;
}> {
  const server = createRawServer(onConnection);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port: 0 }, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const addr = server.address() as AddressInfo;
  return {
    server,
    port: addr.port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}

async function sendProxyRequest(
  port: number,
  rawRequest: string,
): Promise<string> {
  const realConnect = netState.realConnect;
  if (realConnect === null) {
    throw new Error("node:net realConnect not initialized");
  }
  return await new Promise<string>((resolve, reject) => {
    const client = realConnect({ host: "127.0.0.1", port });
    const chunks: Buffer[] = [];
    client.on("error", reject);
    client.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    client.on("end", () => {
      resolve(Buffer.concat(chunks).toString("latin1"));
    });
    client.once("connect", () => {
      client.end(rawRequest);
    });
  });
}

async function sendConnectAndExchange(
  port: number,
  targetAuthority: string,
  headerLines: readonly string[],
  payloadAfterConnect: string,
): Promise<{ readonly head: string; readonly body: string }> {
  const realConnect = netState.realConnect;
  if (realConnect === null) {
    throw new Error("node:net realConnect not initialized");
  }
  return await new Promise<{ readonly head: string; readonly body: string }>(
    (resolve, reject) => {
      const client = realConnect({ host: "127.0.0.1", port });
      let buffer = Buffer.alloc(0);
      let headEnd = -1;
      let sentPayload = false;
      client.on("error", reject);
      client.on("data", (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        if (headEnd === -1) {
          headEnd = buffer.indexOf("\r\n\r\n");
          if (headEnd !== -1) {
            const head = buffer.subarray(0, headEnd).toString("latin1");
            if (!head.startsWith("HTTP/1.1 200")) {
              client.destroy();
              resolve({ head, body: "" });
              return;
            }
            if (!sentPayload && payloadAfterConnect.length > 0) {
              sentPayload = true;
              client.end(payloadAfterConnect);
            }
          }
        }
      });
      client.on("end", () => {
        const head =
          headEnd === -1 ? "" : buffer.subarray(0, headEnd).toString("latin1");
        const body =
          headEnd === -1 ? "" : buffer.subarray(headEnd + 4).toString("latin1");
        resolve({ head, body });
      });
      client.once("connect", () => {
        const lines = [
          `CONNECT ${targetAuthority} HTTP/1.1`,
          `Host: ${targetAuthority}`,
          ...headerLines,
          "",
          "",
        ];
        client.write(lines.join("\r\n"));
      });
    },
  );
}

describe("RemoteProxyListener", () => {
  const listeners: RemoteProxyListener[] = [];
  const serverClosers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    vi.useRealTimers();
    for (const listener of listeners.splice(0)) listener.close();
    for (const close of serverClosers.splice(0)) await close();
    netState.directDials.length = 0;
    netState.redirectToEchoPort = null;
    netState.listenCalls.length = 0;
  });

  function createEchoTunnelRecorder(replyBody: string): {
    readonly tunnels: RecordedTunnel[];
    readonly connectHome: (
      target: LoopbackTarget,
      handlers: RemoteTunnelHandlers,
    ) => RemoteTunnel;
  } {
    const tunnels: RecordedTunnel[] = [];
    const connectHome = (
      target: LoopbackTarget,
      handlers: RemoteTunnelHandlers,
    ): RemoteTunnel => {
      const record: RecordedTunnel = {
        target,
        written: [],
        ended: false,
        closed: false,
        handlers,
      };
      tunnels.push(record);
      queueMicrotask(() => {
        if (!record.closed) handlers.onOpen();
      });
      return {
        write: (bytes) => {
          record.written.push(Buffer.from(bytes));
          return true;
        },
        end: () => {
          record.ended = true;
          queueMicrotask(() => {
            if (!record.closed) {
              handlers.onData(Buffer.from(replyBody, "latin1"));
              handlers.onEnd();
              handlers.onFinished();
            }
          });
        },
        ackConsumed: () => undefined,
        close: () => {
          record.closed = true;
        },
      };
    };
    return { tunnels, connectHome };
  }

  function unsupportedEgress(
    _target: EgressTarget,
    handlers: RemoteTunnelHandlers,
  ): RemoteTunnel {
    queueMicrotask(() => {
      handlers.onFailed("unsupported");
    });
    return {
      write: () => false,
      end: () => undefined,
      ackConsumed: () => undefined,
      close: () => undefined,
    };
  }

  interface RecordedEgressTunnel {
    readonly target: EgressTarget;
    readonly written: Buffer[];
    ended: boolean;
    closed: boolean;
    readonly handlers: RemoteTunnelHandlers;
  }

  function createEchoEgressRecorder(replyBody: string): {
    readonly egressTunnels: RecordedEgressTunnel[];
    readonly connectEgress: (
      target: EgressTarget,
      handlers: RemoteTunnelHandlers,
    ) => RemoteTunnel;
  } {
    const egressTunnels: RecordedEgressTunnel[] = [];
    const connectEgress = (
      target: EgressTarget,
      handlers: RemoteTunnelHandlers,
    ): RemoteTunnel => {
      const record: RecordedEgressTunnel = {
        target,
        written: [],
        ended: false,
        closed: false,
        handlers,
      };
      egressTunnels.push(record);
      queueMicrotask(() => {
        if (!record.closed) handlers.onOpen();
      });
      return {
        write: (bytes) => {
          record.written.push(Buffer.from(bytes));
          return true;
        },
        end: () => {
          record.ended = true;
          queueMicrotask(() => {
            if (!record.closed) {
              handlers.onData(Buffer.from(replyBody, "latin1"));
              handlers.onEnd();
              handlers.onFinished();
            }
          });
        },
        ackConsumed: () => undefined,
        close: () => {
          record.closed = true;
        },
      };
    };
    return { egressTunnels, connectEgress };
  }

  function spawnListener(options: {
    readonly partition: string;
    readonly mode: RemoteEgressMode;
    readonly credential: () => ProxyCredential | null;
    readonly connectHome: (
      target: LoopbackTarget,
      handlers: RemoteTunnelHandlers,
    ) => RemoteTunnel;
    readonly lookup: (host: string) => Promise<readonly ResolvedAddress[]>;
  }): RemoteProxyListener {
    return spawnListenerWithEgress({
      ...options,
      connectEgress: unsupportedEgress,
    });
  }

  function spawnListenerWithEgress(options: {
    readonly partition: string;
    readonly mode: RemoteEgressMode;
    readonly credential: () => ProxyCredential | null;
    readonly connectHome: (
      target: LoopbackTarget,
      handlers: RemoteTunnelHandlers,
    ) => RemoteTunnel;
    readonly connectEgress: (
      target: EgressTarget,
      handlers: RemoteTunnelHandlers,
    ) => RemoteTunnel;
    readonly lookup: (host: string) => Promise<readonly ResolvedAddress[]>;
  }): RemoteProxyListener {
    const listener = new RemoteProxyListener(options);
    listeners.push(listener);
    return listener;
  }

  it("refuses missing, wrong, foreign-partition, and removed-partition credentials with 407 and 0 upstream streams in both CONNECT and absolute-form HTTP", async () => {
    const credA = mintProxyCredential();
    const credOther = mintProxyCredential();
    let currentCred: ProxyCredential | null = credA;
    const { tunnels, connectHome } = createEchoTunnelRecorder("unused");
    const lookup = vi.fn(async (): Promise<readonly ResolvedAddress[]> => []);
    const listener = spawnListener({
      partition: "persist:rt-remote-test-a",
      mode: "direct",
      credential: () => currentCred,
      connectHome,
      lookup,
    });
    const port = await listener.listen();

    const cases: ReadonlyArray<{
      readonly label: string;
      readonly headers: readonly string[];
      readonly resetCred: boolean;
    }> = [
      { label: "missing", headers: [], resetCred: false },
      {
        label: "wrong",
        headers: ["Proxy-Authorization: Basic d3Jvbmc6c2VjcmV0"],
        resetCred: false,
      },
      {
        label: "other-partition",
        headers: [authHeader(credOther)],
        resetCred: false,
      },
      {
        label: "removed-partition",
        headers: [authHeader(credA)],
        resetCred: true,
      },
    ];

    for (const testCase of cases) {
      currentCred = testCase.resetCred ? null : credA;
      const connectRes = await sendConnectAndExchange(
        port,
        "localhost:5173",
        testCase.headers,
        "GET / HTTP/1.1\r\n\r\n",
      );
      expect(connectRes.head, testCase.label).toContain(
        "HTTP/1.1 407 Proxy Authentication Required",
      );
      expect(connectRes.head, testCase.label).toContain(
        'Proxy-Authenticate: Basic realm="traycer-',
      );

      const httpReq = [
        "GET http://localhost:5173/hello HTTP/1.1",
        "Host: localhost:5173",
        ...testCase.headers,
        "",
        "",
      ].join("\r\n");
      const httpRes = await sendProxyRequest(port, httpReq);
      expect(httpRes, testCase.label).toContain(
        "HTTP/1.1 407 Proxy Authentication Required",
      );
      expect(httpRes, testCase.label).toContain(
        'Proxy-Authenticate: Basic realm="traycer-',
      );
    }

    expect(tunnels).toHaveLength(0);
    expect(netState.directDials).toHaveLength(0);
    expect(lookup).not.toHaveBeenCalled();
  });

  it("binds only 127.0.0.1 with distinct ports per listener and stops accepting on close", async () => {
    const credA = mintProxyCredential();
    const credB = mintProxyCredential();
    const { connectHome } = createEchoTunnelRecorder("ok");
    const lookup = vi.fn(async (): Promise<readonly ResolvedAddress[]> => []);

    const listenerA = spawnListener({
      partition: "persist:rt-remote-p1",
      mode: "home-only",
      credential: () => credA,
      connectHome,
      lookup,
    });
    const listenerB = spawnListener({
      partition: "persist:rt-remote-p2",
      mode: "home-only",
      credential: () => credB,
      connectHome,
      lookup,
    });

    const portA = await listenerA.listen();
    const portB = await listenerB.listen();

    expect(portA).toBeGreaterThan(0);
    expect(portB).toBeGreaterThan(0);
    expect(portA).not.toBe(portB);
    expect(netState.listenCalls).toEqual([
      { host: "127.0.0.1", port: 0 },
      { host: "127.0.0.1", port: 0 },
    ]);

    listenerA.close();
    const realConnect = netState.realConnect;
    if (realConnect === null) throw new Error("missing realConnect");
    await expect(
      new Promise<void>((resolve, reject) => {
        const socket = realConnect({ host: "127.0.0.1", port: portA });
        socket.once("connect", () => {
          socket.destroy();
          resolve();
        });
        socket.once("error", reject);
      }),
    ).rejects.toThrow();
  });

  it.each(["direct", "home-only"] as const)(
    "routes loopback to the tunnel in %s mode while keeping a real local loopback server silent",
    async (mode) => {
      let canaryConnections = 0;
      const canary = await startTcpServer((socket) => {
        canaryConnections += 1;
        socket.destroy();
      });
      serverClosers.push(canary.close);

      const cred = mintProxyCredential();
      const httpReply =
        "HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\nhome";
      const { tunnels, connectHome } = createEchoTunnelRecorder(httpReply);
      const lookup = vi.fn(async (host: string): Promise<ResolvedAddress[]> => {
        if (host === "localtest.me") {
          return [{ address: "127.0.0.1", family: 4 }];
        }
        return [];
      });

      const listener = spawnListener({
        partition: `persist:rt-remote-${mode}`,
        mode,
        credential: () => cred,
        connectHome,
        lookup,
      });
      const proxyPort = await listener.listen();

      const httpRes = await sendProxyRequest(
        proxyPort,
        [
          `GET http://localhost:${canary.port}/check HTTP/1.1`,
          `Host: localhost:${canary.port}`,
          authHeader(cred),
          "",
          "",
        ].join("\r\n"),
      );
      expect(httpRes).toBe(httpReply);

      const connectRes = await sendConnectAndExchange(
        proxyPort,
        `127.0.0.1:${canary.port}`,
        [authHeader(cred)],
        "PING\r\n",
      );
      expect(connectRes.head).toBe("HTTP/1.1 200 Connection Established");
      expect(connectRes.body).toBe(httpReply);

      const literalRefusal = await sendConnectAndExchange(
        proxyPort,
        `127.0.0.2:${canary.port}`,
        [authHeader(cred)],
        "",
      );
      expect(literalRefusal.head).toContain("HTTP/1.1 403 Forbidden");

      const zeroRefusal = await sendConnectAndExchange(
        proxyPort,
        `0.0.0.0:${canary.port}`,
        [authHeader(cred)],
        "",
      );
      expect(zeroRefusal.head).toContain("HTTP/1.1 403 Forbidden");

      const mappedRefusal = await sendConnectAndExchange(
        proxyPort,
        `[::ffff:7f00:1]:${canary.port}`,
        [authHeader(cred)],
        "",
      );
      expect(mappedRefusal.head).toContain("HTTP/1.1 403 Forbidden");

      const localtestRefusal = await sendConnectAndExchange(
        proxyPort,
        `localtest.me:${canary.port}`,
        [authHeader(cred)],
        "",
      );
      expect(localtestRefusal.head).toContain(
        mode === "direct"
          ? "HTTP/1.1 403 Forbidden"
          : "HTTP/1.1 502 Bad Gateway",
      );

      expect(canaryConnections).toBe(0);
      expect(netState.directDials).toHaveLength(0);
      expect(tunnels.map((t) => t.target)).toEqual([
        { address: "localhost", port: canary.port },
        { address: "127.0.0.1", port: canary.port },
      ]);
    },
  );

  it("fails closed with 502/504 without dialling when home-only egress fails, and dials non-loopback directly in direct mode", async () => {
    const echo = await startTcpServer((socket) => {
      socket.on("data", (chunk: Buffer) => {
        socket.end(
          `HTTP/1.1 200 OK\r\nContent-Length: ${chunk.length}\r\nConnection: close\r\n\r\n${chunk.toString("latin1")}`,
        );
      });
    });
    serverClosers.push(echo.close);

    const credB = mintProxyCredential();
    const recB = createEchoTunnelRecorder("unused");
    const lookupB = vi.fn(async (): Promise<readonly ResolvedAddress[]> => [
      { address: "93.184.216.34", family: 4 },
    ]);
    const modeB = spawnListener({
      partition: "persist:rt-remote-mode-b",
      mode: "home-only",
      credential: () => credB,
      connectHome: recB.connectHome,
      lookup: lookupB,
    });
    const portB = await modeB.listen();

    const refusedConnect = await sendConnectAndExchange(
      portB,
      "example.com:443",
      [authHeader(credB)],
      "",
    );
    expect(refusedConnect.head).toContain("HTTP/1.1 502 Bad Gateway");
    const refusedHttp = await sendProxyRequest(
      portB,
      [
        "GET http://93.184.216.34:80/ HTTP/1.1",
        "Host: 93.184.216.34:80",
        authHeader(credB),
        "",
        "",
      ].join("\r\n"),
    );
    expect(refusedHttp).toContain("HTTP/1.1 502 Bad Gateway");
    expect(lookupB).not.toHaveBeenCalled();
    expect(netState.directDials).toHaveLength(0);
    expect(recB.tunnels).toHaveLength(0);

    netState.redirectToEchoPort = echo.port;
    const credA = mintProxyCredential();
    const recA = createEchoTunnelRecorder("unused");
    const lookupA = vi.fn(async (): Promise<readonly ResolvedAddress[]> => [
      { address: "203.0.113.10", family: 4 },
    ]);
    const modeA = spawnListener({
      partition: "persist:rt-remote-mode-a",
      mode: "direct",
      credential: () => credA,
      connectHome: recA.connectHome,
      lookup: lookupA,
    });
    const portA = await modeA.listen();

    const directConnect = await sendConnectAndExchange(
      portA,
      "example.com:8443",
      [authHeader(credA)],
      "DIRECT",
    );
    expect(directConnect.head).toBe("HTTP/1.1 200 Connection Established");
    expect(directConnect.body).toContain("DIRECT");
    expect(lookupA).toHaveBeenCalledWith("example.com");
    expect(netState.directDials).toEqual([
      { host: "203.0.113.10", port: 8443 },
    ]);
    expect(recA.tunnels).toHaveLength(0);
  });

  it("normalizes [::1] to address '::1' and app.localhost to address 'localhost' on the tunnel", async () => {
    const cred = mintProxyCredential();
    const reply =
      "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok";
    const { tunnels, connectHome } = createEchoTunnelRecorder(reply);
    const listener = spawnListener({
      partition: "persist:rt-remote-norm",
      mode: "home-only",
      credential: () => cred,
      connectHome,
      lookup: async () => [],
    });
    const port = await listener.listen();

    const v6Connect = await sendConnectAndExchange(
      port,
      "[::1]:5173",
      [authHeader(cred)],
      "HI",
    );
    expect(v6Connect.head).toBe("HTTP/1.1 200 Connection Established");

    const v6Http = await sendProxyRequest(
      port,
      [
        "GET http://[::1]:5173/index.html HTTP/1.1",
        "Host: [::1]:5173",
        authHeader(cred),
        "",
        "",
      ].join("\r\n"),
    );
    expect(v6Http).toBe(reply);

    const subConnect = await sendConnectAndExchange(
      port,
      "app.localhost:5173",
      [authHeader(cred)],
      "HI",
    );
    expect(subConnect.head).toBe("HTTP/1.1 200 Connection Established");

    const subHttp = await sendProxyRequest(
      port,
      [
        "GET http://app.localhost:5173/api HTTP/1.1",
        "Host: app.localhost:5173",
        authHeader(cred),
        "",
        "",
      ].join("\r\n"),
    );
    expect(subHttp).toBe(reply);

    expect(tunnels.map((t) => t.target)).toEqual([
      { address: "::1", port: 5173 },
      { address: "::1", port: 5173 },
      { address: "localhost", port: 5173 },
      { address: "localhost", port: 5173 },
    ]);
  });

  it("keeps the client socket paused when firstBytes triggers tunnel backpressure on onOpen until onDrain fires", async () => {
    const cred = mintProxyCredential();
    const written: Buffer[] = [];
    const handlerRef: { current: RemoteTunnelHandlers | null } = {
      current: null,
    };
    let firstWriteReturned = false;

    const listener = spawnListener({
      partition: "persist:rt-remote-backpressure",
      mode: "home-only",
      credential: () => cred,
      connectHome: (_target, handlers) => {
        handlerRef.current = handlers;
        return {
          write: (bytes) => {
            written.push(Buffer.from(bytes));
            if (!firstWriteReturned) {
              firstWriteReturned = true;
              return false;
            }
            return true;
          },
          end: () => {
            handlers.onEnd();
            handlers.onFinished();
          },
          ackConsumed: () => undefined,
          close: () => undefined,
        };
      },
      lookup: async () => [],
    });
    const port = await listener.listen();

    const realConnect = netState.realConnect;
    if (realConnect === null) throw new Error("missing realConnect");
    const client = await new Promise<Socket>((resolve, reject) => {
      const sock = realConnect({ host: "127.0.0.1", port });
      sock.once("error", reject);
      sock.once("connect", () => resolve(sock));
    });

    try {
      const head = [
        "POST http://localhost:5173/upload HTTP/1.1",
        "Host: localhost:5173",
        "Content-Length: 6",
        authHeader(cred),
        "",
        "",
      ].join("\r\n");
      client.write(head);

      await vi.waitFor(() => expect(handlerRef.current).not.toBeNull());
      const activeHandlers = handlerRef.current;
      if (activeHandlers === null) throw new Error("missing handlers");
      activeHandlers.onOpen();

      expect(written).toHaveLength(1);
      client.write("SECOND");
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(Buffer.concat(written).toString("latin1")).not.toContain("SECOND");

      activeHandlers.onDrain();
      await vi.waitFor(() => {
        expect(Buffer.concat(written).toString("latin1")).toContain("SECOND");
      });
    } finally {
      client.destroy();
    }
  });

  it("routes non-loopback HTTP and CONNECT in home-only mode to connectEgress with raw hostnames and zero Mac DNS lookups or direct dials", async () => {
    const cred = mintProxyCredential();
    const httpReply =
      "HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\negress";
    const { tunnels: loopbackTunnels, connectHome } =
      createEchoTunnelRecorder("unused");
    const { egressTunnels, connectEgress } =
      createEchoEgressRecorder(httpReply);
    const lookup = vi.fn(async (): Promise<readonly ResolvedAddress[]> => [
      { address: "127.0.0.1", family: 4 },
    ]);
    const listener = spawnListenerWithEgress({
      partition: "persist:rt-remote-mode-b-egress",
      mode: "home-only",
      credential: () => cred,
      connectHome,
      connectEgress,
      lookup,
    });
    const port = await listener.listen();

    const connectRes = await sendConnectAndExchange(
      port,
      "example.internal:443",
      [authHeader(cred)],
      "TLS_HELLO",
    );
    expect(connectRes.head).toBe("HTTP/1.1 200 Connection Established");
    expect(connectRes.body).toBe(httpReply);

    const httpRes = await sendProxyRequest(
      port,
      [
        "GET http://example.internal/resource?x=1 HTTP/1.1",
        "Host: example.internal",
        authHeader(cred),
        "",
        "",
      ].join("\r\n"),
    );
    expect(httpRes).toBe(httpReply);

    const ipHttpRes = await sendProxyRequest(
      port,
      [
        "GET http://93.184.216.34:8080/ip HTTP/1.1",
        "Host: 93.184.216.34:8080",
        authHeader(cred),
        "",
        "",
      ].join("\r\n"),
    );
    expect(ipHttpRes).toBe(httpReply);

    const v6ConnectRes = await sendConnectAndExchange(
      port,
      "[2001:db8::1]:443",
      [authHeader(cred)],
      "V6",
    );
    expect(v6ConnectRes.head).toBe("HTTP/1.1 200 Connection Established");

    expect(lookup).not.toHaveBeenCalled();
    expect(netState.directDials).toHaveLength(0);
    expect(loopbackTunnels).toHaveLength(0);
    expect(egressTunnels.map((t) => t.target)).toEqual([
      { host: "example.internal", port: 443 },
      { host: "example.internal", port: 80 },
      { host: "93.184.216.34", port: 8080 },
      { host: "2001:db8::1", port: 443 },
    ]);
    expect(
      Buffer.concat(egressTunnels[1]?.written ?? []).toString("latin1"),
    ).toContain("GET /resource?x=1 HTTP/1.1");
  });

  it("wires RemoteProxyListener through RemoteHostLink to TunnelSessionPort for Mode B egress and fails closed with 504 on 30 s hold or 502 on ended/not-admitted", async () => {
    const cred = mintProxyCredential();
    const session = new FakeTunnelSessionPort(true, "supported", "supported");
    const onEndedForGood = vi.fn();
    const link = new RemoteHostLink({
      openSession: () => session,
      onEndedForGood,
      onSupportChange: vi.fn(),
    });
    const lookup = vi.fn(async (): Promise<readonly ResolvedAddress[]> => [
      { address: "203.0.113.55", family: 4 },
    ]);
    const listener = spawnListenerWithEgress({
      partition: "persist:rt-remote-link-egress",
      mode: "home-only",
      credential: () => cred,
      connectHome: (target, handlers) => link.connect(target, handlers),
      connectEgress: (target, handlers) => link.connectEgress(target, handlers),
      lookup,
    });
    const port = await listener.listen();

    const httpReply =
      "HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\nfrom-vm";
    const connectPromise = sendConnectAndExchange(
      port,
      "example.internal:8443",
      [authHeader(cred)],
      "PING",
    );
    await vi.waitFor(() => expect(session.openedEgressStreams).toHaveLength(1));
    const stream = session.openedEgressStreams[0];
    if (stream === undefined) throw new Error("expected egress stream");
    expect(stream.target).toEqual({ host: "example.internal", port: 8443 });
    stream.emitAccept();
    await vi.waitFor(() =>
      expect(stream.sentFrames.some((f) => f.envelope.kind === "data")).toBe(
        true,
      ),
    );
    stream.emitData(Buffer.from(httpReply, "latin1"));
    stream.emitEnd();
    stream.emitFinished();
    const connectRes = await connectPromise;
    expect(connectRes.head).toBe("HTTP/1.1 200 Connection Established");
    expect(connectRes.body).toBe(httpReply);

    // Held session timing out at 30 s produces 504 Gateway Timeout with zero direct dials.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const heldSession = new FakeTunnelSessionPort(false, "unknown", "unknown");
    const heldOpenSession = vi.fn(() => heldSession);
    const heldLink = new RemoteHostLink({
      openSession: heldOpenSession,
      onEndedForGood: vi.fn(),
      onSupportChange: vi.fn(),
    });
    const heldListener = spawnListenerWithEgress({
      partition: "persist:rt-remote-link-timeout",
      mode: "home-only",
      credential: () => cred,
      connectHome: (target, handlers) => heldLink.connect(target, handlers),
      connectEgress: (target, handlers) =>
        heldLink.connectEgress(target, handlers),
      lookup,
    });
    const heldPort = await heldListener.listen();
    const timeoutResPromise = sendProxyRequest(
      heldPort,
      [
        "GET http://example.internal/slow HTTP/1.1",
        "Host: example.internal",
        authHeader(cred),
        "",
        "",
      ].join("\r\n"),
    );
    await vi.waitFor(() => expect(heldOpenSession).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(REMOTE_CONNECT_TIMEOUT_MS);
    const timeoutRes = await timeoutResPromise;
    expect(timeoutRes).toContain("HTTP/1.1 504 Gateway Timeout");
    vi.useRealTimers();

    // LOOPBACK_NOT_ADMITTED on an egress stream produces 502 and triggers onEndedForGood.
    const notAdmittedPromise = sendProxyRequest(
      port,
      [
        "GET http://example.internal/denied HTTP/1.1",
        "Host: example.internal",
        authHeader(cred),
        "",
        "",
      ].join("\r\n"),
    );
    await vi.waitFor(() => expect(session.openedEgressStreams).toHaveLength(2));
    session.openedEgressStreams[1]?.emitFatal(
      LOOPBACK_NOT_ADMITTED_CODE,
      "not admitted",
    );
    expect(await notAdmittedPromise).toContain("HTTP/1.1 502 Bad Gateway");
    expect(onEndedForGood).toHaveBeenCalledTimes(1);

    // Permanently ended link fails subsequent egress requests with 502.
    link.end();
    const endedRes = await sendConnectAndExchange(
      port,
      "example.internal:443",
      [authHeader(cred)],
      "",
    );
    expect(endedRes.head).toContain("HTTP/1.1 502 Bad Gateway");
    expect(lookup).not.toHaveBeenCalled();
    expect(netState.directDials).toHaveLength(0);
  });

  it("closes open Mode A sockets on destroySockets and routes subsequent connections through connectEgress after setMode('home-only')", async () => {
    const echo = await startTcpServer((socket) => {
      socket.on("data", () => undefined);
    });
    serverClosers.push(echo.close);
    netState.redirectToEchoPort = echo.port;

    const cred = mintProxyCredential();
    const { connectHome } = createEchoTunnelRecorder("unused");
    const { egressTunnels, connectEgress } = createEchoEgressRecorder(
      "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
    );
    const listener = spawnListenerWithEgress({
      partition: "persist:rt-remote-upgrade-listener",
      mode: "direct",
      credential: () => cred,
      connectHome,
      connectEgress,
      lookup: async () => [{ address: "203.0.113.10", family: 4 }],
    });
    const port = await listener.listen();

    const realConnect = netState.realConnect;
    if (realConnect === null) throw new Error("missing realConnect");
    const openModeASocket = await new Promise<Socket>((resolve, reject) => {
      const sock = realConnect({ host: "127.0.0.1", port });
      let buf = Buffer.alloc(0);
      sock.once("error", reject);
      sock.on("data", (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        if (buf.indexOf("\r\n\r\n") !== -1) resolve(sock);
      });
      sock.once("connect", () => {
        sock.write(
          [
            "CONNECT example.com:443 HTTP/1.1",
            "Host: example.com:443",
            authHeader(cred),
            "",
            "",
          ].join("\r\n"),
        );
      });
    });

    const modeAClosed = new Promise<void>((resolve) => {
      openModeASocket.once("close", () => resolve());
    });

    listener.setMode("home-only");
    listener.destroySockets();
    await modeAClosed;

    const afterRes = await sendProxyRequest(
      port,
      [
        "GET http://example.internal/after-upgrade HTTP/1.1",
        "Host: example.internal",
        authHeader(cred),
        "",
        "",
      ].join("\r\n"),
    );
    expect(afterRes).toContain("ok");
    expect(egressTunnels.map((t) => t.target)).toEqual([
      { host: "example.internal", port: 80 },
    ]);
  });
});
