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

const listing = vi.hoisted(() => ({
  before: null as (() => void) | null,
  after: null as (() => void) | null,
}));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    readdirSync: (...args: Parameters<typeof actual.readdirSync>) => {
      listing.before?.();
      const entries = actual.readdirSync(...args);
      listing.after?.();
      return entries;
    },
  };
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
  listing.before = null;
  listing.after = null;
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

it("keeps the restart slot closed for a supervisor its claimer puts back between the first read and the claim listing", async () => {
  const { hostHomeDir } = await import("../../store/paths");
  const { supervisorRecordPath, serializeSupervisorRecord } =
    await import("@traycer/protocol/config/supervisor-record");
  const { windowsRestartSlotIsEmpty } =
    await import("../windows-restart-incumbent");
  const { ownPidStartFingerprintAsync } =
    await import("@traycer/protocol/config/credentials-lock");
  const actualFs = await vi.importActual<typeof import("node:fs")>("node:fs");
  const home = hostHomeDir(ENVIRONMENT);
  const supervisorPath = supervisorRecordPath(home);
  mkdirSync(home, { recursive: true });
  const claim = recordClaimPath(supervisorPath, "release", {
    pid: process.pid,
    fingerprint: await ownPidStartFingerprintAsync(),
  });
  writeFileSync(
    claim,
    serializeSupervisorRecord({
      v: 1,
      pid: process.pid,
      cliVersion: "0.0.0-test",
      capabilities: [],
      startedAt: "2026-09-24T00:00:00.000Z",
      startIdentity: null,
      admittedAs: "service",
    }),
  );
  // The run state's listing comes first; the put-back lands at the
  // supervisor record's.
  let listings = 0;
  listing.before = () => {
    listings += 1;
    if (listings !== 2) return;
    actualFs.linkSync(claim, supervisorPath);
    actualFs.rmSync(claim);
  };

  expect(
    windowsRestartSlotIsEmpty(ENVIRONMENT, { runtime: null, supervisor: null }),
  ).toBe(false);
  expect(listings).toBe(2);
});

it("keeps the restart slot closed for a supervisor one claimer puts back before the listing and another claims after", async () => {
  const { hostHomeDir } = await import("../../store/paths");
  const { supervisorRecordPath, serializeSupervisorRecord } =
    await import("@traycer/protocol/config/supervisor-record");
  const { windowsRestartSlotIsEmpty } =
    await import("../windows-restart-incumbent");
  const { ownPidStartFingerprintAsync } =
    await import("@traycer/protocol/config/credentials-lock");
  const actualFs = await vi.importActual<typeof import("node:fs")>("node:fs");
  const home = hostHomeDir(ENVIRONMENT);
  const supervisorPath = supervisorRecordPath(home);
  mkdirSync(home, { recursive: true });
  const holder = {
    pid: process.pid,
    fingerprint: await ownPidStartFingerprintAsync(),
  };
  const first = recordClaimPath(supervisorPath, "release", holder);
  const second = recordClaimPath(supervisorPath, "owed", holder);
  writeFileSync(
    first,
    serializeSupervisorRecord({
      v: 1,
      pid: process.pid,
      cliVersion: "0.0.0-test",
      capabilities: [],
      startedAt: "2026-09-24T00:00:00.000Z",
      startIdentity: null,
      admittedAs: "service",
    }),
  );
  // The run state's listing comes first; both claimers act around the
  // supervisor record's.
  let listings = 0;
  listing.before = () => {
    listings += 1;
    if (listings !== 2) return;
    actualFs.linkSync(first, supervisorPath);
    actualFs.rmSync(first);
  };
  listing.after = () => {
    if (listings !== 2) return;
    actualFs.renameSync(supervisorPath, second);
  };

  expect(
    windowsRestartSlotIsEmpty(ENVIRONMENT, { runtime: null, supervisor: null }),
  ).toBe(false);
  expect(listings).toBe(2);
});

it("keeps the restart slot closed when a listed supervisor claimer puts the record back and exits and another claims it before the claimer is judged", async () => {
  const { hostHomeDir } = await import("../../store/paths");
  const { supervisorRecordPath, serializeSupervisorRecord } =
    await import("@traycer/protocol/config/supervisor-record");
  const { windowsRestartSlotIsEmpty } =
    await import("../windows-restart-incumbent");
  const { ownPidStartFingerprintAsync } =
    await import("@traycer/protocol/config/credentials-lock");
  const actualFs = await vi.importActual<typeof import("node:fs")>("node:fs");
  const home = hostHomeDir(ENVIRONMENT);
  const supervisorPath = supervisorRecordPath(home);
  mkdirSync(home, { recursive: true });
  const departed = recordClaimPath(supervisorPath, "release", {
    pid: await exitedPid(),
    fingerprint: null,
  });
  const next = recordClaimPath(supervisorPath, "owed", {
    pid: process.pid,
    fingerprint: await ownPidStartFingerprintAsync(),
  });
  writeFileSync(
    departed,
    serializeSupervisorRecord({
      v: 1,
      pid: process.pid,
      cliVersion: "0.0.0-test",
      capabilities: [],
      startedAt: "2026-09-24T00:00:00.000Z",
      startIdentity: null,
      admittedAs: "service",
    }),
  );
  // The run state's listing comes first; both claimers act right after the
  // supervisor record's first listing.
  let listings = 0;
  listing.before = () => {
    listings += 1;
  };
  listing.after = () => {
    if (listings !== 2) return;
    actualFs.linkSync(departed, supervisorPath);
    actualFs.rmSync(departed);
    actualFs.renameSync(supervisorPath, next);
  };

  expect(
    windowsRestartSlotIsEmpty(ENVIRONMENT, { runtime: null, supervisor: null }),
  ).toBe(false);
});
