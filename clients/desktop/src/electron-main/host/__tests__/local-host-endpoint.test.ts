import { createServer as createHttpServer } from "node:http";
import {
  createServer as createTcpServer,
  type AddressInfo,
  type Server as TcpServer,
  type Socket,
} from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  probeLocalHostEndpoint,
  type LocalHostEndpointQuestion,
} from "../local-host-endpoint";

// Every connection the probe opens goes through `net.createConnection` or, for
// `wss`, `tls.connect`, so counting both is how "no connection was made" is
// proved. The probe still connects for real.
const attempts = vi.hoisted(
  (): {
    count: number;
    // The options each `tls.connect` was given.
    tlsOptions: unknown[];
  } => ({ count: 0, tlsOptions: [] }),
);

vi.mock("node:net", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:net")>();
  return {
    ...actual,
    createConnection: (...args: Parameters<typeof actual.createConnection>) => {
      attempts.count += 1;
      return actual.createConnection(...args);
    },
  };
});

vi.mock("node:tls", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:tls")>();
  return {
    ...actual,
    connect: (...args: Parameters<typeof actual.connect>) => {
      attempts.count += 1;
      attempts.tlsOptions.push(args[0]);
      return actual.connect(...args);
    },
  };
});

const WITHIN = 2_000;
const ANSWER: LocalHostEndpointQuestion = {
  kind: "answer",
  path: "/liveness-path",
};
const UPGRADE: LocalHostEndpointQuestion = { kind: "upgrade" };

interface RawServer {
  readonly url: string;
  readonly connections: () => number;
  /** Each request the probe wrote, as text. */
  readonly requests: string[];
}

const closers: Array<() => void> = [];

beforeEach(() => {
  attempts.count = 0;
  attempts.tlsOptions.length = 0;
});

afterEach(() => {
  for (const close of closers.splice(0)) close();
});

function portOf(server: { address(): AddressInfo | string | null }): number {
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("expected a TCP address");
  }
  return address.port;
}

/**
 * A loopback TCP server that answers each request the probe writes with
 * `reply` (nothing, when `null`), then leaves the connection open, or ends it
 * cleanly when `endsAfterReply`.
 */
