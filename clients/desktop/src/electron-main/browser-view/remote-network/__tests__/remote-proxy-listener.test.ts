// @vitest-environment node
import type { AddressInfo, NetConnectOpts, Server, Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RemoteEgressMode } from "../remote-destination";
import type {
  RemoteTunnelTarget,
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
  /** Per dialled address: a local port to reach instead, or "hang". */
  dialRoutes: new Map<string, number | "hang">(),
  listenCalls: [] as Array<{ readonly host: string; readonly port: number }>,
  acceptedSockets: [] as Socket[],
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
      server.on("connection", (socket: Socket) => {
        netState.acceptedSockets.push(socket);
      });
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
        const route = netState.dialRoutes.get(options.host);
        if (route === "hang") return new actual.Socket();
        if (route !== undefined) {
          return actual.connect({ host: "127.0.0.1", port: route });
        }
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

import { createServer as createRawServer } from "node:net";
import {
  DIRECT_DIAL_ATTEMPT_MS,
  mintProxyCredential,
  RemoteProxyListener,
  type ProxyCredential,
  type ResolvedAddress,
} from "../remote-proxy-listener";

interface RecordedTunnel {
  readonly target: RemoteTunnelTarget;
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
    for (const listener of listeners.splice(0)) listener.close();
    for (const close of serverClosers.splice(0)) await close();
    netState.directDials.length = 0;
    netState.redirectToEchoPort = null;
    netState.dialRoutes.clear();
    netState.listenCalls.length = 0;
    netState.acceptedSockets.length = 0;
    vi.useRealTimers();
  });

  function createEchoTunnelRecorder(replyBody: string): {
    readonly tunnels: RecordedTunnel[];
    readonly connectHome: (
      target: RemoteTunnelTarget,
      handlers: RemoteTunnelHandlers,
    ) => RemoteTunnel;
  } {
    const tunnels: RecordedTunnel[] = [];
    const connectHome = (
      target: RemoteTunnelTarget,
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

  function spawnListener(options: {
    readonly partition: string;
    readonly mode: RemoteEgressMode;
    readonly credential: () => ProxyCredential | null;
    readonly connectHome: (
      target: RemoteTunnelTarget,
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
      mode: "via-home",
      credential: () => credA,
      connectHome,
      lookup,
    });
    const listenerB = spawnListener({
      partition: "persist:rt-remote-p2",
      mode: "via-home",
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

  it.each(["direct", "via-home"] as const)(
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
        if (host === "zero.test") return [{ address: "0.0.0.0", family: 4 }];
        if (host === "unspecified.test") return [{ address: "::", family: 6 }];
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

      // What a server listening on every interface prints: the home's
      // 127.0.0.1, never the Mac's.
      const zeroConnect = await sendConnectAndExchange(
        proxyPort,
        `0.0.0.0:${canary.port}`,
        [authHeader(cred)],
        "PING\r\n",
      );
      expect(zeroConnect.head).toBe("HTTP/1.1 200 Connection Established");
      expect(zeroConnect.body).toBe(httpReply);

      const unspecifiedConnect = await sendConnectAndExchange(
        proxyPort,
        `[::]:${canary.port}`,
        [authHeader(cred)],
        "PING\r\n",
      );
      expect(unspecifiedConnect.head).toBe(
        "HTTP/1.1 200 Connection Established",
      );
      expect(unspecifiedConnect.body).toBe(httpReply);

      // Only the literals: the rest of 0.0.0.0/8, the mapped spelling, and a
      // name that resolves to an unspecified address stay refused.
      // A name is looked up here only in `direct`; in `via-home` the home does.
      const namesResolvingHere =
        mode === "direct"
          ? [
              `zero.test:${canary.port}`,
              `unspecified.test:${canary.port}`,
              `localtest.me:${canary.port}`,
            ]
          : [];
      for (const authority of [
        `0.1.2.3:${canary.port}`,
        `[::ffff:0.0.0.0]:${canary.port}`,
        ...namesResolvingHere,
      ]) {
        const refusal = await sendConnectAndExchange(
          proxyPort,
          authority,
          [authHeader(cred)],
          "PING\r\n",
        );
        expect(refusal.head).toContain("HTTP/1.1 403 Forbidden");
      }

      const mappedRefusal = await sendConnectAndExchange(
        proxyPort,
        `[::ffff:7f00:1]:${canary.port}`,
        [authHeader(cred)],
        "",
      );
      expect(mappedRefusal.head).toContain("HTTP/1.1 403 Forbidden");

      expect(canaryConnections).toBe(0);
      expect(netState.directDials).toHaveLength(0);
      expect(tunnels.map((t) => t.target)).toEqual([
        { kind: "loopback", address: "localhost", port: canary.port },
        { kind: "loopback", address: "127.0.0.1", port: canary.port },
        { kind: "loopback", address: "127.0.0.1", port: canary.port },
        { kind: "loopback", address: "::1", port: canary.port },
      ]);
    },
  );

  it("has the home open a site named by CONNECT or by an absolute-form request in via-home mode, without looking it up or dialling here", async () => {
    const cred = mintProxyCredential();
    const reply =
      "HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\nsite";
    const { tunnels, connectHome } = createEchoTunnelRecorder(reply);
    const lookup = vi.fn(async (): Promise<readonly ResolvedAddress[]> => [
      { address: "93.184.216.34", family: 4 },
    ]);
    const listener = spawnListener({
      partition: "persist:rt-remote-via-home",
      mode: "via-home",
      credential: () => cred,
      connectHome,
      lookup,
    });
    const port = await listener.listen();

    for (const authority of ["example.com:443", "93.184.216.34:8443"]) {
      const connect = await sendConnectAndExchange(
        port,
        authority,
        [authHeader(cred)],
        "PING\r\n",
      );
      expect(connect.head).toBe("HTTP/1.1 200 Connection Established");
      expect(connect.body).toBe(reply);
    }
    for (const authority of ["example.com", "93.184.216.34:8080"]) {
      const answer = await sendProxyRequest(
        port,
        [
          `GET http://${authority}/ HTTP/1.1`,
          `Host: ${authority}`,
          authHeader(cred),
          "",
          "",
        ].join("\r\n"),
      );
      expect(answer).toBe(reply);
    }

    expect(tunnels.map((t) => t.target)).toEqual([
      { kind: "egress", host: "example.com", port: 443 },
      { kind: "egress", host: "93.184.216.34", port: 8443 },
      { kind: "egress", host: "example.com", port: 80 },
      { kind: "egress", host: "93.184.216.34", port: 8080 },
    ]);
    expect(lookup).not.toHaveBeenCalled();
    expect(netState.directDials).toHaveLength(0);
  });

  it("dials non-loopback directly in direct mode without tunnelling", async () => {
    const echo = await startTcpServer((socket) => {
      socket.on("data", (chunk: Buffer) => {
        socket.end(
          `HTTP/1.1 200 OK\r\nContent-Length: ${chunk.length}\r\nConnection: close\r\n\r\n${chunk.toString("latin1")}`,
        );
      });
    });
    serverClosers.push(echo.close);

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

  it("passes any RFC 9110 method token through as spelled, and keeps CONNECT exact", async () => {
    const echo = await startTcpServer((socket) => {
      socket.on("data", (chunk: Buffer) => {
        socket.end(
          `HTTP/1.1 200 OK\r\nContent-Length: ${chunk.length}\r\nConnection: close\r\n\r\n${chunk.toString("latin1")}`,
        );
      });
    });
    serverClosers.push(echo.close);
    netState.redirectToEchoPort = echo.port;
    const cred = mintProxyCredential();
    const listener = spawnListener({
      partition: "persist:rt-remote-methods",
      mode: "direct",
      credential: () => cred,
      connectHome: createEchoTunnelRecorder("unused").connectHome,
      lookup: async () => [{ address: "203.0.113.20", family: 4 }],
    });
    const port = await listener.listen();

    for (const method of ["X-REFRESH", "patch", "M-SEARCH", "PROPFIND"]) {
      const answer = await sendProxyRequest(
        port,
        [
          `${method} http://example.test/item HTTP/1.1`,
          "Host: example.test",
          authHeader(cred),
          "",
          "",
        ].join("\r\n"),
      );
      expect(answer).toContain("HTTP/1.1 200 OK");
      expect(answer).toContain(`${method} /item HTTP/1.1`);
    }
    for (const malformed of ["GE T", "GET(", 'GET"', "G{T"]) {
      const answer = await sendProxyRequest(
        port,
        [
          `${malformed} http://example.test/item HTTP/1.1`,
          "Host: example.test",
          authHeader(cred),
          "",
          "",
        ].join("\r\n"),
      );
      expect(answer).toContain("HTTP/1.1 400 Bad Request");
    }
    // Only the exact token opens a tunnel; a lowercase one is an ordinary
    // request, and an authority is not an absolute-form target.
    const lower = await sendProxyRequest(
      port,
      [
        "connect example.test:443 HTTP/1.1",
        "Host: example.test:443",
        authHeader(cred),
        "",
        "",
      ].join("\r\n"),
    );
    expect(lower).toContain("HTTP/1.1 400 Bad Request");
  });

  it("dials each validated address in turn until one connects, and answers 502 only when none does", async () => {
    const echo = await startTcpServer((socket) => {
      socket.on("data", (chunk: Buffer) => {
        socket.end(
          `HTTP/1.1 200 OK\r\nContent-Length: ${chunk.length}\r\nConnection: close\r\n\r\n${chunk.toString("latin1")}`,
        );
      });
    });
    serverClosers.push(echo.close);
    const closed = await startTcpServer((socket) => {
      socket.destroy();
    });
    const refusedPort = closed.port;
    await closed.close();

    const cred = mintProxyCredential();
    let resolved: readonly ResolvedAddress[] = [];
    const listener = spawnListener({
      partition: "persist:rt-remote-dial-order",
      mode: "direct",
      credential: () => cred,
      connectHome: createEchoTunnelRecorder("unused").connectHome,
      lookup: async () => resolved,
    });
    const port = await listener.listen();

    // An unreachable IPv6 address ahead of a reachable IPv4 one.
    resolved = [
      { address: "2001:db8::1", family: 6 },
      { address: "203.0.113.30", family: 4 },
    ];
    netState.dialRoutes.set("2001:db8::1", refusedPort);
    netState.dialRoutes.set("203.0.113.30", echo.port);
    const reached = await sendConnectAndExchange(
      port,
      "dual.example.test:443",
      [authHeader(cred)],
      "BOTH",
    );
    expect(reached.head).toBe("HTTP/1.1 200 Connection Established");
    expect(reached.body).toContain("BOTH");
    expect(netState.directDials).toEqual([
      { host: "2001:db8::1", port: 443 },
      { host: "203.0.113.30", port: 443 },
    ]);

    // Every address refused: one 502, after trying each.
    netState.directDials.length = 0;
    resolved = [
      { address: "203.0.113.31", family: 4 },
      { address: "203.0.113.32", family: 4 },
    ];
    netState.dialRoutes.set("203.0.113.31", refusedPort);
    netState.dialRoutes.set("203.0.113.32", refusedPort);
    const none = await sendConnectAndExchange(
      port,
      "down.example.test:443",
      [authHeader(cred)],
      "",
    );
    expect(none.head).toContain("HTTP/1.1 502 Bad Gateway");
    expect(netState.directDials.map((dial) => dial.host)).toEqual([
      "203.0.113.31",
      "203.0.113.32",
    ]);
  });

  it("gives way to the next address when a dial neither connects nor fails within its attempt budget", async () => {
    const echo = await startTcpServer((socket) => {
      socket.on("data", (chunk: Buffer) => {
        socket.end(
          `HTTP/1.1 200 OK\r\nContent-Length: ${chunk.length}\r\nConnection: close\r\n\r\n${chunk.toString("latin1")}`,
        );
      });
    });
    serverClosers.push(echo.close);
    const cred = mintProxyCredential();
    const listener = spawnListener({
      partition: "persist:rt-remote-dial-hang",
      mode: "direct",
      credential: () => cred,
      connectHome: createEchoTunnelRecorder("unused").connectHome,
      lookup: async () => [
        { address: "2001:db8::2", family: 6 },
        { address: "203.0.113.40", family: 4 },
      ],
    });
    const port = await listener.listen();
    netState.dialRoutes.set("2001:db8::2", "hang");
    netState.dialRoutes.set("203.0.113.40", echo.port);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const exchange = sendConnectAndExchange(
      port,
      "slow.example.test:443",
      [authHeader(cred)],
      "LATER",
    );
    await vi.waitFor(() => expect(netState.directDials).toHaveLength(1));
    vi.advanceTimersByTime(DIRECT_DIAL_ATTEMPT_MS);
    vi.useRealTimers();
    const reached = await exchange;
    expect(reached.head).toBe("HTTP/1.1 200 Connection Established");
    expect(reached.body).toContain("LATER");
    expect(netState.directDials.map((dial) => dial.host)).toEqual([
      "2001:db8::2",
      "203.0.113.40",
    ]);
  });

  it("normalizes [::1] to address '::1' and app.localhost to address 'localhost' on the tunnel", async () => {
    const cred = mintProxyCredential();
    const reply =
      "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok";
    const { tunnels, connectHome } = createEchoTunnelRecorder(reply);
    const listener = spawnListener({
      partition: "persist:rt-remote-norm",
      mode: "via-home",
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
      { kind: "loopback", address: "::1", port: 5173 },
      { kind: "loopback", address: "::1", port: 5173 },
      { kind: "loopback", address: "localhost", port: 5173 },
      { kind: "loopback", address: "localhost", port: 5173 },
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
      mode: "via-home",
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
      // The first write returned false, so the accepted socket must still be
      // paused right now, before anything else arrives on it.
      const accepted = netState.acceptedSockets.at(-1);
      if (accepted === undefined) throw new Error("expected accepted socket");
      expect(accepted.isPaused()).toBe(true);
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
});
