import { beforeEach, describe, expect, it, vi } from "vitest";
import { CLI_ERROR_CODES } from "../../../runner/errors";
import type { ServiceController } from "../../index";
import { serviceLabelFor } from "../../label";
import {
  createWindowsController,
  type ProcessRunner as WindowsProcessRunner,
} from "../windows";

// A staged update's stop over a live host, through the real platform
// controller and the real claim code. The host answers `update-unverified`;
// the service manager, the task end and the kill sweep must never run. The
// claim the host saw is read off the wire.

const fake = vi.hoisted(() => ({
  claims: [] as Record<string, unknown>[],
}));

vi.mock("../../../internal/host-rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../internal/host-rpc")>()),
  callHostRpcAtEndpoint: async (
    _method: string,
    params: Record<string, unknown>,
  ) => {
    fake.claims.push(params);
    return { denied: "update-unverified" };
  },
}));

vi.mock("../../../host/pid-metadata", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../host/pid-metadata")>();
  return {
    ...actual,
    readHostPidMetadata: async () => ({
      pid: process.pid,
      hostId: "host-test",
      websocketUrl: "ws://127.0.0.1:53123/rpc",
      version: "2.0.0",
      startedAt: "2026-01-01T00:00:00.000Z",
      processStartIdentity: null,
      processStartIdentityRead: "absent" as const,
    }),
  };
});

vi.mock("../../mutation-authority", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../mutation-authority")>()),
  verifyServiceMutationAuthority: async () => {},
  verifyServiceStopTarget: async () => {},
}));

vi.mock("../../../logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../logger")>()),
  createCliLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

const label = serviceLabelFor("production");

interface Recorded {
  readonly command: string;
  readonly args: readonly string[];
}

const ok = { stdout: "", stderr: "", exitCode: 0 };

function isWindowsScan({ command, args }: Recorded): boolean {
  return (
    command === "powershell.exe" &&
    args.some((arg) => arg.includes("Get-CimInstance Win32_Process"))
  );
}

async function stagedStop(controller: ServiceController): Promise<unknown> {
  return controller.stop(label, { force: false, stagedUpdate: true }).then(
    () => null,
    (error: unknown) => error,
  );
}

function expectUpdateClaimRefused(refusal: unknown): void {
  expect(refusal).toMatchObject({
    code: CLI_ERROR_CODES.HOST_UPDATE_UNVERIFIED,
  });
  expect(fake.claims).toHaveLength(1);
  expect(fake.claims[0]).toMatchObject({
    intent: "restart",
    restartCause: "update",
  });
}

beforeEach(() => {
  fake.claims = [];
});

describe("a staged update stop refused by the host", () => {
  describe("Windows", () => {
    const slotHostTable = JSON.stringify([
      {
        ProcessId: 100,
        ParentProcessId: 1,
        ClaimedParentProcessId: 1,
        Created: 0,
        Slot: true,
      },
    ]);

    it("asks the host outright and ends no task and kills nothing", async () => {
      const calls: Recorded[] = [];
      const runner: WindowsProcessRunner = async (command, args) => {
        calls.push({ command, args });
        return isWindowsScan({ command, args })
          ? { ...ok, stdout: slotHostTable }
          : ok;
      };

      const refusal = await stagedStop(
        createWindowsController(runner, { now: () => 0 }),
      );

      expectUpdateClaimRefused(refusal);
      expect(calls.filter((call) => !isWindowsScan(call))).toEqual([]);
    });

    it("holds the claim for the sweep and still refuses before the task end and the kill", async () => {
      const calls: Recorded[] = [];
      const runner: WindowsProcessRunner = async (command, args) => {
        calls.push({ command, args });
        if (isWindowsScan({ command, args })) {
          throw new Error("process table unavailable");
        }
        return ok;
      };

      const refusal = await stagedStop(
        createWindowsController(runner, { now: () => 0 }),
      );

      expectUpdateClaimRefused(refusal);
      expect(calls.filter((call) => !isWindowsScan(call))).toEqual([]);
    });
  });
});
