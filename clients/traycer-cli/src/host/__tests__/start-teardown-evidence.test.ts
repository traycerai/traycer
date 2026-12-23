import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { readHostTeardownProcesses } from "@traycer-clients/shared/host-lifecycle";
import {
  verifyUpdateMutationCapability,
  withSupervisorRelaunchContender,
} from "@traycer-clients/shared/host-update";
import type { HostPidMetadata } from "../pid-metadata";
import { hostHomeDir } from "../../store/paths";
import {
  resetTeardownReceiptAfterStart,
  retireExitedTeardownProcessesForStart,
} from "../start-teardown-evidence";

const fixture = vi.hoisted(() => ({
  home: "",
  pooled: false,
  readPid: vi.fn(),
  processVerdict: vi.fn(),
  reachability: vi.fn(),
}));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const { mkdtempSync } = await import("node:fs");
  const { join: joinPath } = await import("node:path");
  if (fixture.home === "") {
    fixture.home = mkdtempSync(
      joinPath(actual.tmpdir(), "traycer-start-teardown-"),
    );
  }
  return { ...actual, homedir: () => fixture.home };
});
vi.mock("node:timers/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:timers/promises")>()),
  setTimeout: async () => undefined,
}));
vi.mock("../pid-metadata", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../pid-metadata")>()),
  readHostPidMetadataEvidence: fixture.readPid,
}));
vi.mock("../../store/process-identity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../store/process-identity")>()),
  getPublishedProcessIdentityVerdict: fixture.processVerdict,
}));
vi.mock("@traycer-clients/shared/host-client/host-activity-probe", () => ({
  probeHostReachable: fixture.reachability,
}));
vi.mock("../../store/dev-desktop-slot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../store/dev-desktop-slot")>()),
  devDesktopSlotForEnvironment: () => (fixture.pooled ? "slot-a" : null),
}));

const ATTEMPT_ID = "test-startup-attempt";
const acquired = { status: "acquired", attemptId: ATTEMPT_ID } as const;
const holder: HostPidMetadata = {
  pid: 4242,
  hostId: "test-slot",
  version: "1.5.4",
  websocketUrl: "ws://127.0.0.1:50900/rpc",
  startedAt: "2026-11-29T12:00:00.000Z",
  processStartIdentity: "linux:fixture-boot 65",
  processStartIdentityRead: "present",
  layer0: acquired,
  layer0Slot: null,
};

beforeEach(async () => {
  vi.resetAllMocks();
  fixture.pooled = false;
  fixture.processVerdict.mockResolvedValue("current");
  fixture.reachability.mockResolvedValue(true);
  await rm(hostHomeDir("production"), { recursive: true, force: true });
});

afterAll(async () => rm(fixture.home, { recursive: true, force: true }));

async function arrangeUnreadable(
  environment: "production" | "dev",
  host: HostPidMetadata,
): Promise<string> {
  const home = hostHomeDir(environment);
  expect(home.startsWith(fixture.home)).toBe(true);
  await mkdir(home, { recursive: true });
  const receipt = join(home, "teardown-processes.json");
  await writeFile(receipt, "{");
  await writeFile(join(home, "holder.json"), JSON.stringify(host));
  fixture.readPid.mockResolvedValue({ kind: "read", metadata: host });
  return receipt;
}

it("resets unreadable evidence after this start is live and has acquired the slot lock", async () => {
  await arrangeUnreadable("production", holder);
  await resetTeardownReceiptAfterStart("production", ATTEMPT_ID, () => false);
  expect(await readHostTeardownProcesses(hostHomeDir("production"))).toEqual([
    { pid: holder.pid, startIdentity: holder.processStartIdentity },
  ]);
  expect(fixture.reachability).toHaveBeenCalledWith(holder.websocketUrl);
});

it("does not reset from the dev identity-home verdict while the slot lock is degraded", async () => {
  fixture.pooled = true;
  const receipt = await arrangeUnreadable("dev", {
    ...holder,
    layer0Slot: null,
  });
  let ended = false;
  fixture.readPid.mockImplementation(async () => {
    ended = true;
    return { kind: "read", metadata: holder };
  });
  await resetTeardownReceiptAfterStart("dev", ATTEMPT_ID, () => ended);
  expect(await readFile(receipt, "utf8")).toBe("{");
  expect(fixture.reachability).not.toHaveBeenCalled();
});

it("does not reset when pid.json says the slot lock is degraded, though holder.json names the same process", async () => {
  // A host that started without the lock writes a holder.json naming itself
  // at the start of its boot; that record is not the slot lock.
  const receipt = await arrangeUnreadable("production", {
    ...holder,
    layer0: {
      status: "degraded",
      attemptId: ATTEMPT_ID,
      cause: "lock-path-invalid",
      evidence: "kernel lifecycle lock acquisition was not determinable",
    },
  });
  await writeFile(
    join(hostHomeDir("production"), "holder.json"),
    JSON.stringify({
      pid: holder.pid,
      startedAt: holder.startedAt,
      processStartIdentity: holder.processStartIdentity,
      degraded: {
        cause: "lock-path-invalid",
        evidence: "kernel lifecycle lock acquisition was not determinable",
      },
      folder: { dev: "16777234", ino: "8590012345" },
    }),
  );
  let polls = 0;
  await resetTeardownReceiptAfterStart("production", ATTEMPT_ID, () => {
    polls += 1;
    return polls > 3;
  });
  expect(await readFile(receipt, "utf8")).toBe("{");
  expect(fixture.reachability).not.toHaveBeenCalled();
});

it("rechecks the exact published slot instance after acquiring the canonical lock", async () => {
  const receipt = await arrangeUnreadable("production", holder);
  fixture.reachability.mockImplementationOnce(async () => {
    fixture.readPid.mockResolvedValue({
      kind: "read",
      metadata: { ...holder, pid: 4250 },
    });
    return true;
  });
  await expect(
    resetTeardownReceiptAfterStart("production", ATTEMPT_ID, () => false),
  ).rejects.toThrow("The newly started slot lock holder changed");
  expect(await readFile(receipt, "utf8")).toBe("{");
});

it("retires dead and reused identities at startup while retaining live and indeterminate ones", async () => {
  const home = hostHomeDir("production");
  const receipt = await arrangeUnreadable("production", holder);
  const processes = [411, 412, 413, 414].map((pid) => ({
    pid,
    startIdentity: `linux:fixture-boot ${String(pid)}`,
  }));
  await writeFile(receipt, JSON.stringify({ v: 1, processes }));
  fixture.processVerdict.mockImplementation(async (pid: number) => {
    if (pid === 411) return "dead";
    if (pid === 412) return "mismatch";
    return pid === 413 ? "current" : "indeterminate";
  });
  const result = await withSupervisorRelaunchContender(
    {
      hostHomeDir: home,
      reason: "fixture-start",
      waitMs: 0,
      pollIntervalMs: 1,
      readInstalledIdentity: async () => null,
    },
    (capability) =>
      retireExitedTeardownProcessesForStart(capability, async () => {
        expect(
          (await verifyUpdateMutationCapability(capability, home)).kind,
        ).toBe("live");
      }),
  );
  expect(result).toMatchObject({ kind: "ran", result: "readable" });
  expect(await readHostTeardownProcesses(home)).toEqual(processes.slice(2));
});
