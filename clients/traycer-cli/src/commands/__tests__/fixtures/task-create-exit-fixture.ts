import { createServer, connect, type Socket } from "node:net";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { z } from "zod";
import { FakeRelayHost } from "../../../../../../clients/shared/host-transport/remote/__tests__/fake-relay-host";
import { hostRpcRegistry } from "../../../../../../protocol/src/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "../../../../../../protocol/src/host/released-floor";
import {
  SERVES_EVERY_INSTALLED_MAJOR,
  splitConnectionManifest,
} from "../../../../../../protocol/src/framework/capability-manifest";
import type { StreamWebSocketLike } from "../../../../../../protocol/src/host-transport/stream-websocket";

interface FixtureSocketData {
  relay: boolean;
  socket: StreamWebSocketLike | null;
}

interface FixtureWebSocket {
  readonly data: FixtureSocketData;
  send(data: string | Uint8Array): void;
  close(code: number | undefined, reason: string | undefined): void;
}

interface FixtureServer {
  readonly port: number;
  upgrade(
    request: Request,
    options: { readonly data: FixtureSocketData },
  ): boolean;
  stop(force: boolean): void;
}

declare const Bun: {
  serve(options: {
    readonly hostname: string;
    readonly port: number;
    readonly fetch: (
      request: Request,
      server: FixtureServer,
    ) => Response | undefined | Promise<Response | undefined>;
    readonly websocket: {
      readonly open: (socket: FixtureWebSocket) => void;
      readonly close: (socket: FixtureWebSocket) => void;
      readonly message: (
        socket: FixtureWebSocket,
        message: string | Uint8Array | ArrayBuffer,
      ) => void;
    };
  }): FixtureServer;
};

const recordSchema = z.record(z.string(), z.unknown());

const mode = process.argv[2];
if (
  !mode ||
  ![
    "remote-no-close",
    "remote-ping",
    "remote-connect",
    "remote-connect-stall",
    "local-no-close",
    "local-rejected-upgrade",
    "remote-incompatible",
  ].includes(mode)
) {
  throw new Error(`unsupported fixture mode: ${mode ?? "<missing>"}`);
}

const bundlePath = process.env.TRAYCER_TEST_CLI_BUNDLE;
const nodeBinary = process.env.TRAYCER_TEST_NODE;
if (!bundlePath || !nodeBinary)
  throw new Error("test bundle and Node runtime are required");
const root = await mkdtemp(join(tmpdir(), "traycer-exit-test-"));
const hostId = "55555555-5555-4555-8555-000000000001";
const userId = "synthetic-user";
const timestamp = "2024-01-01T00:00:00.000Z";
const date = new Date(timestamp);
const relay = new FakeRelayHost();
const manifests = splitConnectionManifest(
  hostRpcRegistry,
  RELEASED_FLOOR_METHOD_NAMES,
  SERVES_EVERY_INSTALLED_MAJOR,
);
relay.floorRpcManifest = manifests.manifest;
relay.optionalRpcManifest = manifests.optionalManifest;
if (mode === "remote-incompatible") {
  relay.floorRpcManifest["agent.listHarnessModels"] = { major: 2, minor: 2 };
  relay.optionalRpcManifest["agent.listHarnessModels"] = { major: 2, minor: 2 };
}
relay.unaryResponseFor = ({ method }) => ({
  result:
    {
      "providers.list": { providers: [] },
      "agent.listHarnessModels": {
        harnessId: "codex",
        profileId: null,
        models: [],
        defaultModel: "model",
      },
      "epic.create": { roomInfo: null, task: null, initialTurnStarted: false },
    }[method] ?? {},
  error: null,
});

