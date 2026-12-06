/**
 * Host selection for `task create --host`: exact id, a unique name, an
 * ambiguous name that lists ids, no silent fallback, and team billing on a
 * local placement.
 */
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  HostTransportFailureError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  earlierRefusalOf,
  withEarlierRefusal,
} from "@traycer-clients/shared/host-transport/retrying-messenger";
import { markReleasedSignInRefusal } from "@traycer-clients/shared/host-transport/released-sign-on";
import { fetchRegisteredHostsUnpinned } from "../../../../shared/host-client/remote-fetcher";
import {
  acceptHostPqKeyForDial,
  clearHostKeyPinStore,
  type HostKeyPinMismatchError,
  installHostKeyPinStore,
  resolveHeldHostPqKey,
} from "@traycer-clients/shared/host-client/host-key-pin";
import {
  invalidMlKemPqKeyWire,
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import { acquireCliSignIn } from "../cli-host-tokens";
import {
  callHostRpcAtResolvedEndpoint,
  PLAIN_DISPATCH,
  resolveEndpoint,
} from "../host-rpc";
import {
  localTaskPlacement,
  openTaskPlacement,
  readTaskHosts,
  requestPlacedModelCatalog,
  selectTaskHost,
} from "../task-placement";
import {
  hostRow,
  TASK_CLOUD_EMAIL,
  taskCloud,
  taskCloudWithState,
} from "./task-cloud-test-support";

vi.mock("../host-rpc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../host-rpc")>();
  return {
    ...actual,
    resolveEndpoint: vi.fn(),
    callHostRpcAtResolvedEndpoint: vi.fn(),
  };
});

vi.mock(
  "../../../../shared/host-client/remote-fetcher",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../../shared/host-client/remote-fetcher")
      >();
    return { ...actual, fetchRegisteredHostsUnpinned: vi.fn() };
  },
);

vi.mock("../cli-host-tokens", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../cli-host-tokens")>();
  return { ...actual, acquireCliSignIn: vi.fn() };
});

const remoteTransport = vi.hoisted(() => ({ create: vi.fn() }));
const buildFloor = vi.hoisted(() => ({ enabled: true }));
vi.mock(
  "@traycer/protocol/host/minimum-host-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer/protocol/host/minimum-host-version")
      >();
    return {
      ...actual,
      get APP_BUILD_PQ_FLOOR() {
        return buildFloor.enabled;
      },
    };
  },
);
vi.mock(
  "@traycer-clients/shared/host-transport/remote/index",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote/index")
    >()),
    createRemoteHostTransport: remoteTransport.create,
  }),
);

const hostsMock = vi.mocked(fetchRegisteredHostsUnpinned);
const endpointMock = vi.mocked(resolveEndpoint);
const placedRpcMock = vi.mocked(callHostRpcAtResolvedEndpoint);
const AUTH = {
  token: "signed-in-token",
  authnBaseUrl: "https://authn.test",
  userId: "user-1",
};
const HOST_ENDPOINT = {
  hostId: "host-target",
  websocketUrl: "ws://127.0.0.1:9/rpc",
};
const MODEL_REQUEST = {
  epicId: null,
  senderAgentId: null,
  harnessId: "codex",
} as const;
const REFUSAL_MESSAGE = "host refused the credential";
const EARLIER_ATTEMPT_MAY_HAVE_RUN =
  "An earlier attempt may have gone through. Check before repeating it.";

function signInRefusal(): HostTransportFailureError {
  const refusal = new HostTransportFailureError({
    code: "UNAUTHORIZED",
    message: REFUSAL_MESSAGE,
    requestId: "request-sign-in-refusal",
    method: "agent.listHarnessModels",
    fatalDetails: {
      code: "UNAUTHORIZED",
      reason: REFUSAL_MESSAGE,
      incompatibleMethods: null,
      upgradeGuidance: null,
      doorReason: "token_expired",
    },
  });
  markReleasedSignInRefusal(refusal);
  return refusal;
}

