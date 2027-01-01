import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  HostMethodVersionUnsatisfiedError,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostPidMetadata } from "../../host/pid-metadata";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const readStatus = vi.hoisted(() => vi.fn());
vi.mock("../../internal/host-rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../internal/host-rpc")>()),
  callHostRpcAtExplicitEndpoint: readStatus,
}));

vi.mock("../../service/platforms/linux", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../service/platforms/linux")>();
  return {
    ...actual,
    linuxRemovalState: () => Promise.resolve("absent" as const),
  };
});

import { ownProcessStartIdentity } from "../../store/process-identity";
import { hostHomeDir, hostPidMetadataPath } from "../../store/paths";
import { hostRemovalCheckCommand } from "../host-removal-check";
import { makeCtx } from "./command-test-support";

type StatusCounts = Pick<
  ResponseOfMethod<HostRpcRegistry, "host.status">,
  "busy" | "busySessionCount" | "busyBreakdown" | "sessions"
>;

// Above every platform's pid range, so no process answers to it.
const EXITED_PID = 2_000_000_001;

const NOTHING_BUSY = {
  workingAgents: 0,
  activeTerminalAgents: 0,
  busyTerminals: 0,
  shells: 0,
  scheduledWakes: 0,
};
const IDLE: StatusCounts = {
  busy: false,
  busySessionCount: 0,
  busyBreakdown: NOTHING_BUSY,
  sessions: { agents: [], terminals: [] },
};

const TERMINAL = { taskId: "task-1", sessionId: "terminal-1", name: "zsh" };
const WAITING_AGENT = {
  kind: "chat" as const,
  taskId: "task-1",
  sessionId: "chat-1",
  name: "Nightly report",
  working: false,
};

/** This test process stands in for the running host. */
function publishHost(overrides: Partial<HostPidMetadata>): void {
  const metadata: HostPidMetadata = {
    pid: process.pid,
    hostId: "host-under-test",
    version: "1.9.0",
    websocketUrl: "ws://127.0.0.1:51234/rpc",
    startedAt: "2026-07-12T00:00:00.000Z",
    processStartIdentity: ownProcessStartIdentity(),
    processStartIdentityRead: "present",
    layer0: null,
    layer0Slot: null,
    ...overrides,
  };
  const path = hostPidMetadataPath("production");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(metadata));
}

async function check(): Promise<unknown> {
  return (await hostRemovalCheckCommand(makeCtx())).data;
}

beforeEach(() => {
  rmSync(hostHomeDir("production"), { recursive: true, force: true });
  readStatus.mockReset();
  readStatus.mockResolvedValue(IDLE);
});

describe("host status --removal-check", () => {
  it("reports stopped when nothing is published", async () => {
    await expect(check()).resolves.toEqual({ kind: "stopped" });
  });

  it("reports stopped over the record of a host that has exited", async () => {
    publishHost({
      pid: EXITED_PID,
      processStartIdentity: "linux:fixture-boot 44",
    });

    await expect(check()).resolves.toEqual({ kind: "stopped" });
  });

  it("lists an idle terminal of the running host, and asks only a host that checks for removal", async () => {
    publishHost({});
    readStatus.mockResolvedValue({
      ...IDLE,
      sessions: { agents: [], terminals: [TERMINAL] },
    });

    await expect(check()).resolves.toEqual({
      kind: "running",
      hostId: "host-under-test",
      shells: 0,
      busy: false,
      sessions: { agents: [], terminals: [TERMINAL] },
    });
    expect(readStatus).toHaveBeenCalledExactlyOnceWith(
      "host.status",
      {},
      {
        hostId: "host-under-test",
        websocketUrl: "ws://127.0.0.1:51234/rpc",
      },
      expect.objectContaining({
        requiredHostMethodVersion: {
          method: "lifecycle.claimShutdown",
          version: { major: 1, minor: 4 },
        },
      }),
    );
  });

  it.each([
    { state: "an otherwise idle host", busy: false, agents: [] },
    { state: "a busy host", busy: true, agents: [] },
  ])(
    "does not label an agent waiting for its next wake as running on $state",
    async ({ busy, agents }) => {
      publishHost({});
      readStatus.mockResolvedValue({
        ...IDLE,
        busy,
        sessions: { agents: [WAITING_AGENT], terminals: [] },
      });

      await expect(check()).resolves.toMatchObject({
        kind: "running",
        busy,
        sessions: { agents },
      });
    },
  );

  it("lists confirmed work while omitting an agent waiting for its next wake", async () => {
    publishHost({});
    readStatus.mockResolvedValue({
      ...IDLE,
      busy: true,
      sessions: {
        agents: [
          WAITING_AGENT,
          {
            ...WAITING_AGENT,
            sessionId: "chat-2",
            name: "Fix release notes",
            working: true,
          },
        ],
        terminals: [],
      },
    });

    await expect(check()).resolves.toMatchObject({
      kind: "running",
      busy: true,
      sessions: {
        agents: [
          expect.objectContaining({
            sessionId: "chat-2",
            name: "Fix release notes",
            working: true,
          }),
        ],
      },
    });
  });

  it.each<{ missing: string; report: StatusCounts }>([
    { missing: "sessions", report: { ...IDLE, sessions: null } },
    {
      missing: "shells",
      report: { ...IDLE, busyBreakdown: { ...NOTHING_BUSY, shells: null } },
    },
    { missing: "work", report: { ...IDLE, busySessionCount: null } },
  ])(
    "reports unknown, never none, when the host left out its $missing count",
    async ({ report }) => {
      publishHost({});
      readStatus.mockResolvedValue(report);

      await expect(check()).resolves.toEqual({ kind: "unknown" });
    },
  );

  it("reports unknown when the host does not answer", async () => {
    publishHost({});
    readStatus.mockRejectedValue(new Error("dial failed"));

    await expect(check()).resolves.toEqual({ kind: "unknown" });
  });

  it("reports unknown when another host replaces it during the read", async () => {
    publishHost({});
    readStatus.mockImplementation(async () => {
      publishHost({ startedAt: "2026-07-12T00:05:00.000Z" });
      return IDLE;
    });

    await expect(check()).resolves.toEqual({ kind: "unknown" });
  });

  it("reports older for a host that predates the removal check", async () => {
    publishHost({});
    readStatus.mockRejectedValue(
      new HostMethodVersionUnsatisfiedError({
        requirement: {
          method: "lifecycle.claimShutdown",
          version: { major: 1, minor: 4 },
        },
        negotiated: { major: 1, minor: 3 },
        requestId: "removal-check",
        method: "host.status",
        hostId: "host-under-test",
      }),
    );

    await expect(check()).resolves.toEqual({ kind: "older" });
  });
});
