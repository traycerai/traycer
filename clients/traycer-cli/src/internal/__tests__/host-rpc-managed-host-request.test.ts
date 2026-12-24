import { encodeManagedCliOpen } from "@traycer/protocol/host/managed-cli-auth";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  createLocalGrantRpcSocketFactory,
  type LocalGrantRpcSocketFactory,
} from "../../../../shared/host-transport/__tests__/local-team-grant-test-support";
import { createCliWebSocketFactory } from "../cli-websocket";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type { RequestOfMethod } from "../../../../shared/host-transport/host-messenger";
import type { ManagedCliIdentity } from "@traycer/protocol/host/managed-cli-auth";
import { readHostPidMetadata } from "../../host/pid-metadata";
import { CLI_ERROR_CODES } from "../../runner/errors";
import { resolveHostAuth } from "../host-auth";
import { createManagedHostRequest, PLAIN_DISPATCH } from "../host-rpc";
import { loadHostContract } from "../host-contract";
import {
  isManagedCliAuth,
  MANAGED_ACCOUNT_UNCONFIRMED,
  readManagedHostCredential,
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
    actorId: identity.kind === "user" ? identity.id : null,
  });
}

let peer: LocalGrantRpcSocketFactory;

// The first call loads it, and fake time would run on while it does.
beforeAll(async () => {
  await loadHostContract();
});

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
      {
        providerId: "claude-code",
        profileId: "work",
        enabled: false,
        expectedLocalBindingVersion: 7,
        expectedLocalMaterialRevision: 11,
      },
      {
        ...PLAIN_DISPATCH,
        requiredHostMethodVersion: {
          method: "providers.setProfileEnabled",
          version: { major: 1, minor: 1 },
        },
      },
    );
}

async function leaveRequestUnanswered<
  Method extends keyof HostRpcRegistry & string,
>(
  method: Method,
  params: RequestOfMethod<HostRpcRegistry, Method>,
  timeoutMs: number,
  message: string,
): Promise<void> {
  const request = createManagedHostRequest()(method, params, {
    ...PLAIN_DISPATCH,
    responseTimeoutMs: timeoutMs,
  });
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
  const frame = await socket.waitForFrame(
    (sent) => sent.kind === "request",
    undefined,
  );
  if (frame.kind !== "request") throw new Error("Expected a request");
  await expect(request).rejects.toMatchObject({
    code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
    message,
  });
}

