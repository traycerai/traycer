/**
 * The managed door lives on this machine's loopback address and is sent the
 * host's key, so a configured HTTP proxy must never see those requests. The
 * proxy, the door and the key are all local fakes.
 */
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MANAGED_CLI_HOST_HEADER } from "@traycer/protocol/host/managed-cli-auth";
import { installEnvProxyDispatcher } from "../../net/env-proxy";
import { readManagedActor } from "../managed-host-auth";

const home = vi.hoisted(() => ({ current: "" }));

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return { ...actual, hostHomeDir: () => home.current };
});

const HOST_ID = "host-1";
const OWNER = "user-owner-1";

function segment(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

const BEARER = `${segment({ alg: "none" })}.${segment({
  aud: "host",
  hostId: HOST_ID,
  exp: Math.floor(Date.now() / 1000) + 3_600,
  id: OWNER,
})}.signature`;

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("Expected a TCP listener");
  return address.port;
}

async function close(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

const previousDispatcher = getGlobalDispatcher();
const servers: Server[] = [];

beforeEach(async () => {
  home.current = await mkdtemp(join(tmpdir(), "managed-auth-proxy-"));
  const directory = join(home.current, "identity");
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "device-credentials.json"),
    JSON.stringify({ token: BEARER, refreshToken: null }),
  );
});

afterEach(async () => {
  setGlobalDispatcher(previousDispatcher);
  await Promise.all(servers.splice(0).map(close));
  await rm(home.current, { recursive: true, force: true });
});

describe("the managed door and a configured HTTP proxy", () => {
  it("reaches the door directly, probe and key request alike, without the proxy seeing either", async () => {
    const proxied: string[] = [];
    const proxy = createServer((request) => {
      proxied.push(`${request.method} ${request.url}`);
      request.socket.destroy();
    });
    proxy.on("connect", (request, socket) => {
      proxied.push(`CONNECT ${request.url}`);
      socket.destroy();
    });
    const answered: { method: string; bearer: boolean }[] = [];
    const doorServer = createServer((request, response) => {
      const method = request.method ?? "";
      answered.push({
        method,
        bearer: request.headers.authorization === `Bearer ${BEARER}`,
      });
      if (method === "HEAD") {
        response.writeHead(204, { [MANAGED_CLI_HOST_HEADER]: HOST_ID });
        response.end();
        return;
      }
      response.writeHead(200);
      response.end(
        JSON.stringify({
          kind: "user",
          id: OWNER,
          label: OWNER,
          user: { id: OWNER, email: "owner@example.test", name: "Owner" },
          authnBaseUrl: "https://authn.example.test",
        }),
      );
    });
    servers.push(proxy, doorServer);
    const proxyPort = await listen(proxy);
    const doorPort = await listen(doorServer);
    installEnvProxyDispatcher({ HTTP_PROXY: `http://127.0.0.1:${proxyPort}` });

    const actor = await readManagedActor(
      { hostId: HOST_ID, websocketUrl: `ws://127.0.0.1:${doorPort}/rpc` },
      null,
    ).catch((error: unknown) => error);

    expect(proxied).toEqual([]);
    expect(answered).toEqual([
      { method: "HEAD", bearer: false },
      { method: "GET", bearer: true },
    ]);
    expect(actor).toEqual({ kind: "user", userId: OWNER });
  });
});
