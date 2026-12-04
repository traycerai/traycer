/**
 * Host selection for `task create --host`: exact id, a unique name, an
 * ambiguous name that lists ids, no silent fallback, and team billing on a
 * local placement.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HostTransportFailureError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  earlierRefusalOf,
  withEarlierRefusal,
} from "@traycer-clients/shared/host-transport/retrying-messenger";
import { markReleasedSignInRefusal } from "@traycer-clients/shared/host-transport/released-sign-on";
import {
  fetchRegisteredHostsViaHttp,
  fetchRegisteredHostsViaHttpWithSignal,
} from "../../../../shared/host-client/remote-fetcher";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import {
  callHostRpcAtResolvedEndpoint,
  hostRpcWroteNoRequest,
  PLAIN_DISPATCH,
  resolveEndpoint,
} from "../host-rpc";
import {
  localTaskPlacement,
  openTaskPlacement,
  readTaskHosts,
  requestPlacedModelCatalog,
  selectTaskHost,
  waitForTaskHost,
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
    return {
      ...actual,
      fetchRegisteredHostsViaHttp: vi.fn(),
      fetchRegisteredHostsViaHttpWithSignal: vi.fn(),
    };
  },
);

const hostsMock = vi.mocked(fetchRegisteredHostsViaHttp);
const hostsWithSignalMock = vi.mocked(fetchRegisteredHostsViaHttpWithSignal);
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
  vi.clearAllMocks();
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

  it("maps a network directory read to AUTH_NETWORK", async () => {
    hostsMock.mockResolvedValue({ kind: "network-error" });
    const error = await rejection(() =>
      readTaskHosts(taskCloud(TASK_CLOUD_EMAIL)),
    );
    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_NETWORK);
  });

  it.each(["rotation", "account loss"] as const)(
    "fences the first directory send when bearer state changes after synchronization (%s)",
    async (change) => {
      const base = taskCloud(TASK_CLOUD_EMAIL);
      let reads = 0;
      const cloud = {
        ...base,
        bearerState: () => {
          reads += 1;
          if (reads === 1) return { kind: "valid" as const, token: "old" };
          return change === "rotation"
            ? { kind: "transient" as const }
            : { kind: "lost" as const };
        },
      };

      const error = await rejection(() => readTaskHosts(cloud));
      expect(error.code).toBe(
        change === "rotation"
          ? CLI_ERROR_CODES.AUTH_NETWORK
          : CLI_ERROR_CODES.AUTH_REJECTED,
      );
      expect(reads).toBe(2);
      expect(hostsMock).not.toHaveBeenCalled();
    },
  );

  it("does not retry an old bearer when refresh rejection is followed by transient verification", async () => {
    let syncs = 0;
    const refreshSignIn = vi.fn(async () => "rejected" as const);
    hostsMock.mockResolvedValue({ kind: "unauthorized", status: 401 });
    const base = taskCloudWithState(
      TASK_CLOUD_EMAIL,
      () => "old-token",
      async () => {
        syncs += 1;
        return syncs < 3 ? "valid" : "transient";
      },
      () => true,
      refreshSignIn,
      () => undefined,
    );
    const cloud = {
      ...base,
      bearerState: () =>
        syncs < 3
          ? { kind: "valid" as const, token: "old-token" }
          : { kind: "transient" as const },
    };

    const error = await rejection(() => readTaskHosts(cloud));
    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_NETWORK);
    expect(refreshSignIn).toHaveBeenCalledTimes(1);
    expect(hostsMock).toHaveBeenCalledTimes(1);
  });

  it("retries once with a same-account bearer installed after rejected refresh verification", async () => {
    let token = "sign-in-A";
    const refreshSignIn = vi.fn(async () => {
      token = "sign-in-B";
      return "rejected" as const;
    });
    hostsMock
      .mockResolvedValueOnce({ kind: "unauthorized", status: 401 })
      .mockResolvedValueOnce({
        kind: "ok",
        response: { hosts: [hostRow("host-after-refresh", "fresh", {})] },
      });
    const cloud = taskCloudWithState(
      TASK_CLOUD_EMAIL,
      () => token,
      async () => "valid",
      () => true,
      refreshSignIn,
      () => undefined,
    );

    await expect(readTaskHosts(cloud)).resolves.toEqual([
      hostRow("host-after-refresh", "fresh", {}),
    ]);
    expect(refreshSignIn).toHaveBeenCalledTimes(1);
    expect(hostsMock.mock.calls).toEqual([
      ["https://authn.test", "sign-in-A"],
      ["https://authn.test", "sign-in-B"],
    ]);
  });

  it("adopts a same-user token rotation after one 401 and retries once", async () => {
    const rows = [hostRow("host-rotated", "rotated", {})];
    let token = "old-token";
    const refreshSignIn = vi.fn(async () => {
      token = "rotated-token";
      return "refreshed" as const;
    });
    hostsMock
      .mockResolvedValueOnce({ kind: "unauthorized", status: 401 })
      .mockResolvedValueOnce({ kind: "ok", response: { hosts: rows } });
    const rotatingCloud = taskCloudWithState(
      TASK_CLOUD_EMAIL,
      () => token,
      async () => "valid",
      () => true,
      refreshSignIn,
      () => undefined,
    );

    await expect(readTaskHosts(rotatingCloud)).resolves.toEqual(rows);
    expect(refreshSignIn).toHaveBeenCalledTimes(1);
    expect(hostsMock.mock.calls).toEqual([
      ["https://authn.test", "old-token"],
      ["https://authn.test", "rotated-token"],
    ]);
  });

  it("rejects a 401 when refresh confirms this is no longer the same sign-in", async () => {
    hostsMock.mockResolvedValue({ kind: "unauthorized", status: 401 });
    const refreshSignIn = vi.fn(async () => "not-own" as const);
    const changedCloud = taskCloudWithState(
      TASK_CLOUD_EMAIL,
      () => "original-token",
      async () => "valid",
      () => true,
      refreshSignIn,
      () => undefined,
    );

    const error = await rejection(() => readTaskHosts(changedCloud));
    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
    expect(hostsMock).toHaveBeenCalledTimes(1);
    expect(refreshSignIn).toHaveBeenCalledTimes(1);
  });

  it("does not refresh after a 403", async () => {
    hostsMock.mockResolvedValue({ kind: "unauthorized", status: 403 });
    const refreshSignIn = vi.fn(async () => "refreshed" as const);
    const cloud = taskCloudWithState(
      TASK_CLOUD_EMAIL,
      () => "current-token",
      async () => "valid",
      () => true,
      refreshSignIn,
      () => undefined,
    );

    const error = await rejection(() => readTaskHosts(cloud));
    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
    expect(hostsMock).toHaveBeenCalledTimes(1);
    expect(refreshSignIn).not.toHaveBeenCalled();
  });

  it("maps an unreachable sign-in refresh to AUTH_NETWORK", async () => {
    hostsMock.mockResolvedValue({ kind: "unauthorized", status: 401 });
    const refreshSignIn = vi.fn(async () => "unreachable" as const);
    const cloud = taskCloudWithState(
      TASK_CLOUD_EMAIL,
      () => "current-token",
      async () => "valid",
      () => true,
      refreshSignIn,
      () => undefined,
    );

    const error = await rejection(() => readTaskHosts(cloud));
    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_NETWORK);
    expect(hostsMock).toHaveBeenCalledTimes(1);
    expect(refreshSignIn).toHaveBeenCalledTimes(1);
  });

  it("maps a committed but still-pending refresh to AUTH_NETWORK without losing the account", async () => {
    hostsMock.mockResolvedValue({ kind: "unauthorized", status: 401 });
    const refreshSignIn = vi.fn(
      async (
        _refused: string,
        _signal: AbortSignal,
        stillNeeded: () => boolean,
      ) => {
        expect(stillNeeded()).toBe(true);
        return "pending" as const;
      },
    );
    const cloud = taskCloudWithState(
      TASK_CLOUD_EMAIL,
      () => "current-token",
      async () => "valid",
      () => true,
      refreshSignIn,
      () => undefined,
    );

    const error = await rejection(() => readTaskHosts(cloud));
    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_NETWORK);
    expect(hostsMock).toHaveBeenCalledTimes(1);
    expect(refreshSignIn).toHaveBeenCalledTimes(1);
    expect(await cloud.synchronize()).toBe("valid");
    expect(cloud.accountPresent()).toBe(true);
    expect(cloud.bearer()).toBe("current-token");
  });

  it("retries an in-flight 401 with a same-account bearer rotation without refreshing again", async () => {
    const rows = [hostRow("host-raced", "raced", {})];
    let token = "before-request";
    const refreshSignIn = vi.fn(async () => "refreshed" as const);
    hostsMock
      .mockImplementationOnce(async () => {
        token = "rotated-in-flight";
        return { kind: "unauthorized", status: 401 };
      })
      .mockResolvedValueOnce({ kind: "ok", response: { hosts: rows } });
    const cloud = taskCloudWithState(
      TASK_CLOUD_EMAIL,
      () => token,
      async () => "valid",
      () => true,
      refreshSignIn,
      () => undefined,
    );

    await expect(readTaskHosts(cloud)).resolves.toEqual(rows);
    expect(hostsMock.mock.calls).toEqual([
      ["https://authn.test", "before-request"],
      ["https://authn.test", "rotated-in-flight"],
    ]);
    expect(refreshSignIn).not.toHaveBeenCalled();
  });

  it("fails after the retry also receives 401", async () => {
    let token = "old-token";
    const refreshSignIn = vi.fn(async () => {
      token = "rotated-token";
      return "refreshed" as const;
    });
    hostsMock
      .mockResolvedValueOnce({ kind: "unauthorized", status: 401 })
      .mockResolvedValueOnce({ kind: "unauthorized", status: 401 });
    const rotatingCloud = taskCloudWithState(
      TASK_CLOUD_EMAIL,
      () => token,
      async () => "valid",
      () => true,
      refreshSignIn,
      () => undefined,
    );

    const error = await rejection(() => readTaskHosts(rotatingCloud));
    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
    expect(refreshSignIn).toHaveBeenCalledTimes(1);
    expect(hostsMock.mock.calls).toEqual([
      ["https://authn.test", "old-token"],
      ["https://authn.test", "rotated-token"],
    ]);
  });

  it("retries a directory 401 on the newest same-user bearer after the refresh retry", async () => {
    let token = "sign-in-A";
    const refreshSignIn = vi.fn(async () => {
      token = "sign-in-B";
      return "refreshed" as const;
    });
    hostsMock
      .mockResolvedValueOnce({ kind: "unauthorized", status: 401 })
      .mockImplementationOnce(async () => {
        token = "sign-in-C";
        return { kind: "unauthorized", status: 401 };
      });
    const cloud = taskCloudWithState(
      TASK_CLOUD_EMAIL,
      () => token,
      async () => "valid",
      () => true,
      refreshSignIn,
      () => undefined,
    );

    const error = await rejection(() => readTaskHosts(cloud));
    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_NETWORK);
    expect(hostsMock.mock.calls).toEqual([
      ["https://authn.test", "sign-in-A"],
      ["https://authn.test", "sign-in-B"],
    ]);
    expect(refreshSignIn).toHaveBeenCalledTimes(1);
  });
});

describe("waitForTaskHost deadline", () => {
  it("shares its deadline signal with directory reads and sign-in refresh", async () => {
    const row = hostRow("host-ready", "ready", {});
    let token = "before-refresh";
    const refreshSignIn = vi.fn(
      async (
        _refused: string,
        _signal: AbortSignal,
        stillNeeded: () => boolean,
      ) => {
        expect(stillNeeded()).toBe(true);
        token = "after-refresh";
        return "refreshed" as const;
      },
    );
    hostsWithSignalMock
      .mockResolvedValueOnce({ kind: "unauthorized", status: 401 })
      .mockResolvedValueOnce({ kind: "ok", response: { hosts: [row] } });
    const cloud = taskCloudWithState(
      TASK_CLOUD_EMAIL,
      () => token,
      async () => "valid",
      () => true,
      refreshSignIn,
      () => undefined,
    );

    await expect(waitForTaskHost(cloud, row.hostId)).resolves.toEqual(row);

    const signal = hostsWithSignalMock.mock.calls[0]?.[2];
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(hostsWithSignalMock.mock.calls).toEqual([
      ["https://authn.test", "before-refresh", signal],
      ["https://authn.test", "after-refresh", signal],
    ]);
    expect(refreshSignIn).toHaveBeenCalledWith(
      "before-refresh",
      signal,
      expect.any(Function),
    );
    expect(refreshSignIn.mock.calls[0]?.[2]()).toBe(true);
    expect(refreshSignIn.mock.calls[0]?.[1].aborted).toBe(false);
    expect(signal?.aborted).toBe(false);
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
  it("marks a local preflight sign-in failure as no-request", async () => {
    let syncs = 0;
    const cloud = taskCloudWithState(
      TASK_CLOUD_EMAIL,
      () => "signed-in-token",
      async () => {
        syncs += 1;
        return syncs === 1 ? "valid" : "transient";
      },
      () => true,
      async () => "not-own",
      () => undefined,
    );
    endpointMock.mockResolvedValue(HOST_ENDPOINT);
    const placement = await openTaskPlacement(
      cloud,
      hostRow(HOST_ENDPOINT.hostId, "local", {}),
    );

    const error = await rejection(() =>
      placement.request(
        "agent.listHarnessModels",
        MODEL_REQUEST,
        PLAIN_DISPATCH,
      ),
    );

    expect(error.code).toBe(CLI_ERROR_CODES.AUTH_NETWORK);
    expect(hostRpcWroteNoRequest(error)).toBe(true);
    expect(placedRpcMock).not.toHaveBeenCalled();
    placement.close();
  });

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