async function rawServer(
  reply: string | null,
  endsAfterReply: boolean,
): Promise<RawServer> {
  const sockets = new Set<Socket>();
  const requests: string[] = [];
  let connections = 0;
  const server: TcpServer = createTcpServer((socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on("data", (chunk: Buffer) => {
      requests.push(chunk.toString("utf8"));
      if (reply !== null) socket.write(reply);
      if (endsAfterReply) socket.end();
    });
    socket.on("error", () => undefined);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  closers.push(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return {
    url: `ws://127.0.0.1:${portOf(server)}/rpc`,
    connections: () => connections,
    requests,
  };
}

/** A loopback port nothing listens on. */
async function closedPort(): Promise<number> {
  const server = createTcpServer();
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = portOf(server);
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  return port;
}

/**
 * The probe's answer, or `"pending"` when it has not settled after a second:
 * a probe that never settles fails here instead of hanging the test.
 */
async function settlesWithinASecond(
  probe: Promise<boolean>,
): Promise<boolean | "pending"> {
  let timer: NodeJS.Timeout | undefined;
  const pending = new Promise<"pending">((resolve) => {
    timer = setTimeout(() => resolve("pending"), 1_000);
  });
  try {
    return await Promise.race([probe, pending]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A loopback server that keeps a partial reply coming: `first` on the request,
 * then one more `next` byte every few milliseconds for as long as the peer
 * listens, so the peer is never idle but never gets a complete answer. `closed`
 * settles when the peer closes the connection.
 */
async function drippingServer(
  first: string,
  next: string,
): Promise<{ readonly url: string; readonly closed: Promise<void> }> {
  const closed = Promise.withResolvers<void>();
  const sockets = new Set<Socket>();
  const server: TcpServer = createTcpServer((socket) => {
    sockets.add(socket);
    let dripping: NodeJS.Timeout | undefined;
    socket.once("data", () => {
      socket.write(first);
      dripping = setInterval(() => socket.write(next), 10);
    });
    socket.on("error", () => undefined);
    socket.once("close", () => {
      clearInterval(dripping);
      closed.resolve();
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  closers.push(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return {
    url: `ws://127.0.0.1:${portOf(server)}/rpc`,
    closed: closed.promise,
  };
}

describe("probeLocalHostEndpoint: the loopback guard", () => {
  it.each([
    { hostname: "localhost", why: "a name, which a resolver places" },
    { hostname: "128.0.0.1", why: "just outside 127.0.0.0/8" },
    { hostname: "10.0.0.1", why: "a private network address" },
    { hostname: "0.0.0.0", why: "every interface" },
    { hostname: "example.com", why: "another machine's name" },
    { hostname: "[2001:db8::1]", why: "an IPv6 address that is not ::1" },
    { hostname: "127.0.0.256", why: "an octet over 255" },
  ])(
    "answers false without connecting to $hostname ($why), even with a listener on this port",
    async ({ hostname }) => {
      const server = await rawServer("HTTP/1.1 200 OK\r\n\r\n", false);
      const port = new URL(server.url).port;

      await expect(
        probeLocalHostEndpoint(`ws://${hostname}:${port}/rpc`, ANSWER, WITHIN),
      ).resolves.toBe(false);

      expect(attempts.count).toBe(0);
      expect(server.connections()).toBe(0);
    },
  );

  it.each([
    { hostname: "127.0.0.1", reached: true },
    { hostname: "127.255.255.254", reached: false },
    { hostname: "[::1]", reached: false },
  ])(
    "connects to the loopback address $hostname",
    async ({ hostname, reached }) => {
      const server = await rawServer("HTTP/1.1 200 OK\r\n\r\n", false);
      const port = reached ? new URL(server.url).port : await closedPort();

      const answered = await probeLocalHostEndpoint(
        `ws://${hostname}:${port}/rpc`,
        ANSWER,
        WITHIN,
      );

      // Only the first address is bound by the server; the others show that the
      // guard let the probe try.
      expect(answered).toBe(reached);
      expect(attempts.count).toBe(1);
    },
  );

  it.each([
    {
      case: "a host that is not this computer, for an upgrade",
      url: "ws://10.255.255.1:9/rpc",
      question: UPGRADE,
    },
    {
      case: "a `wss` host that is not this computer",
      url: "wss://10.255.255.1:9/rpc",
      question: ANSWER,
    },
  ])(
    "answers false at once, without connecting, for $case",
    async ({ url, question }) => {
      const startedAt = performance.now();

      await expect(probeLocalHostEndpoint(url, question, WITHIN)).resolves.toBe(
        false,
      );

      expect(attempts.count).toBe(0);
      expect(performance.now() - startedAt).toBeLessThan(500);
    },
  );

  it("answers false without connecting to a listening loopback server over a scheme that is not ws", async () => {
    const server = await rawServer("HTTP/1.1 200 OK\r\n\r\n", false);
    const httpUrl = server.url.replace("ws:", "http:");

    await expect(probeLocalHostEndpoint(httpUrl, ANSWER, WITHIN)).resolves.toBe(
      false,
    );

    expect(attempts.count).toBe(0);
    expect(server.connections()).toBe(0);
  });

  it.each([
    { malformed: "text that is no URL", url: "not a url" },
    { malformed: "a URL with no host", url: "ws://" },
    { malformed: "a URL with port 0", url: "ws://127.0.0.1:0/rpc" },
  ])("answers false without connecting for $malformed", async ({ url }) => {
    await expect(probeLocalHostEndpoint(url, ANSWER, WITHIN)).resolves.toBe(
      false,
    );
    expect(attempts.count).toBe(0);
  });
});

describe("probeLocalHostEndpoint: a peer that closes without a complete answer", () => {
  // The probe's timeout is long here, so only the close can settle it in time.
  it.each([
    { question: "answer", ask: ANSWER },
    { question: "upgrade", ask: UPGRADE },
  ])(
    "settles false at once for the $question question when the peer ends after reading the request",
    async ({ ask }) => {
      const server = await rawServer(null, true);

      await expect(
        settlesWithinASecond(probeLocalHostEndpoint(server.url, ask, 5_000)),
      ).resolves.toBe(false);

      expect(server.connections()).toBe(1);
    },
  );

  it.each([
    {
      question: "answer",
      ask: ANSWER,
      partial: "HTTP/1.1 20",
    },
    {
      question: "upgrade",
      ask: UPGRADE,
      partial:
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n",
    },
  ])(
    "settles false at once for the $question question when the peer sends a partial reply and ends",
    async ({ ask, partial }) => {
      const server = await rawServer(partial, true);

      await expect(
        settlesWithinASecond(probeLocalHostEndpoint(server.url, ask, 5_000)),
      ).resolves.toBe(false);
    },
  );
});

describe("probeLocalHostEndpoint: answer", () => {
  it("is true for an HTTP server's 404 to a HEAD of the path, over one connection", async () => {
    const requests: string[] = [];
    const server = createHttpServer((request, response) => {
      requests.push(`${request.method} ${request.url}`);
      response.writeHead(404).end("Not Found");
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    closers.push(() => {
      server.closeAllConnections();
      server.close();
    });

    await expect(
      probeLocalHostEndpoint(
        `ws://127.0.0.1:${portOf(server)}/rpc`,
        ANSWER,
        WITHIN,
      ),
    ).resolves.toBe(true);

    expect(requests).toEqual(["HEAD /liveness-path"]);
    expect(attempts.count).toBe(1);
  });

  it("is false for a reply that is no HTTP status line", async () => {
    const server = await rawServer("hello there\r\n\r\n", false);

    await expect(
      probeLocalHostEndpoint(server.url, ANSWER, WITHIN),
    ).resolves.toBe(false);
  });

  it("is false once the timeout passes for a server that accepts and never writes", async () => {
    const server = await rawServer(null, false);

    await expect(probeLocalHostEndpoint(server.url, ANSWER, 200)).resolves.toBe(
      false,
    );

    expect(server.connections()).toBe(1);
  });

  it("is false for a port nobody listens on", async () => {
    const port = await closedPort();

    await expect(
      probeLocalHostEndpoint(`ws://127.0.0.1:${port}/rpc`, ANSWER, WITHIN),
    ).resolves.toBe(false);
  });
});

describe("probeLocalHostEndpoint: upgrade", () => {
  const SWITCHING =
    "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n";

  it("is true for a 101 with the upgrade, connection and accept headers, and writes a WebSocket upgrade", async () => {
    const server = await rawServer(
      `${SWITCHING}Sec-WebSocket-Accept: abc=\r\n\r\n`,
      false,
    );

    await expect(
      probeLocalHostEndpoint(server.url, UPGRADE, WITHIN),
    ).resolves.toBe(true);

    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]).toMatch(/^GET \/rpc HTTP\/1\.1\r\n/);
    expect(server.requests[0]).toContain("Upgrade: websocket\r\n");
    expect(server.requests[0]).toContain("Sec-WebSocket-Key: ");
  });

  it.each([
    {
      reply: "a 101 with no accept header",
      response: `${SWITCHING}\r\n`,
    },
    {
      reply: "a 101 with an empty accept header",
      response: `${SWITCHING}Sec-WebSocket-Accept:\r\n\r\n`,
    },
    {
      reply: "a 101 whose connection header is not an upgrade",
      response:
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: close\r\nSec-WebSocket-Accept: abc=\r\n\r\n",
    },
    {
      reply: "a plain 200",
      response: "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n",
    },
  ])("is false for $reply", async ({ response }) => {
    const server = await rawServer(response, false);

    await expect(
      probeLocalHostEndpoint(server.url, UPGRADE, WITHIN),
    ).resolves.toBe(false);
  });
});

describe("probeLocalHostEndpoint: one deadline for the whole probe", () => {
  // The probe's timeout is short and the peer is never idle for it, so only a
  // deadline that does not restart on each chunk can settle the probe in time.
  it.each([
    { question: "answer", ask: ANSWER, first: "HTTP/1.1 20", next: "0" },
    {
      question: "upgrade",
      ask: UPGRADE,
      first: "HTTP/1.1 101 Switching Protocols\r\n",
      next: "X-Pad: 1\r\n",
    },
  ])(
    "settles false for the $question question when a partial reply keeps arriving, and closes the connection",
    async ({ ask, first, next }) => {
      const server = await drippingServer(first, next);

      await expect(
        settlesWithinASecond(probeLocalHostEndpoint(server.url, ask, 150)),
      ).resolves.toBe(false);

      await server.closed;
    },
  );
});

describe("probeLocalHostEndpoint: a wss endpoint", () => {
  // A plain TCP peer that ends the connection on the first bytes it gets stands
  // for a handshake that cannot complete. No certificate or key is involved.
  it.each([
    { question: "answer", ask: ANSWER },
    { question: "upgrade", ask: UPGRADE },
  ])(
    "verifies the certificate for the $question question, and answers false when the handshake fails",
    async ({ ask }) => {
      const server = await rawServer(null, true);
      const wssUrl = server.url.replace("ws:", "wss:");

      await expect(
        settlesWithinASecond(probeLocalHostEndpoint(wssUrl, ask, 5_000)),
      ).resolves.toBe(false);

      expect(attempts.tlsOptions).toEqual([
        expect.objectContaining({ rejectUnauthorized: true }),
      ]);
    },
  );
});
