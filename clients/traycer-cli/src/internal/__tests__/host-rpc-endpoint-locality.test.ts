import {
  UNARY_CAPABILITY_GRACEFUL_SHUTDOWN,
  UNARY_CAPABILITY_SHUTDOWN_REFUSAL,
} from "@traycer/protocol/framework/index";
import { startLocalUnaryPeer } from "../../../../shared/host-transport/__tests__/fixtures/local-unary-peer";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { HostTokenTable } from "../../../../shared/auth/host-token-store";
import { CLI_ERROR_CODES } from "../../runner/errors";
import {
  callHostRpcAtEndpoint,
  callHostRpcAtExplicitEndpoint,
  PLAIN_DISPATCH,
  toAgentCliError,
} from "../host-rpc";
import { loadHostContract } from "../host-contract";
import { readManagedHostCredential } from "../managed-host-auth";
import { nextCasePerson } from "./case-person-test-support";

// The call to an explicit endpoint, over the real client, against a socket
// factory that records every dial. Authn is a token table and a mint that
// records what it is asked; no host is dialed.

// The person this case signs in as, one no earlier case used: the process-scope
// judge of a sign-in is kept per person.
let USER_ID = nextCasePerson().userId;
const SIGN_IN = "locality-sign-in";
const HELD_TOKEN = "locality-held-host-token";
const HOST_ID = "44444444-4444-4444-8444-444444444444";
const WAIT_STEP_MS = 10;
const OPEN_DEADLINE_MS = 5_000;
const NOT_RUNNING_LINE = "The host is not running. Run `traycer host ensure`.";

const harness = vi.hoisted(() => {
  class RecordingSocket {
    onopen: ((event: { readonly type: "open" }) => void) | null = null;
    onmessage: ((event: { readonly data: string }) => void) | null = null;
    onerror: ((event: { readonly type: "error" }) => void) | null = null;
    onclose:
      | ((event: {
          readonly code: number;
          readonly reason: string;
          readonly wasClean: boolean;
        }) => void)
      | null = null;
    readonly sent: string[] = [];
    readonly openWritten: Promise<void>;
    private noteOpenWritten: () => void = () => undefined;

    constructor() {
      this.openWritten = new Promise<void>((resolve) => {
        this.noteOpenWritten = resolve;
      });
    }

    send(data: string): void {
      this.sent.push(data);
      this.noteOpenWritten();
    }

    close(_code: number, _reason: string): void {}

    fireOpen(): void {
      this.onopen?.({ type: "open" });
    }
  }
  return {
    RecordingSocket,
    dialed: Promise.withResolvers<RecordingSocket>(),
    sockets: [] as InstanceType<typeof RecordingSocket>[],
    dialedUrls: [] as string[],
    mintsAsked: [] as string[],
    state: {
      table: new Map() as HostTokenTable,
      realSockets: false,
      managed: false,
    },
  };
});

vi.mock("../host-auth", () => ({
  resolveHostAuth: async () => ({
    token: SIGN_IN,
    authnBaseUrl: "https://authn.test",
    userId: USER_ID,
  }),
}));

vi.mock("../managed-host-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../managed-host-auth")>()),
  isManagedSignIn: () => harness.state.managed,
  isManagedCliAuth: () => harness.state.managed,
  readManagedHostCredential: vi.fn(),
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

vi.mock("../../store/credentials-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../store/credentials-store")>();
  return {
    ...actual,
    createCliCredentialsStore: () => ({ dispose: () => undefined }),
    createStoreBackedRevalidator: () => ({
      revalidateCurrentContext: async () => "network-error" as const,
    }),
  };
});

vi.mock("@traycer-clients/shared/auth/host-token-file", () => ({
  createHostTokenFilePersistence: () => ({
    load: async () => harness.state.table,
    update: async (change: (table: HostTokenTable) => HostTokenTable) => {
      harness.state.table = change(harness.state.table);
      return harness.state.table;
    },
  }),
}));

vi.mock("@traycer-clients/shared/host-transport/remote/grant-client", () => ({
  mintHostTokenViaHttp: async (request: { readonly hostId: string }) => {
    harness.mintsAsked.push(request.hostId);
    return { kind: "unavailable", detail: "none" };
  },
}));

