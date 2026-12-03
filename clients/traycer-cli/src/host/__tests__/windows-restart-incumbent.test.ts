import { spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { recordClaimPath } from "@traycer/protocol/config/record-claim";
import { serializeDesktopPresence } from "@traycer/protocol/config/desktop-presence";
import { serializeSupervisorRecord } from "@traycer/protocol/config/supervisor-record";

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
  expect(actualFs.existsSync(supervisorPath)).toBe(true);
  expect(actualFs.existsSync(claim)).toBe(false);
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
  expect(actualFs.existsSync(second)).toBe(true);
  expect(actualFs.existsSync(first)).toBe(false);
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
  expect(actualFs.existsSync(next)).toBe(true);
  expect(actualFs.existsSync(departed)).toBe(false);
});

it("keeps the restart slot closed when a running supervisor puts its run state back after the gone one there was read", async () => {
  const { hostHomeDir } = await import("../../store/paths");
  const { supervisorRunStatePath } = await import("../lifecycle-files");
  const { windowsRestartSlotIsEmpty } =
    await import("../windows-restart-incumbent");
  mkdirSync(hostHomeDir(ENVIRONMENT), { recursive: true });
  const runPath = supervisorRunStatePath(ENVIRONMENT);
  const runState = (supervisorPid: number): string =>
    `${JSON.stringify({
      v: 1,
      supervisorPid,
      supervisorStartIdentity: null,
      admission: "unattended",
      origin: null,
      adopted: false,
      lastPresence: null,
      updatedAt: "2026-12-03T00:00:00.000Z",
    })}\n`;
  writeFileSync(runPath, runState(await exitedPid()));
  const incumbent = { runtime: null, supervisor: null } as const;
  expect(windowsRestartSlotIsEmpty(ENVIRONMENT, incumbent)).toBe(true);

  // The run state is at its name, so the first listing is the supervisor
  // record's.
  listing.before = () => writeFileSync(runPath, runState(process.pid));

  expect(windowsRestartSlotIsEmpty(ENVIRONMENT, incumbent)).toBe(false);
  expect(readFileSync(runPath, "utf8")).toBe(runState(process.pid));
});

it("counts a dead claimer's live owner's records as presence until the owner exits", async () => {
  const { hostHomeDir } = await import("../../store/paths");
  const { supervisorRecordPath } =
    await import("@traycer/protocol/config/supervisor-record");
  const {
    supervisorRunStatePath,
    readSupervisorRecordProvingAbsence,
    readSupervisorRunStateProvingAbsence,
    readDesktopPresenceProvingAbsence,
  } = await import("../lifecycle-files");
  const { windowsRestartSlotIsEmpty } =
    await import("../windows-restart-incumbent");
  const { readProcessStartIdentity } =
    await import("../../store/process-identity");
  const home = hostHomeDir(ENVIRONMENT);
  mkdirSync(home, { recursive: true });
  const owner = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
  });
  await new Promise<void>((resolve, reject) => {
    owner.once("spawn", () => resolve());
    owner.once("error", reject);
  });
  const killOwner = async (): Promise<void> => {
    if (owner.exitCode !== null || owner.signalCode !== null) return;
    const exited = new Promise<void>((resolve) =>
      owner.once("exit", () => resolve()),
    );
    owner.kill("SIGKILL");
    await exited;
  };
  try {
    const ownerPid = owner.pid;
    if (ownerPid === undefined) throw new Error("live owner has no pid");
    const identity = await readProcessStartIdentity(ownerPid);
    if (identity === null)
      throw new Error("could not read live owner's identity");
    const deadClaimer = await exitedPid();
    const runPath = supervisorRunStatePath(ENVIRONMENT);
    const supervisorPath = supervisorRecordPath(home);
    const presencePath = join(home, "desktop-presence.json");
    const runClaim = recordClaimPath(runPath, "release", {
      pid: deadClaimer,
      fingerprint: null,
    });
    const supervisorClaim = recordClaimPath(supervisorPath, "release", {
      pid: deadClaimer,
      fingerprint: null,
    });
    const slotIsEmpty = (): boolean =>
      windowsRestartSlotIsEmpty(ENVIRONMENT, {
        runtime: null,
        supervisor: null,
      });
    writeFileSync(
      runClaim,
      `${JSON.stringify(
        {
          v: 1,
          supervisorPid: ownerPid,
          supervisorStartIdentity: identity,
          admission: "unattended",
          origin: null,
          adopted: false,
          lastPresence: null,
          updatedAt: "2026-12-03T00:00:00.000Z",
        },
        null,
        2,
      )}\n`,
    );
    // Each claim has to keep the slot closed on its own.
    expect(slotIsEmpty()).toBe(false);
    const runText = readFileSync(runClaim);
    rmSync(runClaim);
    expect(slotIsEmpty()).toBe(true);
    writeFileSync(
      supervisorClaim,
      serializeSupervisorRecord({
        v: 1,
        pid: ownerPid,
        cliVersion: "0.0.0-test",
        capabilities: [],
        startedAt: "2026-12-03T00:00:00.000Z",
        startIdentity: identity,
        admittedAs: "service",
      }),
    );
    expect(slotIsEmpty()).toBe(false);
    writeFileSync(runClaim, runText);
    writeFileSync(
      recordClaimPath(presencePath, "release", {
        pid: deadClaimer,
        fingerprint: null,
      }),
      serializeDesktopPresence({
        v: 1,
        pid: ownerPid,
        processStartIdentity: identity,
        onExit: "stop",
        policyRev: 1,
        writtenAt: "2026-12-03T00:00:00.000Z",
      }),
    );

    expect(await readSupervisorRecordProvingAbsence(home)).toMatchObject({
      kind: "unreadable",
      cause: "record-claimed-aside",
    });
    expect(
      await readSupervisorRunStateProvingAbsence(ENVIRONMENT),
    ).toMatchObject({ kind: "unreadable", cause: "record-claimed-aside" });
    expect(await readDesktopPresenceProvingAbsence(ENVIRONMENT)).toMatchObject({
      kind: "unreadable",
      cause: "record-claimed-aside",
    });

    await killOwner();

    expect(await readSupervisorRecordProvingAbsence(home)).toEqual({
      kind: "absent",
    });
    expect(await readSupervisorRunStateProvingAbsence(ENVIRONMENT)).toEqual({
      kind: "absent",
    });
    expect(await readDesktopPresenceProvingAbsence(ENVIRONMENT)).toEqual({
      kind: "absent",
    });
    expect(slotIsEmpty()).toBe(true);
  } finally {
    await killOwner();
  }
});
