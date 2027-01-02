import { directory } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { scopedBytes } from "@traycer/protocol/environment/__tests__/environment-operations-fixtures";
import {
  taskCreateSchema,
  spendSummarySchema,
} from "@traycer/protocol/environment/operation-codecs";
import { targetedOperationSchema } from "@traycer/protocol/environment/multi-environment";
import { createServer, connect, type Socket } from "node:net";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { z } from "zod";
import { FakeRelayHost } from "../../../../../../clients/shared/host-transport/remote/__tests__/fake-relay-host";
import { hostRpcRegistry } from "../../../../../../protocol/src/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "../../../../../../protocol/src/host/released-floor";
import {
  acquireCredentialsLock,
  type AcquireCredentialsLockResult,
} from "../../../../../../protocol/src/config/credentials-lock";
import type { FatalErrorDetails } from "../../../../../../protocol/src/framework/index";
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
    "remote-scoped-denied",
    "remote-ping",
    "remote-connect",
    "remote-connect-stall",
    "remote-https-proxy-tls-stall",
    "remote-row-confirmation-lock",
    "local-no-close",
    "local-proxy-only",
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
const scoped = mode === "remote-scoped-denied";
const relay = new FakeRelayHost();
const releasedHostRefusal: FatalErrorDetails = {
  code: "UNAUTHORIZED",
  reason: "released-host-token-refusal",
  incompatibleMethods: null,
  upgradeGuidance: null,
};
if (mode === "remote-row-confirmation-lock") {
  relay.decideOpen = (_bearer, openIndex) => {
    console.error(`RELAY_OPEN_INDEX ${openIndex}`);
    if (openIndex === 0) {
      console.error("RELEASED_HOST_TOKEN_REFUSED");
      return { kind: "fatal", details: releasedHostRefusal };
    }
    return { kind: "ack" };
  };
}
const manifests = splitConnectionManifest(
  hostRpcRegistry,
  RELEASED_FLOOR_METHOD_NAMES,
  SERVES_EVERY_INSTALLED_MAJOR,
);
relay.floorRpcManifest = manifests.manifest;
relay.optionalRpcManifest = manifests.optionalManifest;
if (mode === "remote-incompatible") {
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
      "epic.create": scoped
        ? {
            roomInfo: null,
            task: null,
            initialTurnStarted: false,
            intent: {
              intentId: "intent",
              epicId: "task",
              chatId: "chat",
              messageId: "message",
              revision: 1,
              step: {
                kind: "task-refused",
                code: "denied",
                message: "task-refused denied",
                remedy: null,
                reportable: false,
                draftRecovery: null,
              },
            },
          }
        : { roomInfo: null, task: null, initialTurnStarted: false },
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
  ...(mode === "remote-row-confirmation-lock"
    ? { owner: { kind: "user", id: userId } }
    : {}),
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

const create = taskCreateSchema.parse(JSON.parse(scopedBytes.create));
const execution = { ...create.execution, hostId };
const target = create.operation.target;
const production = {
  ...directory.authorized[0],
  ...target,
  name: "Production",
  orderKey: "b",
  isDefault: false,
  role: "editor",
  capabilities: ["read", "createWork", "useComputer"],
};
const team = {
  id: "team",
  slug: "acme",
  privacyMode: false,
  avatarUrl: null,
  createdAt: date,
  updatedAt: date,
};
const scopedUser = {
  ...userData,
  actingAs: null,
  teamSubscriptions: [
    {
      ...userData.userSubscription,
      teamID: team.id,
      team,
      bundleSummary: { bundleTotal: 0, bundleRemaining: 0, bundleConsumed: 0 },
      totalPlanCredits: 0,
      hasActiveBundle: false,
    },
  ],
  environments: {
    personal: null,
    teams: [
      { teamId: team.id, environmentId: directory.authorized[0].environmentId },
    ],
    directory: {
      nextCursor: null,
      owners: [
        { ...directory.owners[0], directoryRevision: target.directoryRevision },
      ],
      authorized: [
        {
          ...directory.authorized[0],
          directoryRevision: target.directoryRevision,
        },
        production,
      ],
    },
  },
};

let hostDirectoryReads = 0;
let attachGrantRequests = 0;
const credentialsLockPath = join(root, ".traycer/cli/dev/credentials.lock");
const heldCredentialsLock: { value: AcquireCredentialsLockResult | null } = {
  value: null,
};
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request, serverHandle) {
    const url = new URL(request.url);
    if (mode === "remote-row-confirmation-lock")
      console.error(`SYNTHETIC_HTTP ${request.method} ${url.pathname}`);
    if (
      (url.pathname === "/rpc" || url.pathname === "/attach") &&
      serverHandle.upgrade(request, {
        data: { relay: url.pathname === "/attach", socket: null },
      })
    )
      return;
    if (scoped) {
      if (url.pathname.includes("/user"))
        return Response.json(scopedUser, {
          headers: {
            "x-traycer-user-record-version": "3.1",
            "x-traycer-scoped-methods":
              "scoped.directory.list@1.0, scoped.host.directory@1.0",
          },
        });
      if (url.pathname === "/api/v3/hosts")
        return Response.json({
          hosts: [
            { ...host, owner: { kind: "team", id: team.id, name: team.slug } },
          ],
        });
      if (url.pathname === "/api/v3/hosts/placements")
        return Response.json({ bindings: [execution] });
      if (url.pathname === "/api/scoped-methods")
        return new Response(null, {
          status: 204,
          headers: {
            "x-traycer-scoped-methods":
              "scoped.work.createTarget@1.0, scoped.epic.create@1.0",
          },
        });
      if (
        url.pathname ===
        "/api/environments/" + target.environmentId + "/send-preview"
      ) {
        const { operation } = z
          .object({ operation: targetedOperationSchema })
          .parse(await request.json());
        const { spend } = spendSummarySchema.parse(
          JSON.parse(scopedBytes.billing),
        );
        return Response.json({
          operation,
          selected: target,
          implied: target,
          execution,
          hostName: host.displayName,
          location: team.slug,
          audience: production.audience,
          readerCount: 5,
          readers: "5 readers",
          payerId: create.payerId,
          payerName: team.slug,
          quote: null,
          totals: { ...spend, limit: null },
          remaining: null,
          expiresAtMs: Date.now() + 60_000,
          confirmationRef: create.confirmationRef,
        });
      }
    }
    if (url.pathname.includes("/user")) {
      return Response.json(userData, {
        headers: { "x-traycer-user-record-version": "2.0" },
      });
    }
    if (url.pathname === "/api/v3/hosts") {
      hostDirectoryReads += 1;
      if (mode === "remote-row-confirmation-lock")
        console.error(`HOST_DIRECTORY_READ ${hostDirectoryReads}`);
      if (mode === "remote-row-confirmation-lock" && hostDirectoryReads === 2) {
        heldCredentialsLock.value = await acquireCredentialsLock({
          lockPath: credentialsLockPath,
          reason: "synthetic-process-test-holder",
          waitMs: 0,
          pollIntervalMs: 25,
          signal: null,
        });
        if (!heldCredentialsLock.value.acquired)
          throw new Error("could not acquire synthetic credentials lock");
        console.error("RELEASED_ROW_CONFIRMATION_401");
        return Response.json(
          { error: "synthetic expired directory token" },
          { status: 401 },
        );
      }
      return Response.json({ hosts: [host] });
    }
    if (url.pathname.endsWith("/attach-grant")) {
      attachGrantRequests += 1;
      if (
        mode === "remote-row-confirmation-lock" &&
        attachGrantRequests === 2
      ) {
        console.error("SECOND_ATTACH_GRANT_TERMINAL_REFUSAL");
        return Response.json(
          { code: "team_membership_required" },
          { status: 403 },
        );
      }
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
const clients: Socket[] = [];
const clientCloseEvents: Promise<void>[] = [];
let childClosed = false;
const proxy = createServer((client) => {
  console.error("PROXY_TCP_ACCEPTED");
  clients.push(client);
  let resolveClientClose: () => void = () => undefined;
  clientCloseEvents.push(
    new Promise<void>((resolve) => {
      resolveClientClose = resolve;
    }),
  );
  sockets.add(client);
  if (mode === "remote-https-proxy-tls-stall") {
    console.error("PROXY_TLS_HANDSHAKE_STALLED");
    client.once("data", () => console.error("PROXY_TLS_CLIENT_HELLO_RECEIVED"));
    client.on("error", () => undefined);
    client.on("close", () => {
      if (!childClosed)
        console.error("PROXY_TLS_CONNECTOR_SOCKET_CLOSED_PROXY_OPEN");
      resolveClientClose();
    });
    return;
  }
  const upstream = connect(server.port, "127.0.0.1");
  sockets.add(upstream);
  let closeWasSuppressed = false;
  let proxyTunnel = false;
  let connectHeadersWithheld = false;
  let rejectedUpgrade = false;
  let plainHttpProxy = false;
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
    resolveClientClose();
  });
  upstream.on("close", () => client.destroy());
  client.on("data", (data) => {
    if (plainHttpProxy) {
      upstream.write(data);
      return;
    }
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
          console.error(
            `PROXY_CONNECT_AUTHORITY ${header.toString("latin1").split(" ")[1] ?? "unknown"}`,
          );
          if (mode === "remote-connect-stall") {
            connectHeadersWithheld = true;
            console.error("PROXY_CONNECT_HEADERS_WITHHELD");
            return;
          }
          client.write(
            "HTTP/1.1 200 Connection Established\r\nProxy-Agent: synthetic-fixture\r\n\r\n",
          );
          console.error("PROXY_HTTP_CONNECT_TUNNEL_ESTABLISHED");
        } else if (proxyTunnel) {
          const headerText = header.toString("latin1");
          const firstLineEnd = headerText.indexOf("\r\n");
          const requestLine = headerText.slice(0, firstLineEnd);
          const parsedLine =
            /^(\S+)\s+(https?:\/\/[^/]+)?(\/[^\s]*)\s+(HTTP\/1\.[01])$/i.exec(
              requestLine,
            );
          if (parsedLine?.[1] === undefined || parsedLine[3] === undefined)
            throw new Error(`invalid tunneled proxy request: ${requestLine}`);
          if (/\r\nupgrade:\s*websocket\r\n/i.test(headerText)) {
            if (parsedLine[1] === "GET" && parsedLine[3] === "/rpc")
              console.error("PROXY_TUNNELED_RPC_UPGRADE");
            upstream.write(header);
            handshaking = false;
          } else {
            console.error(
              `PROXY_TUNNELED_HTTP_REQUEST ${parsedLine[1]} ${parsedLine[3]}`,
            );
            upstream.write(
              `${parsedLine[1]} ${parsedLine[3]} ${parsedLine[4]}\r\n${headerText.slice(firstLineEnd + 2)}`,
            );
            plainHttpProxy = true;
            if (buffered.length > 0) upstream.write(buffered);
            buffered = Buffer.alloc(0);
            handshaking = false;
          }
        } else if (
          /\r\nupgrade:\s*websocket\r\n/i.test(header.toString("latin1"))
        ) {
          const requestLine =
            header.toString("latin1").split("\r\n", 1)[0] ?? "";
          if (/^GET \/rpc\s+HTTP\/1\.[01]$/i.test(requestLine))
            console.error("PROXY_TUNNELED_RPC_UPGRADE");
          upstream.write(header);
          handshaking = false;
        } else {
          const headerText = header.toString("latin1");
          const firstLineEnd = headerText.indexOf("\r\n");
          const requestLine = headerText.slice(0, firstLineEnd);
          const parsedLine =
            /^(\S+)\s+(https?:\/\/[^/]+)?(\/[^\s]*)\s+(HTTP\/1\.[01])$/i.exec(
              requestLine,
            );
          if (parsedLine?.[1] === undefined || parsedLine[3] === undefined)
            throw new Error(`invalid synthetic proxy request: ${requestLine}`);
          upstream.write(
            `${parsedLine[1]} ${parsedLine[3]} ${parsedLine[4]}\r\n${headerText.slice(firstLineEnd + 2)}`,
          );
          plainHttpProxy = true;
          console.error(
            `PROXY_HTTP_REQUEST_FORWARDED ${parsedLine[1]} ${parsedLine[3]}`,
          );
          if (buffered.length > 0) upstream.write(buffered);
          buffered = Buffer.alloc(0);
          handshaking = false;
          return;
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
    websocketUrl: `ws://127.0.0.1:${localHost && mode !== "local-proxy-only" ? proxyPort : server.port}/rpc`,
    startedAt: timestamp,
  }),
);

const baseUrl = `http://127.0.0.1:${server.port}`;
const environment = {
  HOME: root, // home-use HOME child task creation CLI
  USERPROFILE: root, // home-use USERPROFILE child task creation CLI
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  SystemRoot: process.env.SystemRoot,
  TRAYCER_DEV_AUTHN_BASE_URL: baseUrl,
  TRAYCER_DEV_SERVER_BASE_URL: baseUrl,
  TRAYCER_DEV_CLOUD_UI_BASE_URL: baseUrl,
  TRAYCER_DEV_RELAY_BASE_URL:
    mode === "remote-row-confirmation-lock"
      ? `ws://127.0.0.1:${server.port}/attach`
      : mode === "remote-connect" || mode === "remote-connect-stall"
        ? `ws://localhost:${server.port}/attach`
        : mode === "remote-https-proxy-tls-stall" ||
            mode === "remote-row-confirmation-lock"
          ? `ws://localhost:${server.port}/attach`
          : `ws://127.0.0.1:${proxyPort}/attach`,
  ...(mode === "remote-connect" ||
  mode === "remote-connect-stall" ||
  mode === "remote-https-proxy-tls-stall" ||
  mode === "local-no-close" ||
  mode === "local-proxy-only"
    ? {
        HTTP_PROXY:
          mode === "remote-https-proxy-tls-stall"
            ? `https://127.0.0.1:${proxyPort}`
            : `http://127.0.0.1:${proxyPort}`,
        http_proxy:
          mode === "remote-https-proxy-tls-stall"
            ? `https://127.0.0.1:${proxyPort}`
            : `http://127.0.0.1:${proxyPort}`,
        HTTPS_PROXY:
          mode === "remote-https-proxy-tls-stall"
            ? `https://127.0.0.1:${proxyPort}`
            : `http://127.0.0.1:${proxyPort}`,
        https_proxy:
          mode === "remote-https-proxy-tls-stall"
            ? `https://127.0.0.1:${proxyPort}`
            : `http://127.0.0.1:${proxyPort}`,
        ...(mode === "local-proxy-only"
          ? {}
          : { NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" }),
      }
    : {}),
};
const args = [
  "task",
  "create",
  ...(scoped
    ? [
        "--environment",
        "acme / Production",
        "--idempotency-key",
        "scoped-request",
      ]
    : []),
  "--host",
  hostId,
  "--harness",
  "codex",
  "--message",
  "synthetic task",
  "--json",
  "--no-progress",
];
const child = spawn(
  scoped ? "bun" : nodeBinary,
  [
    scoped
      ? join(dirname(fileURLToPath(import.meta.url)), "../../../index.ts")
      : bundlePath,
    ...args,
  ],
  {
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  },
);
const childSafetyTimer = setTimeout(
  () => child.kill("SIGKILL"),
  mode === "remote-connect-stall" ||
    mode === "remote-https-proxy-tls-stall" ||
    mode === "remote-row-confirmation-lock"
    ? 55_000
    : 12_000,
);
childSafetyTimer.unref();
let forceChildStop: NodeJS.Timeout | undefined;
const terminateChild = (): void => {
  if (childClosed) return;
  child.kill("SIGTERM");
  forceChildStop = setTimeout(() => child.kill("SIGKILL"), 1_000);
};
process.stdin.on("end", terminateChild);
process.stdin.on("error", terminateChild);
process.once("SIGTERM", terminateChild);
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);
await new Promise<void>((resolveClose) => {
  child.once("error", (error) => {
    console.error(`CHILD_ERROR ${error.message}`);
    terminateChild();
  });
  child.once("close", (code) => {
    childClosed = true;
    clearTimeout(childSafetyTimer);
    if (forceChildStop !== undefined) clearTimeout(forceChildStop);
    console.error(`CHILD_EXIT ${code ?? 1}`);
    process.exitCode = code ?? 1;
    resolveClose();
  });
});
const lockAtExit = heldCredentialsLock.value;
if (lockAtExit !== null && lockAtExit.acquired) {
  const remaining = await readFile(credentialsLockPath, "utf8");
  if (!remaining.includes(lockAtExit.handle.nonce))
    throw new Error("the synthetic credentials lock was not held at CLI exit");
  console.error("CREDENTIALS_LOCK_STILL_HELD_AT_CLI_EXIT");
  await lockAtExit.handle.release();
}
for (const client of clients) client.destroy();
await Promise.all(clientCloseEvents);
for (const socket of sockets) socket.destroy();
proxy.close();
server.stop(true);
await rm(root, { recursive: true, force: true });