function placedTarget() {
  return localTaskPlacement(HOST_ENDPOINT, AUTH, null, TASK_CLOUD_EMAIL);
}

afterEach(() => {
  buildFloor.enabled = true;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  clearHostKeyPinStore();
});

async function rejection(run: () => unknown): Promise<CliError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof CliError) return error;
    throw error;
  }
  throw new Error("expected a CliError");
}

describe("selectTaskHost", () => {
  const boxA = hostRow("host-a", "box", {});
  const boxB = hostRow("host-b", "box", {});
  const named = hostRow("host-c", "studio", {});
  const offlineTwin = hostRow("host-offline", "studio", {
    status: {
      connectivity: "offline",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.5.0",
      lastSeenAt: "2026-01-01T00:00:00.000Z",
    },
  });
  const rows = [boxA, boxB, named, offlineTwin];

  it("matches an exact host id even when another row has the same name", () => {
    expect(selectTaskHost(rows, "host-a")).toBe(boxA);
  });

  it("matches a unique display name", () => {
    expect(selectTaskHost([boxA, named], "studio")).toBe(named);
  });

  it("refuses an ambiguous name and lists the matching ids", async () => {
    const error = await rejection(() => selectTaskHost(rows, "box"));
    expect(error.code).toBe(CLI_ERROR_CODES.INVALID_ARGUMENT);
    expect(error.message).toContain("--host");
    expect(error.message).toContain('"host-a"');
    expect(error.message).toContain('"host-b"');
    expect(error.details).toEqual({ hostIds: ["host-a", "host-b"] });
  });

  it("refuses an unknown name instead of falling back to another computer", async () => {
    const error = await rejection(() => selectTaskHost(rows, "missing"));
    expect(error.code).toBe(CLI_ERROR_CODES.NOT_FOUND);
    expect(error.message).toContain("isn't in your computer list");
  });

  it("keeps an exact id that is offline rather than a connectable name twin", () => {
    expect(selectTaskHost(rows, "host-offline")).toBe(offlineTwin);
  });
});

