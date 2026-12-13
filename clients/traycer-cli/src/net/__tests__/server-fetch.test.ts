import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { once } from "node:events";
import {
  createServer as createProxy,
  type IncomingHttpHeaders,
} from "node:http";
import { createServer as createOrigin } from "node:https";
import { connect, type Server } from "node:net";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import {
  EnvHttpProxyAgent,
  getGlobalDispatcher,
  setGlobalDispatcher,
} from "undici";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { listEnvironmentsViaHttp } from "@traycer-clients/shared/host-client/environment-directory";
import { listSandboxesViaHttp } from "@traycer-clients/shared/host-client/sandbox-control";
import { installEnvProxyDispatcher } from "../env-proxy";
import { fetchEnvironmentTransport } from "@traycer-clients/shared/environment/environment-cloud";

const savedDispatcher = getGlobalDispatcher();
const savedCAs = getCACertificates("default");
const servers: Server[] = [];
const tunnels: Array<() => void> = [];
const originRequests: IncomingHttpHeaders[] = [];
const connectRequests: IncomingHttpHeaders[] = [];
let originUrl: string;
let proxyUrl: string;

async function listen(server: Server): Promise<number> {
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
  const origin = createOrigin({ key, cert }, (req, res) => {
    originRequests.push(req.headers);
    res.writeHead(200, {
      "content-type": "application/json",
      connection: "close",
    });
    res.end(JSON.stringify({ environments: [], sandboxes: [] }));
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
    upstream.on("error", end);
    client.on("error", end);
    client.on("close", end);
  });
  proxyUrl = `http://127.0.0.1:${await listen(proxy)}`;
  vi.stubEnv("https_proxy", undefined);
  vi.stubEnv("no_proxy", undefined);
  vi.stubEnv("HTTPS_PROXY", proxyUrl);
  vi.stubEnv("NO_PROXY", "");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  const dispatcher = getGlobalDispatcher();
  setGlobalDispatcher(savedDispatcher);
  setDefaultCACertificates(savedCAs);
  for (const close of tunnels.splice(0)) close();
  if (dispatcher !== savedDispatcher) await dispatcher.close();
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve) => server.close(() => resolve())),
      ),
  );
  originRequests.length = 0;
  connectRequests.length = 0;
});

const expectedHeaders = {
  "proxy-authorization": "Bearer iap",
  authorization: "Bearer application",
};

it("sends both bearers inside HTTPS and neither on the environment proxy's CONNECT", async () => {
  setGlobalDispatcher(new EnvHttpProxyAgent());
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

it("carries both headers directly when NO_PROXY excludes the origin", async () => {
  vi.stubEnv("NO_PROXY", "127.0.0.1");
  setGlobalDispatcher(new EnvHttpProxyAgent());
  await listEnvironmentsViaHttp(
    originUrl,
    "application",
    "iap",
    fetchEnvironmentTransport,
  );

  expect(connectRequests).toEqual([]);
  expect(originRequests).toMatchObject([expectedHeaders]);
});

it("uses the CLI's injected proxy for sandbox fetches, including its own CONNECT credentials", async () => {
  vi.stubEnv("HTTPS_PROXY", "http://127.0.0.1:1");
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
