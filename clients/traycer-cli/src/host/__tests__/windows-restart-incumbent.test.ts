import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { recordClaimPath } from "@traycer/protocol/config/record-claim";

const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_USERPROFILE = process.env.USERPROFILE;
const ENVIRONMENT = "production";
let workHome: string;

beforeEach(async () => {
  workHome = mkdtempSync(join(tmpdir(), "restart-slot-test-"));
  osHome.current = workHome;
  process.env.HOME = workHome;
  process.env.USERPROFILE = workHome;
  vi.resetModules();
});

afterEach(() => {
  if (ORIGINAL_HOME === undefined) delete process.env.HOME;
  else process.env.HOME = ORIGINAL_HOME;
  if (ORIGINAL_USERPROFILE === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = ORIGINAL_USERPROFILE;
  rmSync(workHome, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function exitedPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", "process.exit(0)"]);
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", () => resolve());
  });
  if (child.pid === undefined) throw new Error("child process had no pid");
  return child.pid;
}

it("keeps the restart slot closed for either held record and opens it when both claims are stale", async () => {
  const { hostHomeDir } = await import("../../store/paths");
  const { supervisorRecordPath } =
    await import("@traycer/protocol/config/supervisor-record");
  const { supervisorRunStatePath } = await import("../lifecycle-files");
  const { windowsRestartSlotIsEmpty } =
    await import("../windows-restart-incumbent");
  const { ownPidStartFingerprintAsync } =
    await import("@traycer/protocol/config/credentials-lock");
  const home = hostHomeDir(ENVIRONMENT);
  const runPath = supervisorRunStatePath(ENVIRONMENT);
  const supervisorPath = supervisorRecordPath(home);
  mkdirSync(home, { recursive: true });
  const incumbent = { runtime: null, supervisor: null } as const;
  const fingerprint = await ownPidStartFingerprintAsync();
  const runClaim = recordClaimPath(runPath, "release", {
    pid: process.pid,
    fingerprint,
  });
  writeFileSync(runClaim, "held");
  expect(windowsRestartSlotIsEmpty(ENVIRONMENT, incumbent)).toBe(false);
  rmSync(runClaim);

  const supervisorClaim = recordClaimPath(supervisorPath, "release", {
    pid: process.pid,
    fingerprint,
  });
  writeFileSync(supervisorClaim, "held");
  expect(windowsRestartSlotIsEmpty(ENVIRONMENT, incumbent)).toBe(false);
  rmSync(supervisorClaim);

  const deadPid = await exitedPid();
  const staleRunClaim = recordClaimPath(runPath, "owed", {
    pid: deadPid,
    fingerprint: null,
  });
  const staleSupervisorClaim = recordClaimPath(supervisorPath, "inherit", {
    pid: deadPid,
    fingerprint: null,
  });
  writeFileSync(staleRunClaim, "stale");
  writeFileSync(staleSupervisorClaim, "stale");

  expect(windowsRestartSlotIsEmpty(ENVIRONMENT, incumbent)).toBe(true);
});