describe("readTaskHosts", () => {
  it("returns the directory when the fetch answers", async () => {
    const rows = [hostRow("host-1", "one", {})];
    hostsMock.mockResolvedValue({
      kind: "ok",
      response: { hosts: rows },
    });
    expect(await readTaskHosts(taskCloud(TASK_CLOUD_EMAIL))).toEqual(rows);
    expect(hostsMock).toHaveBeenCalledWith("https://authn.test", "tok");
  });

  it("holds the K a current answer carries", async () => {
    const hostS = staticKeyHex("cli-read-hosts");
    const key = pqKeyWire("cli-read-hosts");
    hostsMock.mockResolvedValue({
      kind: "ok",
      response: {
        hosts: [
          hostRow("host-keyed", "keyed", {
            publicKey: hostS,
            pqPublicKey: key,
          }),
        ],
      },
    });

    await readTaskHosts(taskCloud(TASK_CLOUD_EMAIL));

    expect(resolveHeldHostPqKey("host-keyed", hostS, null)).toBe(key);
  });

  it("pins the S of a first-sight row it accepts, and refuses a later answer whose S for that host changed", async () => {
    const pins = new Map<string, string>();
    const mismatches: HostKeyPinMismatchError[] = [];
    installHostKeyPinStore({
      store: {
        read: async (hostId) => pins.get(hostId) ?? null,
        pin: async (hostId, key) => {
          if (!pins.has(hostId)) pins.set(hostId, key);
          return pins.get(hostId) ?? key;
        },
        readPq: async () => null,
        pinPq: async (
          _hostId,
          _publicKey,
          key,
          isCurrent,
          claim,
          committed,
        ) => {
          if (!isCurrent() || !claim()) return null;
          committed();
          return key;
        },
        describeLocation: () => "/tmp/host-key-pins.json",
      },
      onMismatch: (error) => mismatches.push(error),
      onPinWriteFailed: () => undefined,
    });
    const firstS = staticKeyHex("cli-pinned-s");
    const changedS = staticKeyHex("cli-changed-s");
    const key = pqKeyWire("cli-pinned-s");

    hostsMock.mockResolvedValueOnce({
      kind: "ok",
      response: {
        hosts: [
          hostRow("host-pinned", "pinned", {
            publicKey: firstS,
            pqPublicKey: key,
          }),
        ],
      },
    });
    const first = await readTaskHosts(taskCloud(TASK_CLOUD_EMAIL));
    expect(first.map((row) => row.hostId)).toEqual(["host-pinned"]);
    expect(pins.get("host-pinned")).toBe(firstS);

    hostsMock.mockResolvedValueOnce({
      kind: "ok",
      response: {
        hosts: [
          hostRow("host-pinned", "pinned", {
            publicKey: changedS,
            pqPublicKey: key,
          }),
        ],
      },
    });
    const second = await readTaskHosts(taskCloud(TASK_CLOUD_EMAIL));

    expect(second).toEqual([]);
    expect(mismatches.map((error) => error.hostId)).toEqual(["host-pinned"]);
    expect(pins.get("host-pinned")).toBe(firstS);
  });

  it("holds no K and yields no rows for an answer that arrives after the sign-in's bearer changed", async () => {
    const hostS = staticKeyHex("cli-read-hosts-late");
    const key = pqKeyWire("cli-read-hosts-late");
    let bearer = "tok";
    const cloud = { ...taskCloud(TASK_CLOUD_EMAIL), bearer: () => bearer };
    hostsMock.mockImplementation(async () => {
      bearer = "tok-b";
      return {
        kind: "ok",
        response: {
          hosts: [
            hostRow("host-late", "late", {
              publicKey: hostS,
              pqPublicKey: key,
            }),
          ],
        },
      };
    });

    const error = await rejection(() => readTaskHosts(cloud));

    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_NETWORK);
    expect(resolveHeldHostPqKey("host-late", hostS, null)).toBeNull();
  });

  it("maps an unauthorized directory read to a sign-in error", async () => {
    hostsMock.mockResolvedValue({ kind: "unauthorized" });
    const error = await rejection(() =>
      readTaskHosts(taskCloud(TASK_CLOUD_EMAIL)),
    );
    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
  });

  it("maps a network directory read to AUTH_NETWORK", async () => {
    hostsMock.mockResolvedValue({ kind: "network-error" });
    const error = await rejection(() =>
      readTaskHosts(taskCloud(TASK_CLOUD_EMAIL)),
    );
    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_NETWORK);
  });

  it("stops at a lost sign-in before reading the directory", async () => {
    const cloud = taskCloudWithState(
      TASK_CLOUD_EMAIL,
      () => "must-not-be-read",
      async () => "lost",
      () => undefined,
      undefined,
    );

    const error = await rejection(() => readTaskHosts(cloud));
    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
    expect(hostsMock).not.toHaveBeenCalled();
  });
});