describe("createManagedHostRequest", () => {
  it("keeps an unanswered managed open as unreachable because no request was sent", async () => {
    vi.useFakeTimers();
    try {
      const request = createManagedHostRequest()(
        "providers.list",
        { native: null },
        PLAIN_DISPATCH,
      );
      const rejection = expect(request).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UNREACHABLE,
        message: `${MANAGED_ACCOUNT_UNCONFIRMED} Try again.`,
      });
      const socket = await peer.nextSocket();
      socket.fireOpen();
      const open = await socket.waitForFrame(
        (frame) => frame.kind === "open",
        undefined,
      );
      if (open.kind !== "open") throw new Error("Expected a managed open");

      await vi.advanceTimersByTimeAsync(15_001);

      expect(socket.sent).toEqual([open]);
      await rejection;
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a late model-list answer as safe to retry", async () => {
    await leaveRequestUnanswered(
      "agent.listHarnessModels",
      {
        epicId: null,
        senderAgentId: null,
        harnessId: "codex",
        profileId: null,
      },
      5,
      "The model list is taking longer than expected. Try again in a moment.",
    );
  });

  it("reports a dropped model-list answer as unreadable and safe to retry", async () => {
    const request = createManagedHostRequest()(
      "agent.listHarnessModels",
      {
        epicId: null,
        senderAgentId: null,
        harnessId: "codex",
        profileId: null,
      },
      PLAIN_DISPATCH,
    );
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
    await socket.waitForFrame((frame) => frame.kind === "request", undefined);
    socket.onclose?.({
      code: 1006,
      reason: "connection lost",
      wasClean: false,
    });

    await expect(request).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_REQUEST_OUTCOME_UNKNOWN,
      message: "The model list could not be read. Try again in a moment.",
    });
  });

  it("reports a late answer for other calls and preserves the account error for other transport failures", async () => {
    await leaveRequestUnanswered(
      "providers.list",
      { native: null },
      5,
      "The host is taking longer than expected to answer. The request was sent and may still be carried out; check before sending it again.",
    );

    const request = createManagedHostRequest()(
      "providers.list",
      { native: null },
      PLAIN_DISPATCH,
    );
    const socket = await peer.nextSocket();
    socket.fireOpen();
    socket.onerror?.({ message: "connection failed" });
    await expect(request).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_UNREACHABLE,
      message: `${MANAGED_ACCOUNT_UNCONFIRMED} Try again.`,
    });
    expect(socket.sent.some((frame) => frame.kind === "request")).toBe(false);
  });

  it("serves the write with a renewed credential for the same host and owner", async () => {
    const write = await readThenPrepareWrite();
    storeCredential("token-2", OWNER);
    const second = write();
    const token = await serve({ profileId: "work", enabled: false });
    await expect(second).resolves.toMatchObject({ enabled: false });
    expect(
      peer.sockets[1]?.sent.find((frame) => frame.kind === "request"),
    ).toMatchObject({
      method: "providers.setProfileEnabled",
      schemaVersion: { major: 1, minor: 1 },
      params: {
        expectedLocalBindingVersion: 7,
        expectedLocalMaterialRevision: 11,
      },
    });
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

  describe("a managed profile operation against a host that negotiates the older minor", () => {
    const GUARDED_SET_ENABLED = {
      providerId: "claude-code",
      enabled: true,
      profileAction: { type: "remove", profileId: "work" },
      expectedLocalBindingVersion: 7,
      expectedLocalMaterialRevision: 11,
    } as const;

    async function answerOpenWith(
      method: string,
      negotiated: { readonly major: number; readonly minor: number },
    ): Promise<void> {
      const socket = await peer.nextSocket();
      socket.fireOpen();
      const open = await socket.waitForFrame(
        (frame) => frame.kind === "open",
        undefined,
      );
      if (open.kind !== "open") throw new Error("Expected a managed open");
      const optional = open.optionalManifest ?? {};
      if (!(method in open.manifest || method in optional))
        throw new Error("Expected the client to advertise the method");
      const older = (entries: typeof open.manifest) =>
        method in entries ? { ...entries, [method]: negotiated } : entries;
      socket.fireMessage({
        kind: "openAck",
        manifest: older(open.manifest),
        optionalManifest: older(optional),
        capabilities: [],
      });
    }

    it.each([
      [
        "a guarded rename or remove when providers.setEnabled negotiates 2.2",
        "providers.setEnabled",
        { major: 2, minor: 2 },
        () =>
          createManagedHostRequest()(
            "providers.setEnabled",
            GUARDED_SET_ENABLED,
            {
              ...PLAIN_DISPATCH,
              requiredHostMethodVersion: {
                method: "providers.setEnabled",
                version: { major: 2, minor: 3 },
              },
            },
          ),
      ],
      [
        "a guarded toggle when providers.setProfileEnabled negotiates 1.0",
        "providers.setProfileEnabled",
        { major: 1, minor: 0 },
        () =>
          createManagedHostRequest()(
            "providers.setProfileEnabled",
            {
              providerId: "claude-code",
              profileId: "work",
              enabled: false,
              expectedLocalBindingVersion: 7,
              expectedLocalMaterialRevision: 11,
            },
            {
              ...PLAIN_DISPATCH,
              requiredHostMethodVersion: {
                method: "providers.setProfileEnabled",
                version: { major: 1, minor: 1 },
              },
            },
          ),
      ],
      [
        "a managed list when providers.list negotiates 10.18",
        "providers.list",
        { major: 10, minor: 18 },
        () =>
          createManagedHostRequest()(
            "providers.list",
            { native: null },
            {
              ...PLAIN_DISPATCH,
              requiredHostMethodVersion: {
                method: "providers.list",
                version: { major: 10, minor: 19 },
              },
            },
          ),
      ],
    ] as const)(
      "refuses %s after the open alone, with no request and no retry",
      async (_name, method, negotiated, send) => {
        await Promise.all([
          expect(send()).rejects.toMatchObject({
            code: "DOWNGRADE_UNSUPPORTED",
          }),
          answerOpenWith(method, negotiated),
        ]);
        expect(peer.sockets).toHaveLength(1);
        expect(peer.sockets[0]?.sent.map((frame) => frame.kind)).toEqual([
          "open",
        ]);
      },
    );
  });
});