const host = {
  hostId,
  displayName: "local-test",
  platform: "Linux",
  kind: "personal",
  publicKey: Buffer.from(relay.hostStaticPublicKey).toString("hex"),
  createdAt: timestamp,
  status: {
    connectivity: "connectable",
    viewerReachability: "unknown",
    clientCloud: "ok",
    updateState: "current",
    appVersion: "1.4.2",
    lastSeenAt: timestamp,
  },
  updatePolicy: "manual",
};
const userData = {
  user: {
    id: userId,
    name: "Synthetic User",
    providerId: "synthetic-provider",
    providerHandle: "synthetic-user",
    providerType: "GITHUB",
    email: "synthetic@example.com",
    avatarUrl: null,
    activatedAt: null,
    createdAt: date,
    updatedAt: date,
    lastSeenAt: date,
    privacyMode: false,
    isLearningEnabled: true,
  },
  userSubscription: {
    id: "synthetic-subscription",
    userID: userId,
    orgID: null,
    teamID: null,
    customerId: "synthetic-customer",
    createdAt: date,
    updatedAt: date,
    subscriptionExpiry: null,
    trialEndsAt: null,
    subscriptionStatus: "FREE",
    hasPaymentMethod: false,
    isInTrial: false,
    rechargeRateSeconds: 0,
  },
  teamSubscriptions: [],
  payAsYouGoUsage: { allowPayAsYouGo: false },
};

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request, serverHandle) {
    const url = new URL(request.url);
    if (
      (url.pathname === "/rpc" || url.pathname === "/attach") &&
      serverHandle.upgrade(request, {
        data: { relay: url.pathname === "/attach", socket: null },
      })
    )
      return;
    if (url.pathname.includes("/user")) {
      return Response.json(userData, {
        headers: { "x-traycer-user-record-version": "2.0" },
      });
    }
    if (url.pathname === "/api/v3/hosts")
      return Response.json({ hosts: [host] });
    if (url.pathname.endsWith("/attach-grant")) {
      return Response.json({
        grant: "synthetic-grant",
        role: "client",
        expires_in: 120,
        session_grant: "synthetic-host",
        session_grant_expires_in: 120,
      });
    }
    return Response.json({}, { status: 404 });
  },
  websocket: {
    open(socket) {
      if (!socket.data.relay) return;
      const relaySocket = relay.factory.create(
        "wss://fake.invalid/attach",
        "interactive",
      );
      socket.data.socket = relaySocket;
      relaySocket.onmessage = (event) =>
        socket.send(
          event.type === "text" ? event.data : new Uint8Array(event.data),
        );
      relaySocket.onclose = () => socket.close(1000, "closed");
    },
    close(socket) {
      socket.data.socket?.close(1000, "closed");
    },
    message(socket, message) {
      if (socket.data.relay) {
        if (socket.data.socket === null)
          throw new Error("relay socket was not opened");
        socket.data.socket.send(
          typeof message === "string" ? message : new Uint8Array(message),
        );
        return;
      }
      const frame = recordSchema.parse(JSON.parse(String(message)));
      if (frame.kind === "open") {
        const manifest = recordSchema.parse(frame.manifest);
        const optionalManifest = recordSchema.parse(frame.optionalManifest);
        if (mode === "remote-incompatible") {
          manifest["agent.listHarnessModels"] = { major: 2, minor: 2 };
          optionalManifest["agent.listHarnessModels"] = {
            major: 2,
            minor: 2,
          };
        }
        socket.send(
          JSON.stringify({
            kind: "openAck",
            manifest,
            optionalManifest,
          }),
        );
      }
      if (frame.kind === "request") {
        const results: Record<string, unknown> = {
          "providers.list": { providers: [] },
          "agent.listHarnessModels": {
            harnessId: "codex",
            profileId: null,
            models: [],
            defaultModel: "model",
          },
          "epic.create": {
            roomInfo: null,
            task: null,
            initialTurnStarted: false,
          },
        };
        const method =
          typeof frame.method === "string" ? frame.method : "unknown";
        socket.send(
          JSON.stringify({
            kind: "response",
            requestId: frame.requestId,
            method,
            schemaVersion: frame.schemaVersion,
            result: results[method] ?? {},
            error: null,
          }),
        );
      }
    },
  },
});

