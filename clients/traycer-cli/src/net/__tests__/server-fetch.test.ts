import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { once } from "node:events";
import {
  createServer as createProxy,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
  type Server as HttpServer,
} from "node:http";
import {
  type AgentOptions,
  createServer as createOrigin,
  type Server as HttpsServer,
} from "node:https";
import { connect } from "node:net";
import { gzipSync } from "node:zlib";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import {
  Agent,
  EnvHttpProxyAgent,
  getGlobalDispatcher,
  setGlobalDispatcher,
} from "undici";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { EnvironmentTransportRequest } from "@traycer-clients/shared/environment/environment-cloud";
import { SANDBOX_CONTROL_FETCH_TIMEOUT_MS } from "@traycer-clients/shared/host-client/sandbox-control";

const savedDispatcher = getGlobalDispatcher();
const savedCAs = getCACertificates("default");
const servers: (HttpServer | HttpsServer)[] = [];
const tunnels: Array<() => void> = [];
const tunnelsClosed: Array<Promise<void>> = [];
let handle: (req: IncomingMessage, res: ServerResponse) => void;
const originRequests: IncomingHttpHeaders[] = [];
const connectRequests: IncomingHttpHeaders[] = [];
let originUrl: string;
let proxyUrl: string;

async function listen(server: HttpServer | HttpsServer): Promise<number> {
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("Expected a TCP listener");
  return address.port;
}

beforeEach(async () => {
  // A throwaway key and certificate on stdout only. Keep normal TLS verification.
  const key = execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      "-",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  const cert = new X509Certificate(key).toString();
  setDefaultCACertificates([...savedCAs, cert]);
  handle = (_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ environments: [], sandboxes: [] }));
  };
  const origin = createOrigin({ key, cert }, (req, res) => {
    originRequests.push(req.headers);
    handle(req, res);
  });
  const port = await listen(origin);
  originUrl = `https://127.0.0.1:${port}`;

  const proxy = createProxy();
  proxy.on("connect", (req, client, head) => {
    connectRequests.push(req.headers);
    const upstream = connect(port, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    const end = (): void => {
      upstream.destroy();
      client.destroy();
    };
    tunnels.push(end);
    tunnelsClosed.push(
      new Promise((resolve) => client.once("close", () => resolve())),
    );
    upstream.on("error", end);
    client.on("error", end);
    client.on("close", end);
  });
  proxyUrl = `http://127.0.0.1:${await listen(proxy)}`;
  for (const name of [
    "https_proxy",
    "http_proxy",
    "HTTP_PROXY",
    "no_proxy",
    "NODE_USE_ENV_PROXY",
  ])
    vi.stubEnv(name, undefined);
  vi.stubEnv("HTTPS_PROXY", proxyUrl);
  vi.stubEnv("NO_PROXY", "");
});

afterEach(async () => {
  vi.useRealTimers();
  vi.doUnmock("node:process");
  vi.doUnmock("node:https");
  vi.unstubAllEnvs();
  const dispatcher = getGlobalDispatcher();
  setGlobalDispatcher(savedDispatcher);
  setDefaultCACertificates(savedCAs);
  // Both sides close whatever the test did: tunnels first, then every socket.
  for (const close of tunnels.splice(0)) close();
  tunnelsClosed.length = 0;
  if (dispatcher !== savedDispatcher) await dispatcher.close();
  await Promise.all(
    servers.splice(0).map((server) => {
      const closed = new Promise<void>((resolve) =>
        server.close(() => resolve()),
      );
      server.closeAllConnections();
      return closed;
    }),
  );
  originRequests.length = 0;
  connectRequests.length = 0;
});