vi.mock(
  "../../../../shared/host-transport/whatwg-ws-factory",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../shared/host-transport/whatwg-ws-factory")
      >();
    const fake = () => ({
      create: (url: string) => {
        harness.dialedUrls.push(url);
        const socket = new harness.RecordingSocket();
        harness.sockets.push(socket);
        harness.dialed.resolve(socket);
        return socket;
      },
    });
    return {
      createWhatwgWebSocketFactory: () =>
        harness.state.realSockets
          ? actual.createWhatwgWebSocketFactory()
          : fake(),
      createWhatwgWebSocketFactoryWith: (
        makeSocket: (url: string) => WebSocket,
      ) =>
        harness.state.realSockets
          ? actual.createWhatwgWebSocketFactoryWith(makeSocket)
          : fake(),
    };
  },
);

const params = {
  epicId: "epic-1",
  senderAgentId: "agent-1",
  scope: "user" as const,
};

// The first call loads it, and fake time would run on while it does.
beforeAll(async () => {
  await loadHostContract();
});

beforeEach(() => {
  USER_ID = nextCasePerson().userId;
  vi.useFakeTimers();
  harness.state.realSockets = false;
  harness.state.managed = false;
  harness.dialed =
    Promise.withResolvers<InstanceType<typeof harness.RecordingSocket>>();
  harness.sockets.splice(0);
  harness.dialedUrls.splice(0);
  harness.mintsAsked.splice(0);
  // A usable host-only token is held, so a dial would put it on the wire.
  harness.state.table = new Map([
    [
      USER_ID,
      new Map([
        [HOST_ID, { token: HELD_TOKEN, expiresAtMs: Date.now() + 3_600_000 }],
      ]),
    ],
  ]);
});

afterEach(() => {
  vi.useRealTimers();
});

function callAt(websocketUrl: string): Promise<unknown> {
  return toAgentCliError(
    callHostRpcAtEndpoint("agent.list", params, {
      hostId: HOST_ID,
      websocketUrl,
    }),
  ).then(
    () => null,
    (error: unknown) => error,
  );
}

function openFrameOf(
  socket: InstanceType<typeof harness.RecordingSocket>,
): Record<string, unknown> | null {
  for (const raw of socket.sent) {
    const frame: unknown = JSON.parse(raw);
    if (
      typeof frame === "object" &&
      frame !== null &&
      "kind" in frame &&
      frame.kind === "open"
    ) {
      return Object.fromEntries(Object.entries(frame));
    }
  }
  return null;
}

// The doctor's RPC probe prints this error's message as "Could not complete an
// RPC handshake with the host: <message>" under "Host RPC probe failed".
describe("a call to an explicit endpoint that is not this machine's host", () => {
  it.each([
    ["another machine", "ws://example.com:9/rpc"],
    ["a private-network address", "ws://192.168.1.5:9/rpc"],
    ["this machine's name for itself", "ws://localhost:9/rpc"],
    ["an IPv6 loopback", "ws://[::1]:9/rpc"],
    ["another path on the loopback address", "ws://127.0.0.1:9/other"],
    ["no port", "ws://127.0.0.1/rpc"],
  ])(
    "opens no socket and sends neither token nor sign-in: %s",
    async (_name, websocketUrl) => {
      const error = await callAt(websocketUrl);
      await vi.advanceTimersByTimeAsync(OPEN_DEADLINE_MS);

      expect(error).toMatchObject({
        code: CLI_ERROR_CODES.HOST_NOT_RUNNING,
        message: NOT_RUNNING_LINE,
        exitCode: 1,
      });
      expect(harness.dialedUrls).toEqual([]);
      expect(harness.mintsAsked).toEqual([]);
    },
  );
});