const credentialDir = join(root, ".traycer/cli/dev");
await mkdir(credentialDir, { recursive: true });
await writeFile(
  join(credentialDir, "credentials"),
  JSON.stringify({
    token: "synthetic-token",
    refreshToken: "synthetic-refresh",
    savedAt: timestamp,
    user: {
      id: userId,
      email: "synthetic@example.com",
      name: "Synthetic User",
    },
  }),
);
await writeFile(
  join(credentialDir, "host-tokens"),
  JSON.stringify({
    version: 1,
    users: {
      [userId]: {
        [hostId]: {
          token: "synthetic-host-token",
          expiresAt: Date.now() + 3_600_000,
        },
      },
    },
  }),
);

const sockets = new Set<Socket>();
const proxy = createServer((client) => {
  sockets.add(client);
  const upstream = connect(server.port, "127.0.0.1");
  sockets.add(upstream);
  let closeWasSuppressed = false;
  let proxyTunnel = false;
  let connectHeadersWithheld = false;
  let rejectedUpgrade = false;
  let upstreamHandshaking = true;
  let responseHeader = Buffer.alloc(0);
  let handshaking = true;
  let buffered = Buffer.alloc(0);
  let ticker: NodeJS.Timeout | undefined;
  upstream.on("data", (data) => {
    if (!upstreamHandshaking) {
      client.write(data);
      return;
    }
    const chunk = typeof data === "string" ? Buffer.from(data) : data;
    responseHeader = Buffer.concat([responseHeader, chunk]);
    const headerEnd = responseHeader.indexOf("\r\n\r\n");
    if (headerEnd < 0) return;
    const headers = responseHeader
      .subarray(0, headerEnd + 4)
      .toString("latin1");
    upstreamHandshaking = false;
    let response = responseHeader;
    if (
      mode === "local-rejected-upgrade" &&
      /^HTTP\/1\.1 101\b/.test(headers)
    ) {
      rejectedUpgrade = /\r\nsec-websocket-accept:/i.test(headers);
      if (rejectedUpgrade) console.error("PROXY_MUTATED_101_ACCEPT_VALUE");
      response = Buffer.from(
        responseHeader
          .toString("latin1")
          .replace(/(\r\nsec-websocket-accept:)\s*[^\r\n]+/i, "$1 invalid"),
        "latin1",
      );
    }
    client.write(response);
  });
  upstream.on("error", () => undefined);
  client.on("error", () => undefined);
  client.on("close", () => {
    if (ticker) clearInterval(ticker);
    if (rejectedUpgrade && !upstream.destroyed)
      console.error("PROXY_REJECTED_UPGRADE_CLIENT_TCP_CLOSED_PEER_OPEN");
    if (proxyTunnel && closeWasSuppressed && !upstream.destroyed)
      console.error("PROXY_CONNECT_CLIENT_TCP_CLOSED_PEER_OPEN");
    if (connectHeadersWithheld && !upstream.destroyed)
      console.error("PROXY_CONNECT_STALL_CLIENT_TCP_CLOSED_PEER_OPEN");
    if (closeWasSuppressed && !upstream.destroyed)
      console.error("PROXY_CLIENT_TCP_CLOSED_PEER_OPEN");
    upstream.destroy();
  });
  upstream.on("close", () => client.destroy());
  client.on("data", (data) => {
    const chunk = typeof data === "string" ? Buffer.from(data) : data;
    buffered = Buffer.concat([buffered, chunk]);
    if (handshaking) {
      while (handshaking) {
        const headerEnd = buffered.indexOf("\r\n\r\n");
        if (headerEnd < 0) return;
        const header = buffered.subarray(0, headerEnd + 4);
        buffered = buffered.subarray(headerEnd + 4);
        if (header.toString("latin1").startsWith("CONNECT ")) {
          proxyTunnel = true;
          if (mode === "remote-connect-stall") {
            connectHeadersWithheld = true;
            console.error("PROXY_CONNECT_HEADERS_WITHHELD");
            return;
          }
          client.write(
            "HTTP/1.1 200 Connection Established\r\nProxy-Agent: synthetic-fixture\r\n\r\n",
          );
          console.error("PROXY_HTTP_CONNECT_TUNNEL_ESTABLISHED");
        } else {
          upstream.write(header);
          handshaking = false;
        }
      }
    }
    while (buffered.length >= 2) {
      const opcode = buffered[0] & 15;
      let payloadLength = buffered[1] & 127;
      let offset = 2;
      if (payloadLength === 126) {
        if (buffered.length < 4) return;
        payloadLength = buffered.readUInt16BE(2);
        offset = 4;
      } else if (payloadLength === 127) {
        if (buffered.length < 10) return;
        payloadLength = Number(buffered.readBigUInt64BE(2));
        offset = 10;
      }
      if (buffered[1] & 128) offset += 4;
      const frameEnd = offset + payloadLength;
      if (buffered.length < frameEnd) return;
      const frame = buffered.subarray(0, frameEnd);
      buffered = buffered.subarray(frameEnd);
      if (opcode === 8) {
        closeWasSuppressed = true;
        if (mode === "remote-ping" || mode === "remote-connect")
          ticker = setInterval(() => client.write(Buffer.from([0x89, 0])), 250);
      } else {
        upstream.write(frame);
      }
    }
  });
});
await new Promise<void>((resolveListen) =>
  proxy.listen({ port: 0, host: "127.0.0.1" }, resolveListen),
);
const proxyAddress = proxy.address();
if (proxyAddress === null || typeof proxyAddress === "string")
  throw new Error("TCP proxy has no port");
