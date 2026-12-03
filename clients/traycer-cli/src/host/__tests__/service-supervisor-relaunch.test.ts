import { link, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import type { SupervisorRecord } from "@traycer/protocol/config/supervisor-record";
import { ownPidStartFingerprintAsync } from "@traycer/protocol/config/credentials-lock";
import { recordClaimPath } from "@traycer/protocol/config/record-claim";

const relaunchListing = vi.hoisted(() => ({
  directory: "",
  restore: null as (() => Promise<void>) | null,
  restored: false,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readdir: async (...args: Parameters<typeof actual.readdir>) => {
      const entries = await actual.readdir(...args);
      const restore = relaunchListing.restore;
      if (restore !== null && args[0] === relaunchListing.directory) {
        relaunchListing.restore = null;
        await restore();
        relaunchListing.restored = true;
      }
      return entries;
    },
  };
});

// `findLiveServiceSupervisor` (host/service-supervisor-relaunch.ts, NEW for
// the crash-relaunch race with `host ensure`) narrows `readLiveSupervisorRun` to "the
// SERVICE's own supervisor" - an admission of `granted` or `unattended`. A
// `foreground` run (`traycer host start` by hand) is a different question
// and must take the ordinary path, which is the one control this suite
// exists to pin.

const homeRef = vi.hoisted(() => ({ current: "" }));
vi.mock("../../store/paths", () => ({
  hostHomeDir: () => homeRef.current,
}));
vi.mock("../incumbent-check", () => ({
  findLiveIncumbentHost: async () => null,
}));

import { readProcessStartIdentity } from "../../store/process-identity";
import {
  writeSupervisorRecords,
  type SupervisorRunState,
} from "../lifecycle-files";
import { readLiveSupervisorRun } from "../live-supervisor-run";
import {
  findLiveServiceSupervisor,
  SUPERVISOR_RELAUNCH_WAIT_MS,
  waitForSupervisorRelaunch,
} from "../service-supervisor-relaunch";

const roots: string[] = [];

async function freshHome(): Promise<string> {
  const root = await mkdtemp(
    join(tmpdir(), "service-supervisor-relaunch-test-"),
  );
  roots.push(root);
  return join(root, "host-home");
}

afterEach(async () => {
  vi.useRealTimers();
  relaunchListing.directory = "";
  relaunchListing.restore = null;
  relaunchListing.restored = false;
  homeRef.current = "";
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

function sampleRecord(pid: number): SupervisorRecord {
  return {
    v: 1,
    pid,
    cliVersion: "1.0.0",
    capabilities: [],
    startedAt: new Date().toISOString(),
    startIdentity: null,
    admittedAs: null,
  };
}

function sampleRunState(
  pid: number,
  admission: SupervisorRunState["admission"],
  identity: ProcessStartIdentity | null,
): SupervisorRunState {
  return {
    v: 1,
    supervisorPid: pid,
    supervisorStartIdentity: identity,
    admission,
    origin: null,
    adopted: false,
    lastPresence: null,
    updatedAt: new Date().toISOString(),
  };
}

async function writePairedRecords(
  hostHomeDir: string,
  pid: number,
  admission: SupervisorRunState["admission"],
  identity: ProcessStartIdentity | null,
): Promise<void> {
  homeRef.current = hostHomeDir;
  await writeSupervisorRecords("production", {
    record: sampleRecord(pid),
    runState: sampleRunState(pid, admission, identity),
  });
}

describe("findLiveServiceSupervisor", () => {
  it("finds the supervisor when admission is granted", async () => {
    const hostHomeDir = await freshHome();
    const identity = readProcessStartIdentity(process.pid);
    await writePairedRecords(hostHomeDir, process.pid, "granted", identity);

    expect(await findLiveServiceSupervisor("production")).toEqual({
      supervisorPid: process.pid,
    });
  });

  it("finds the supervisor when admission is unattended", async () => {
    const hostHomeDir = await freshHome();
    const identity = readProcessStartIdentity(process.pid);
    await writePairedRecords(hostHomeDir, process.pid, "unattended", identity);

    expect(await findLiveServiceSupervisor("production")).toEqual({
      supervisorPid: process.pid,
    });
  });

  // Dropping the `=== "foreground"` check in `findLiveServiceRelaunch`
  // would make this row `{ supervisorPid: process.pid }` instead of `null`,
  // even though `readLiveSupervisorRun` genuinely found a live run - the two
  // assertions in one test pin exactly that distinction, not merely "returns
  // null for some reason".
  it("returns null for a foreground admission even though readLiveSupervisorRun still finds it", async () => {
    const hostHomeDir = await freshHome();
    const identity = readProcessStartIdentity(process.pid);
    await writePairedRecords(hostHomeDir, process.pid, "foreground", identity);

    expect(await readLiveSupervisorRun("production")).toMatchObject({
      supervisorPid: process.pid,
      admission: "foreground",
    });
    expect(await findLiveServiceSupervisor("production")).toBeNull();
  });

  it("returns null when no record exists - a parked supervisor exits before admission and writes no record", async () => {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;

    expect(await findLiveServiceSupervisor("production")).toBeNull();
  });

  it("finds the live supervisor after a claimed-aside record is put back on the first poll", async () => {
    const hostHomeDir = await freshHome();
    await writePairedRecords(
      hostHomeDir,
      process.pid,
      "granted",
      readProcessStartIdentity(process.pid),
    );
    const recordPath = join(hostHomeDir, "supervisor.json");
    const claimPath = recordClaimPath(recordPath, "release", {
      pid: process.pid,
      fingerprint: await ownPidStartFingerprintAsync(),
    });
    await rename(recordPath, claimPath);

    relaunchListing.directory = hostHomeDir;
    relaunchListing.restore = async () => {
      await link(claimPath, recordPath);
      await rm(claimPath);
    };
    const pending = findLiveServiceSupervisor("production");

    await expect(pending).resolves.toEqual({ supervisorPid: process.pid });
    expect(relaunchListing.restored).toBe(true);
  });

  it("stops waiting when an in-motion supervisor record outlasts the relaunch bound", async () => {
    const hostHomeDir = await freshHome();
    await writePairedRecords(
      hostHomeDir,
      process.pid,
      "granted",
      readProcessStartIdentity(process.pid),
    );
    const recordPath = join(hostHomeDir, "supervisor.json");
    await rename(
      recordPath,
      recordClaimPath(recordPath, "release", {
        pid: process.pid,
        fingerprint: await ownPidStartFingerprintAsync(),
      }),
    );
    expect(await readLiveSupervisorRun("production")).toBe("in-motion");

    vi.useFakeTimers();
    const pending = findLiveServiceSupervisor("production");
    await vi.advanceTimersByTimeAsync(SUPERVISOR_RELAUNCH_WAIT_MS);

    await expect(pending).resolves.toBeNull();
    vi.useRealTimers();
  });
});

describe("waitForSupervisorRelaunch", () => {
  it("times out within its own deadline over a record that stays in motion, and never calls that supervisor gone", async () => {
    const hostHomeDir = await freshHome();
    await writePairedRecords(
      hostHomeDir,
      process.pid,
      "granted",
      readProcessStartIdentity(process.pid),
    );
    const recordPath = join(hostHomeDir, "supervisor.json");
    await rename(
      recordPath,
      recordClaimPath(recordPath, "release", {
        pid: process.pid,
        fingerprint: await ownPidStartFingerprintAsync(),
      }),
    );
    let now = 0;
    const slept: number[] = [];

    await expect(
      waitForSupervisorRelaunch("production", {
        now: () => now,
        sleep: async (ms) => {
          slept.push(ms);
          now += ms;
        },
        waitMs: 1_000,
        pollIntervalMs: 500,
      }),
    ).resolves.toEqual({ kind: "timed-out" });
    expect(slept).toEqual([500, 500]);
  });
});
