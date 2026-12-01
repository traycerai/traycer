/**
 * Host selection for `task create --host`: exact id, a unique name, an
 * ambiguous name that lists ids, no silent fallback, and team billing on a
 * local placement.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchRegisteredHostsViaHttp } from "../../../../shared/host-client/remote-fetcher";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import { resolveEndpoint } from "../host-rpc";
import {
  localTaskPlacement,
  openTaskPlacement,
  readTaskHosts,
  selectTaskHost,
} from "../task-placement";
import {
  hostRow,
  TASK_CLOUD_EMAIL,
  taskCloud,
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
    return { ...actual, fetchRegisteredHostsViaHttp: vi.fn() };
  },
);

const hostsMock = vi.mocked(fetchRegisteredHostsViaHttp);
const endpointMock = vi.mocked(resolveEndpoint);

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