// Fresh module state per case: the CLI registers a persistent proxy source.
async function load(cli: { readonly noProxy: string } | null) {
  vi.resetModules();
  const { installEnvProxyDispatcher } = await import("../env-proxy");
  if (cli !== null) {
    installEnvProxyDispatcher({ HTTPS_PROXY: proxyUrl, NO_PROXY: cli.noProxy });
  }
  const { fetchEnvironmentTransport } =
    await import("@traycer-clients/shared/environment/environment-cloud");
  const { listEnvironmentsViaHttp } =
    await import("@traycer-clients/shared/host-client/environment-directory");
  const { destroySandboxViaHttp, listSandboxesViaHttp, patchSandboxViaHttp } =
    await import("@traycer-clients/shared/host-client/sandbox-control");
  return {
    destroySandboxViaHttp,
    patchSandboxViaHttp,
    installEnvProxyDispatcher,
    fetchEnvironmentTransport,
    listEnvironmentsViaHttp,
    listSandboxesViaHttp,
  };
}

const expectedHeaders = {
  "proxy-authorization": "Bearer iap",
  authorization: "Bearer application",
};

function transportRequest(): EnvironmentTransportRequest {
  return {
    url: `${originUrl}/api/environments`,
    method: "GET",
    headers: {
      "Proxy-Authorization": "Bearer iap",
      Authorization: "Bearer application",
    },
    body: null,
    signal: new AbortController().signal,
  };
}

it("sends both bearers inside HTTPS and neither on the CLI proxy's CONNECT", async () => {
  const { listEnvironmentsViaHttp, fetchEnvironmentTransport } = await load({
    noProxy: "",
  });
  const result = await listEnvironmentsViaHttp(
    originUrl,
    "application",
    "iap",
    fetchEnvironmentTransport,
  );

  expect(result).toEqual({ kind: "ok", list: { environments: [] } });
  expect(connectRequests).toHaveLength(1);
  expect(connectRequests[0]).not.toHaveProperty("proxy-authorization");
  expect(connectRequests[0]).not.toHaveProperty("authorization");
  expect(originRequests).toMatchObject([expectedHeaders]);
});

it("goes direct when NO_PROXY lists the origin among whitespace-separated entries", async () => {
  const { listEnvironmentsViaHttp, fetchEnvironmentTransport } = await load({
    noProxy: "example.invalid 127.0.0.1",
  });
  await listEnvironmentsViaHttp(
    originUrl,
    "application",
    "iap",
    fetchEnvironmentTransport,
  );

  expect(connectRequests).toEqual([]);
  expect(originRequests).toMatchObject([expectedHeaders]);
});

it("uses the proxy under NODE_USE_ENV_PROXY=1 without a CLI source, and skips it per NO_PROXY", async () => {
  vi.stubEnv("NODE_USE_ENV_PROXY", "1");
  // Node reads this flag at startup, before the test can set it.
  setGlobalDispatcher(new EnvHttpProxyAgent());
  const { listEnvironmentsViaHttp, fetchEnvironmentTransport } =
    await load(null);
  const call = () =>
    listEnvironmentsViaHttp(
      originUrl,
      "application",
      "iap",
      fetchEnvironmentTransport,
    );
  await call();
  expect(connectRequests).toHaveLength(1);
  expect(connectRequests[0]).not.toHaveProperty("proxy-authorization");

  vi.stubEnv("NO_PROXY", "127.0.0.1");
  await call();
  expect(connectRequests).toHaveLength(1);
  expect(originRequests).toMatchObject([expectedHeaders, expectedHeaders]);
});

it.each([
  { scenario: "no flag", replaced: false },
  { scenario: "a replaced CLI dispatcher", replaced: true },
])("goes direct with proxy variables but $scenario", async ({ replaced }) => {
  const { listEnvironmentsViaHttp, fetchEnvironmentTransport } = await load(
    replaced ? { noProxy: "" } : null,
  );
  if (replaced) vi.stubEnv("NODE_USE_ENV_PROXY", "1");
  const previous = getGlobalDispatcher();
  setGlobalDispatcher(new Agent());
  if (previous !== savedDispatcher) await previous.close();
  const result = await listEnvironmentsViaHttp(
    originUrl,
    "application",
    "iap",
    fetchEnvironmentTransport,
  );

  expect(result.kind).toBe("ok");
  expect(connectRequests).toEqual([]);
  expect(originRequests).toMatchObject([expectedHeaders]);
});

