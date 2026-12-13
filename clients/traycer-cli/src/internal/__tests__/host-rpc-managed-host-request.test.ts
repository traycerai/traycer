import { encodeManagedCliOpen } from "@traycer/protocol/host/managed-cli-auth";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createLocalGrantRpcSocketFactory,
  type LocalGrantRpcSocketFactory,
} from "../../../../shared/host-transport/__tests__/local-team-grant-test-support";
import { createCliWebSocketFactory } from "../cli-websocket";
import type { ManagedCliIdentity } from "@traycer/protocol/host/managed-cli-auth";
import { readHostPidMetadata } from "../../host/pid-metadata";
import { CLI_ERROR_CODES } from "../../runner/errors";
import { resolveHostAuth } from "../host-auth";
import { createManagedHostRequest, PLAIN_DISPATCH } from "../host-rpc";
import {
  readManagedHostCredential,
  isManagedCliAuth,
} from "../managed-host-auth";

// A managed read and its later write stay on one host and one owner. The real
// request runs over fake endpoint discovery, a fake stored credential and a
// recording socket; no host, authn or personal sign-in is reached.

const HOST_ID = "66666666-6666-4666-8666-666666666666";
const OTHER_HOST_ID = "77777777-7777-4777-8777-777777777777";
const URL_A = "ws://127.0.0.1:9/rpc";
const URL_B = "ws://127.0.0.1:10/rpc";
const OWNER: ManagedCliIdentity = { kind: "user", id: "owner-a", label: "a" };

vi.mock("../cli-websocket", () => ({ createCliWebSocketFactory: vi.fn() }));
vi.mock("../host-auth", () => ({ resolveHostAuth: vi.fn() }));

vi.mock("../managed-host-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../managed-host-auth")>()),
  isManagedCliAuth: vi.fn(),
  readManagedHostCredential: vi.fn(),
}));

vi.mock("../../host/pid-metadata", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../host/pid-metadata")>()),
  readHostPidMetadata: vi.fn(),
  publishedHostProcessGone: () => false,
}));

vi.mock("../../logger", () => {
  const logger = {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  };
  return {
    createCliLogger: () => logger,
    noopLogger: logger,
    errorFromUnknown: (value: unknown) =>
      value instanceof Error ? value : new Error(String(value)),
  };
});

const credentialMock = vi.mocked(readManagedHostCredential);
const pidMock = vi.mocked(readHostPidMetadata);

function publishHost(hostId: string, websocketUrl: string): void {
  pidMock.mockResolvedValue({
    pid: 105,
    hostId,
    version: "999.0.0",
    websocketUrl,
    startedAt: "2026-01-01T00:00:00.000Z",
    processStartIdentity: null,
    processStartIdentityRead: "absent",
    layer0: null,
    layer0Slot: null,
  });
}

function storeCredential(token: string, identity: ManagedCliIdentity): void {
  credentialMock.mockResolvedValue({
    token,
    expiresAtMs: Date.now() + 3_600_000,
    identity,
  });
}

let peer: LocalGrantRpcSocketFactory;

beforeEach(() => {
  vi.resetAllMocks();
  peer = createLocalGrantRpcSocketFactory();
  vi.mocked(createCliWebSocketFactory).mockReturnValue(peer.factory);
  vi.mocked(isManagedCliAuth).mockReturnValue(true);
  publishHost(HOST_ID, URL_A);
  storeCredential("token-1", OWNER);
});

afterEach(() => {
  expect(resolveHostAuth).not.toHaveBeenCalled();
});

async function serve(result: object): Promise<string> {
  const socket = await peer.nextSocket();
  socket.fireOpen();
  const open = await socket.waitForFrame(
    (frame) => frame.kind === "open",
    undefined,
  );
  if (open.kind !== "open") throw new Error("Expected a managed open");
  socket.fireMessage({
    kind: "openAck",
    manifest: open.manifest,
    optionalManifest: open.optionalManifest,
    capabilities: [],
  });
  const request = await socket.waitForFrame(
    (frame) => frame.kind === "request",
    undefined,
  );
  if (request.kind !== "request") throw new Error("Expected a request");
  socket.fireMessage({
    kind: "response",
    requestId: request.requestId,
    method: request.method,
    schemaVersion: request.schemaVersion,
    result,
    error: null,
  });
  return open.token;
}

async function readThenPrepareWrite(): Promise<
  () => Promise<{ readonly enabled: boolean }>
> {
  const request = createManagedHostRequest();
  const listed = request("providers.list", { native: null }, PLAIN_DISPATCH);
  await serve({ providers: [], native: null });
  await listed;
  return () =>
    request(
      "providers.setProfileEnabled",
      { providerId: "claude-code", profileId: "work", enabled: false },
      PLAIN_DISPATCH,
    );
}

describe("createManagedHostRequest", () => {
  it("serves the write with a renewed credential for the same host and owner", async () => {
    const write = await readThenPrepareWrite();
    storeCredential("token-2", OWNER);
    const second = write();
    const token = await serve({ profileId: "work", enabled: false });
    await expect(second).resolves.toMatchObject({ enabled: false });
    expect(token).toBe(
      encodeManagedCliOpen({ token: "token-2", taskCapability: null }),
    );
  });

  it.each([
    ["the host changed", () => publishHost(OTHER_HOST_ID, URL_A)],
    ["the endpoint changed", () => publishHost(HOST_ID, URL_B)],
    [
      "the same host has a new owner",
      () =>
        storeCredential("token-2", { kind: "user", id: "owner-b", label: "b" }),
    ],
    [
      "the ownership kind changed",
      () => storeCredential("token-2", { ...OWNER, kind: "team" }),
    ],
    [
      "the run slot left managed mode",
      () => {
        vi.mocked(isManagedCliAuth).mockReturnValue(false);
      },
    ],
  ] as const)("opens no second socket after %s", async (_name, change) => {
    const write = await readThenPrepareWrite();
    change();
    await expect(write()).rejects.toMatchObject({
      code: CLI_ERROR_CODES.AUTH_REJECTED,
    });
    expect(peer.sockets).toHaveLength(1);
  });
});