describe("requestPlacedModelCatalog", () => {
  it("keeps the terminal sign-in refusal attached to a signed-in placement", async () => {
    placedRpcMock.mockRejectedValueOnce(
      new HostTransportFailureError({
        code: "RPC_ERROR",
        message: "Remote session is closed",
        requestId: "request-closed-session",
        method: "agent.listHarnessModels",
        fatalDetails: {
          code: "UNAUTHORIZED",
          reason: REFUSAL_MESSAGE,
          incompatibleMethods: null,
          upgradeGuidance: null,
          doorReason: "not_provisioned",
        },
      }),
    );

    const error = await rejection(() =>
      requestPlacedModelCatalog(placedTarget(), MODEL_REQUEST, PLAIN_DISPATCH),
    );

    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
    expect(error.message).toBe(REFUSAL_MESSAGE);
    expect(placedRpcMock).toHaveBeenCalledWith(
      "agent.listHarnessModels",
      MODEL_REQUEST,
      HOST_ENDPOINT,
      AUTH,
      PLAIN_DISPATCH,
    );
  });

  it("uses the earlier sign-in refusal and keeps the caution after a frame timeout", async () => {
    const refusal = signInRefusal();
    const timeout = new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "WebSocket frame timed out after 15000ms",
      requestId: "request-timeout",
      method: "agent.listHarnessModels",
      fatalDetails: null,
    });
    withEarlierRefusal(timeout, refusal);
    expect(earlierRefusalOf(timeout)).toBe(refusal);
    placedRpcMock.mockRejectedValueOnce(timeout);

    const error = await rejection(() =>
      requestPlacedModelCatalog(placedTarget(), MODEL_REQUEST, PLAIN_DISPATCH),
    );

    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
    expect(error.message).toBe(
      `${REFUSAL_MESSAGE} ${EARLIER_ATTEMPT_MAY_HAVE_RUN}`,
    );
  });

  it("does not add the caution when an earlier sign-in refusal ends in a pre-dispatch retryable failure", async () => {
    const refusal = signInRefusal();
    const retryable = new RetryableTransportError({
      code: "RPC_ERROR",
      message: "dial failed before request dispatch",
      requestId: "request-retryable",
      method: "agent.listHarnessModels",
      fatalDetails: null,
      replaySafetyFromKey: false,
    });
    withEarlierRefusal(retryable, refusal);
    expect(earlierRefusalOf(retryable)).toBe(refusal);
    placedRpcMock.mockRejectedValueOnce(retryable);

    const error = await rejection(() =>
      requestPlacedModelCatalog(placedTarget(), MODEL_REQUEST, PLAIN_DISPATCH),
    );

    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
    expect(error.message).toBe(REFUSAL_MESSAGE);
  });

  it("keeps a no-refusal pre-dispatch failure safely rerunnable", async () => {
    placedRpcMock.mockRejectedValueOnce(
      new RetryableTransportError({
        code: "RPC_ERROR",
        message: "dial failed before request dispatch",
        requestId: "request-no-refusal",
        method: "agent.listHarnessModels",
        fatalDetails: null,
        replaySafetyFromKey: false,
      }),
    );

    const error = await rejection(() =>
      requestPlacedModelCatalog(placedTarget(), MODEL_REQUEST, PLAIN_DISPATCH),
    );

    expect(error.code).toBe(CLI_ERROR_CODES.HOST_UNREACHABLE);
    expect(error.message).toBe(
      "traycer: couldn't reach the requested computer.",
    );
  });
});

describe("openTaskPlacement team billing", () => {
  it("bills a team-owned local computer to that team when the person belongs", async () => {
    const row = hostRow("host-1", "team-box", {
      owner: { kind: "team", id: "team-acme", name: "Acme" },
    });
    endpointMock.mockResolvedValue({
      hostId: "host-1",
      websocketUrl: "ws://127.0.0.1:9/rpc",
    });
    const placement = await openTaskPlacement(taskCloud(TASK_CLOUD_EMAIL), row);
    expect(placement.teamId).toBe("team-acme");
    expect(placement.createdBy).toBe(TASK_CLOUD_EMAIL);
    expect(placement.hostId).toBe("host-1");
    expect(placement.sentFromHostId).toBe("host-1");
    placement.close();
  });

  it("leaves team billing unset on a personal computer", async () => {
    const cloud = taskCloud(TASK_CLOUD_EMAIL);
    const row = hostRow("host-1", "my-box", {
      owner: { kind: "user", id: cloud.user.user.id },
    });
    endpointMock.mockResolvedValue({
      hostId: "host-1",
      websocketUrl: "ws://127.0.0.1:9/rpc",
    });
    const placement = await openTaskPlacement(cloud, row);
    expect(placement.teamId).toBeNull();
    expect(placement.createdBy).toBe(TASK_CLOUD_EMAIL);
    placement.close();
  });

  it("carries createdBy on a local placement", () => {
    const placement = localTaskPlacement(
      { hostId: "host-1", websocketUrl: "ws://127.0.0.1:9/rpc" },
      { token: "tok", authnBaseUrl: "https://authn.test", userId: "user-1" },
      null,
      TASK_CLOUD_EMAIL,
    );
    expect(placement.createdBy).toBe(TASK_CLOUD_EMAIL);
    expect(placement.teamId).toBeNull();
  });
});