it("uses the CLI's injected proxy for sandbox fetches, including its own CONNECT credentials", async () => {
  const { installEnvProxyDispatcher, listSandboxesViaHttp } = await load(null);
  const proxy = new URL(proxyUrl);
  proxy.username = "local";
  proxy.password = "fixture";
  installEnvProxyDispatcher({ HTTP_PROXY: proxy.href });
  const result = await listSandboxesViaHttp(originUrl, "application", "iap");

  expect(result.kind).toBe("ok");
  expect(connectRequests).toMatchObject([
    {
      "proxy-authorization": `Basic ${Buffer.from("local:fixture").toString("base64")}`,
    },
  ]);
  expect(originRequests).toMatchObject([expectedHeaders]);
});

it("reuses one CONNECT for two successive calls", async () => {
  const { listSandboxesViaHttp } = await load({ noProxy: "" });
  await listSandboxesViaHttp(originUrl, "application", "iap");
  await listSandboxesViaHttp(originUrl, "application", "iap");

  expect(connectRequests).toHaveLength(1);
  expect(originRequests).toHaveLength(2);
});

it("answers null for a stalled oversized failure body and closes the tunnel", async () => {
  handle = (_req, res) => {
    res.writeHead(500, { "content-type": "text/plain" });
    // Past the failure-body bound, and never finished.
    res.write("x".repeat(300 * 1024));
  };
  const { fetchEnvironmentTransport } = await load({ noProxy: "" });

  const answer = await fetchEnvironmentTransport(transportRequest());

  expect(answer).toEqual({ status: 500, text: null });
  expect(tunnelsClosed).toHaveLength(1);
  await Promise.all(tunnelsClosed);
});

it("reports a network error at the deadline for an origin that never answers", async () => {
  const received = Promise.withResolvers<void>();
  handle = () => received.resolve();
  const { listSandboxesViaHttp } = await load({ noProxy: "" });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

  const pending = listSandboxesViaHttp(originUrl, "application", "iap");
  await received.promise;
  vi.advanceTimersByTime(SANDBOX_CONTROL_FETCH_TIMEOUT_MS);

  await expect(pending).resolves.toMatchObject({ kind: "network-error" });
  expect(tunnelsClosed).toHaveLength(1);
  await Promise.all(tunnelsClosed);
});

it("still tunnels on an old Node whose HTTPS agent ignores proxyEnv", async () => {
  vi.doMock("node:process", () => ({ versions: { node: "22.13.0" } }));
  vi.doMock("node:https", async (importOriginal) => {
    const https = await importOriginal<typeof import("node:https")>();
    return {
      ...https,
      Agent: class extends https.Agent {
        constructor(options: AgentOptions | undefined) {
          super({ ...options, proxyEnv: undefined });
        }
      },
    };
  });
  const {
    installEnvProxyDispatcher,
    listEnvironmentsViaHttp,
    fetchEnvironmentTransport,
  } = await load(null);
  const proxy = new URL(proxyUrl);
  proxy.username = "local";
  proxy.password = "fixture";
  installEnvProxyDispatcher({ HTTPS_PROXY: proxy.href });

  const result = await listEnvironmentsViaHttp(
    originUrl,
    "application",
    "iap",
    fetchEnvironmentTransport,
  );

  expect(result.kind).toBe("ok");
  expect(connectRequests).toHaveLength(1);
  expect(connectRequests[0]).not.toHaveProperty("authorization");
  expect(connectRequests[0]).toMatchObject({
    "proxy-authorization": `Basic ${Buffer.from("local:fixture").toString("base64")}`,
  });
  expect(originRequests).toMatchObject([expectedHeaders]);
});

it("asks the origin for an identity body so a gzip-by-default origin still parses", async () => {
  handle = (req, res) => {
    const body = JSON.stringify({ sandboxes: [] });
    if (req.headers["accept-encoding"] === "identity") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(body);
      return;
    }
    res.writeHead(200, {
      "content-type": "application/json",
      "content-encoding": "gzip",
    });
    res.end(gzipSync(body));
  };
  const { listSandboxesViaHttp } = await load({ noProxy: "" });

  const result = await listSandboxesViaHttp(originUrl, "application", "iap");

  expect(result.kind).toBe("ok");
  expect(originRequests[0]).toHaveProperty("accept-encoding", "identity");
});