const proxyPort = proxyAddress.port;
const localHost = mode.startsWith("local");
const hostDir = join(root, ".traycer/host/dev");
await mkdir(hostDir, { recursive: true });
await writeFile(
  join(hostDir, "pid.json"),
  JSON.stringify({
    pid: process.pid,
    hostId: localHost ? hostId : "different-local-host",
    version: "1.0",
    websocketUrl: `ws://127.0.0.1:${localHost ? proxyPort : server.port}/rpc`,
    startedAt: timestamp,
  }),
);

const baseUrl = `http://127.0.0.1:${server.port}`;
const environment = {
  HOME: root,
  USERPROFILE: root,
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  SystemRoot: process.env.SystemRoot,
  TRAYCER_DEV_AUTHN_BASE_URL: baseUrl,
  TRAYCER_DEV_SERVER_BASE_URL: baseUrl,
  TRAYCER_DEV_CLOUD_UI_BASE_URL: baseUrl,
  TRAYCER_DEV_RELAY_BASE_URL:
    mode === "remote-connect" || mode === "remote-connect-stall"
      ? `ws://localhost:${server.port}/attach`
      : `ws://127.0.0.1:${proxyPort}/attach`,
  ...(mode === "remote-connect" ||
  mode === "remote-connect-stall" ||
  mode === "local-no-close"
    ? {
        HTTP_PROXY: `http://127.0.0.1:${proxyPort}`,
        http_proxy: `http://127.0.0.1:${proxyPort}`,
        HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`,
        https_proxy: `http://127.0.0.1:${proxyPort}`,
        NO_PROXY: "127.0.0.1",
        no_proxy: "127.0.0.1",
      }
    : {}),
};
const args = [
  "task",
  "create",
  "--host",
  hostId,
  "--harness",
  "codex",
  "--message",
  "synthetic task",
  "--json",
  "--no-progress",
];
const child = spawn(nodeBinary, [bundlePath, ...args], {
  env: environment,
  stdio: ["ignore", "pipe", "pipe"],
});
const childSafetyTimer = setTimeout(
  () => child.kill("SIGKILL"),
  mode === "remote-connect-stall" ? 55_000 : 12_000,
);
childSafetyTimer.unref();
process.once("SIGTERM", () => {
  child.kill("SIGTERM");
  const forceChildStop = setTimeout(() => child.kill("SIGKILL"), 1_000);
  child.once("close", () => clearTimeout(forceChildStop));
});
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);
await new Promise<void>((resolveClose) =>
  child.once("close", (code) => {
    clearTimeout(childSafetyTimer);
    console.error(`CHILD_EXIT ${code ?? 1}`);
    process.exitCode = code ?? 1;
    resolveClose();
  }),
);
for (const socket of sockets) socket.destroy();
proxy.close();
server.stop(true);
await rm(root, { recursive: true, force: true });