describe("openTaskPlacement on a remote computer", () => {
  const S_HEX = "ef".repeat(32);

  function useSignIn(): { readonly dispose: Mock<() => void> } {
    const dispose = vi.fn<() => void>();
    vi.mocked(acquireCliSignIn).mockResolvedValue({
      lease: {},
      tokens: { remoteSource: {} },
      dispose,
    } as never);
    endpointMock.mockRejectedValue(new Error("No local host"));
    return { dispose };
  }

  it("dials with the row's K and a digest observer that holds the digest for that host and S", async () => {
    useSignIn();
    const start = vi.fn();
    remoteTransport.create.mockReturnValue({
      session: { start, close: vi.fn() },
      messenger: {},
      streamClient: {},
    });
    const key = pqKeyWire("cli-held");

    const placement = await openTaskPlacement(
      taskCloud(TASK_CLOUD_EMAIL),
      hostRow("host-remote", "remote", { publicKey: S_HEX, pqPublicKey: key }),
    );

    const options = remoteTransport.create.mock.calls.at(0)?.[0];
    if (options === undefined)
      throw new Error("expected a remote transport build");
    expect(options).toMatchObject({
      hostId: "host-remote",
      hostPublicKey: S_HEX,
      hostPqPublicKey: key,
    });
    expect(start).toHaveBeenCalledTimes(1);
    options.onHostPqKeyDigest(new Uint8Array(32).fill(3));
    expect(acceptHostPqKeyForDial("host-remote", S_HEX, null)).toBe(false);
    placement.close();
  });

  it.each(["invalid S", "held K"] as const)(
    "keeps the transport failure unchanged for an omitted K with %s",
    async (kind) => {
      useSignIn();
      remoteTransport.create.mockReturnValue(null);
      const hostId = "host-omitted-key";
      const publicKey = kind === "invalid S" ? "invalid" : S_HEX;
      if (kind === "held K") {
        expect(
          acceptHostPqKeyForDial(
            hostId,
            publicKey,
            pqKeyWire("omitted-held-key"),
          ),
        ).toBe(true);
      }

      const error = await rejection(() =>
        openTaskPlacement(
          taskCloud(TASK_CLOUD_EMAIL),
          hostRow(hostId, "omitted key", { publicKey }),
        ),
      );

      expect(error.code).toBe(CLI_ERROR_CODES.HOST_UNREACHABLE);
    },
  );

  it.each(["malformed", "conflicting"] as const)(
    "keeps the existing unreachable result when the offered K is %s",
    async (kind) => {
      const { dispose } = useSignIn();
      const hostId = "host-unusable-key";
      if (kind === "conflicting") {
        expect(
          acceptHostPqKeyForDial(
            hostId,
            S_HEX,
            pqKeyWire("held-placement-key"),
          ),
        ).toBe(true);
      }
      const key =
        kind === "malformed"
          ? invalidMlKemPqKeyWire()
          : pqKeyWire("conflicting-placement-key");
      const transport = await vi.importActual<
        typeof import("@traycer-clients/shared/host-transport/remote/index")
      >("@traycer-clients/shared/host-transport/remote/index");
      remoteTransport.create.mockImplementationOnce(
        transport.createRemoteHostTransport,
      );
      const fetchMock = vi.fn<typeof fetch>();
      vi.stubGlobal("fetch", fetchMock);

      const error = await rejection(() =>
        openTaskPlacement(
          taskCloud(TASK_CLOUD_EMAIL),
          hostRow(hostId, "unusable key", {
            publicKey: S_HEX,
            pqPublicKey: key,
          }),
        ),
      );

      expect(error.code).toBe(CLI_ERROR_CODES.HOST_UNREACHABLE);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(dispose).toHaveBeenCalledTimes(1);
    },
  );
});