it("does not follow a stalled redirect and closes the tunnel", async () => {
  handle = (_req, res) => {
    res.writeHead(302, { location: `${originUrl}/elsewhere` });
    res.write("moved");
  };
  const { listSandboxesViaHttp } = await load({ noProxy: "" });

  const result = await listSandboxesViaHttp(originUrl, "application", "iap");

  expect(result.kind).toBe("network-error");
  expect(originRequests).toHaveLength(1);
  expect(tunnelsClosed).toHaveLength(1);
  await Promise.all(tunnelsClosed);
});

interface OriginRequest {
  readonly method: string | undefined;
  readonly headers: IncomingHttpHeaders;
  readonly body: Buffer;
}

// A Fastify-style origin: a JSON content type with zero body bytes is a 400.
function recordAndRefuseEmptyJson(received: OriginRequest[]): void {
  handle = (req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      received.push({ method: req.method, headers: req.headers, body });
      const json = req.headers["content-type"]?.startsWith("application/json");
      if (json === true && body.length === 0) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            code: "FST_ERR_CTP_EMPTY_JSON_BODY",
            message:
              "Body cannot be empty when content-type is set to 'application/json'",
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ sandboxes: [] }));
    });
  };
}

it("destroys through the desktop env-proxy path with a {} body", async () => {
  vi.stubEnv("NODE_USE_ENV_PROXY", "1");
  setGlobalDispatcher(new EnvHttpProxyAgent());
  const received: OriginRequest[] = [];
  recordAndRefuseEmptyJson(received);
  const { destroySandboxViaHttp } = await load(null);

  const result = await destroySandboxViaHttp(
    originUrl,
    "application",
    "iap",
    "sbx-1",
    false,
  );

  expect(received.map(({ method, body }) => [method, body.toString()])).toEqual(
    [["DELETE", "{}"]],
  );
  expect(result).toEqual({ kind: "ok", settled: true });
  expect(connectRequests).toHaveLength(1);
});

it("round-trips a non-ASCII PATCH body as UTF-8 with a matching length", async () => {
  const received: OriginRequest[] = [];
  recordAndRefuseEmptyJson(received);
  const { patchSandboxViaHttp } = await load({ noProxy: "" });
  const request = {
    displayName: "café ☃ 日本語",
    idleMinutes: null,
    destroyAfterRestingMinutes: null,
  };

  await patchSandboxViaHttp(originUrl, "application", "iap", "sbx-1", request);

  const [sent] = received;
  expect(JSON.parse(sent.body.toString("utf8"))).toEqual(request);
  expect(sent.headers["content-length"]).toBe(String(sent.body.length));
});

it("sends a proxied GET with no body and no content type", async () => {
  const received: OriginRequest[] = [];
  recordAndRefuseEmptyJson(received);
  const { listSandboxesViaHttp } = await load({ noProxy: "" });

  const result = await listSandboxesViaHttp(originUrl, "application", "iap");

  expect(result.kind).toBe("ok");
  expect(received[0].body.length).toBe(0);
  expect(received[0].headers).not.toHaveProperty("content-type");
});

it("drops a stale JSON content type when the proxied request has no body", async () => {
  const received: OriginRequest[] = [];
  recordAndRefuseEmptyJson(received);
  await load({ noProxy: "" });
  const { fetchServer } =
    await import("@traycer-clients/shared/environment/node-server-fetch");

  const response = await fetchServer(`${originUrl}/api/sandboxes/sbx-1`, {
    method: "DELETE",
    headers: {
      "Proxy-Authorization": "Bearer iap",
      "Content-Type": "application/json",
    },
    body: null,
    signal: new AbortController().signal,
    redirect: "manual",
  });

  expect(received[0].headers).not.toHaveProperty("content-type");
  expect(response.status).toBe(200);
});