describe("a call to an explicit endpoint that is this machine's host", () => {
  it("dials the one socket and writes its OPEN with the held host-only token", async () => {
    const url = "ws://127.0.0.1:9/rpc";
    const call = callAt(url);
    void call.catch(() => undefined);

    for (let waited = 0; harness.sockets.length === 0; waited += WAIT_STEP_MS) {
      if (waited >= OPEN_DEADLINE_MS) {
        throw new Error(`expected a socket to ${url}, none dialed`);
      }
      await vi.advanceTimersByTimeAsync(WAIT_STEP_MS);
    }
    const socket = harness.sockets[0];
    if (socket === undefined) throw new Error("socket missing");
    socket.fireOpen();
    for (let waited = 0; openFrameOf(socket) === null; waited += WAIT_STEP_MS) {
      if (waited >= OPEN_DEADLINE_MS) {
        throw new Error(`expected an OPEN frame on the socket to ${url}`);
      }
      await vi.advanceTimersByTimeAsync(WAIT_STEP_MS);
    }

    expect(harness.dialedUrls).toEqual([url]);
    expect(openFrameOf(socket)?.token).toBe(HELD_TOKEN);
  });
});

function personalProfileWrite(): Promise<unknown> {
  return toAgentCliError(
    callHostRpcAtExplicitEndpoint(
      "providers.setProfileEnabled",
      { providerId: "claude-code", profileId: "work", enabled: false },
      { hostId: HOST_ID, websocketUrl: "ws://127.0.0.1:9/rpc" },
      { ...PLAIN_DISPATCH, requirePersonalSignIn: true },
    ),
  );
}

it("refuses a personal profile write before reading a managed credential", async () => {
  harness.state.managed = true;
  await expect(personalProfileWrite()).rejects.toMatchObject({
    code: CLI_ERROR_CODES.AUTH_REJECTED,
  });
  expect(readManagedHostCredential).not.toHaveBeenCalled();
  expect(harness.sockets).toHaveLength(0);
});

it("refuses a personal profile write when the slot turns managed between the open and its ack", async () => {
  const refused = expect(personalProfileWrite()).rejects.toMatchObject({
    code: CLI_ERROR_CODES.AUTH_REJECTED,
  });
  const socket = await harness.dialed.promise;
  socket.fireOpen();
  await socket.openWritten;
  const open = openFrameOf(socket);
  if (open === null || socket.onmessage === null)
    throw new Error("Expected a personal open");

  harness.state.managed = true;
  socket.onmessage({
    data: JSON.stringify({
      kind: "openAck",
      manifest: open.manifest,
      optionalManifest: open.optionalManifest,
      capabilities: [],
    }),
  });

  await refused;
  expect(harness.sockets).toHaveLength(1);
  expect(socket.sent).toHaveLength(1);
});

it("keeps the ordinary CLI one-shot reply after a negotiated shutdown notice", async () => {
  vi.useRealTimers();
  harness.state.realSockets = true;
  const peer = await startLocalUnaryPeer();
  const call = callHostRpcAtEndpoint(
    "host.update.activate",
    { attemptId: "cli-activate", force: true },
    { hostId: HOST_ID, websocketUrl: peer.url },
  );
  void call.catch(() => undefined);
  const open = await peer.next();
  if (open.kind !== "frame" || open.frame.kind !== "open") {
    throw new Error("expected an ordinary CLI OPEN");
  }
  expect(open.frame.token).toBe(HELD_TOKEN);
  expect(open.frame.capabilities).toEqual(
    expect.arrayContaining([
      UNARY_CAPABILITY_GRACEFUL_SHUTDOWN,
      UNARY_CAPABILITY_SHUTDOWN_REFUSAL,
    ]),
  );
  peer.send(open.connection, {
    kind: "openAck",
    manifest: open.frame.manifest,
    optionalManifest: open.frame.optionalManifest,
    capabilities: [UNARY_CAPABILITY_GRACEFUL_SHUTDOWN],
  });
  const pending = await peer.next();
  if (pending.kind !== "frame" || pending.frame.kind !== "request") {
    throw new Error("expected the ordinary CLI request");
  }
  expect(pending.connection).toBe(open.connection);
  expect(pending.frame.method).toBe("host.update.activate");
  peer.send(open.connection, {
    kind: "shutdownNotice",
    unresolvedRequestIds: [],
  });
  const result = { outcome: "accepted", attemptId: "cli-activate" };
  peer.send(open.connection, {
    kind: "response",
    requestId: pending.frame.requestId,
    method: pending.frame.method,
    schemaVersion: pending.frame.schemaVersion,
    result,
    error: null,
  });
  await expect(call).resolves.toStrictEqual(result);
  expect(await peer.next()).toMatchObject({
    kind: "close",
    connection: open.connection,
  });
});
