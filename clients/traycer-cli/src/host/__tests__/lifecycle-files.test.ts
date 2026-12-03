import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawn } from "node:child_process";
import type { FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseHostLifecyclePolicyText } from "@traycer/protocol/config/host-lifecycle-policy";
import type { RegularFileNoFollowRead } from "@traycer/protocol/config/host-update-attempt-fs";
import {
  readRecordProvingAbsence,
  recordClaimPath,
} from "@traycer/protocol/config/record-claim";
import {
  formatDarwinProcessStartIdentity,
  type ProcessStartIdentity,
} from "@traycer/protocol/host/lifecycle/process-start-identity";
import type { SupervisorRecords } from "../lifecycle-files";

// `store/paths` binds its home root from `os.homedir()` at module load. Keep
// the environment mutation below, but redirect `homedir()` too - copied from
// `src/doctor/__tests__/engine-service-stopped.test.ts`.
const osHome = vi.hoisted(() => ({ current: "" }));
const renameWindow = vi.hoisted(() => ({
  target: null as string | null,
  replacement: "",
  intercepted: false,
  proof: null as RegularFileNoFollowRead | null,
}));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_USERPROFILE = process.env.USERPROFILE;

let workHome: string;

beforeEach(async () => {
  workHome = mkdtempSync(join(tmpdir(), "traycer-lifecycle-files-test-"));
  osHome.current = workHome;
  process.env.HOME = workHome;
  process.env.USERPROFILE = workHome;
  vi.resetModules();
  const { hostHomeDir } = await import("../../store/paths");
  expect(hostHomeDir("production").startsWith(workHome)).toBe(true);
});

afterEach(() => {
  if (ORIGINAL_HOME === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = ORIGINAL_HOME;
  }
  if (ORIGINAL_USERPROFILE === undefined) {
    delete process.env.USERPROFILE;
  } else {
    process.env.USERPROFILE = ORIGINAL_USERPROFILE;
  }
  rmSync(workHome, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.doUnmock("../../store/process-identity");
  vi.doUnmock("node:fs/promises");
  renameWindow.target = null;
  renameWindow.replacement = "";
  renameWindow.intercepted = false;
  renameWindow.proof = null;
});

const ENVIRONMENT = "production";

async function exitedPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", "process.exit(0)"]);
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", () => resolve());
  });
  if (child.pid === undefined) throw new Error("child process had no pid");
  return child.pid;
}

function requireIdentity(
  value: ProcessStartIdentity | null,
): ProcessStartIdentity {
  if (value === null) throw new Error("test fixture: identity was null");
  return value;
}

const OWNER_IDENTITY = requireIdentity(
  formatDarwinProcessStartIdentity("Sun Jul 6 12:00:00 2026"),
);
const RECYCLED_IDENTITY = requireIdentity(
  formatDarwinProcessStartIdentity("Mon Jul 7 09:00:00 2026"),
);

function buildRecords(supervisorPid: number): SupervisorRecords {
  return {
    record: {
      v: 1,
      pid: supervisorPid,
      cliVersion: "0.0.0-test",
      capabilities: ["lifecycle-policy-v1"],
      startedAt: "2026-09-24T00:00:00.000Z",
    },
    runState: {
      v: 1,
      supervisorPid,
      supervisorStartIdentity: null,
      admission: "foreground",
      origin: null,
      adopted: false,
      lastPresence: null,
      updatedAt: "2026-09-24T00:00:00.000Z",
    },
  };
}

describe("readHostLifecyclePolicy / effectiveModeOf", () => {
  it("reads absent when the policy file does not exist", async () => {
    const { readHostLifecyclePolicy, effectiveModeOf } =
      await import("../lifecycle-files");
    const read = await readHostLifecyclePolicy(ENVIRONMENT);
    expect(read.kind).toBe("absent");
    expect(effectiveModeOf(read)).toBe("background");
  });

  it("reads invalid for malformed JSON and falls back to background", async () => {
    const {
      readHostLifecyclePolicy,
      effectiveModeOf,
      hostLifecyclePolicyFilePath,
    } = await import("../lifecycle-files");
    const path = hostLifecyclePolicyFilePath(ENVIRONMENT);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "not json at all {");

    const read = await readHostLifecyclePolicy(ENVIRONMENT);
    expect(read.kind).toBe("invalid");
    expect(effectiveModeOf(read)).toBe("background");
  });

  it("reads unreadable when a directory sits at the policy path and falls back to background", async () => {
    const {
      readHostLifecyclePolicy,
      effectiveModeOf,
      hostLifecyclePolicyFilePath,
    } = await import("../lifecycle-files");
    const path = hostLifecyclePolicyFilePath(ENVIRONMENT);
    mkdirSync(path, { recursive: true });

    const read = await readHostLifecyclePolicy(ENVIRONMENT);
    expect(read.kind).toBe("unreadable");
    expect(effectiveModeOf(read)).toBe("background");
  });

  it("reads valid for a well-formed record and returns its actual mode", async () => {
    const {
      readHostLifecyclePolicy,
      effectiveModeOf,
      hostLifecyclePolicyFilePath,
    } = await import("../lifecycle-files");
    const path = hostLifecyclePolicyFilePath(ENVIRONMENT);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      `${JSON.stringify({
        v: 1,
        rev: 3,
        mode: "linked",
        updatedAt: new Date().toISOString(),
        updatedBy: "desktop",
      })}\n`,
    );

    const read = await readHostLifecyclePolicy(ENVIRONMENT);
    expect(read.kind).toBe("valid");
    expect(effectiveModeOf(read)).toBe("linked");
  });
});

describe("writeHostLifecyclePolicyFromCli", () => {
  it("writes rev 1 when no file is present", async () => {
    const { writeHostLifecyclePolicyFromCli } =
      await import("../lifecycle-files");
    const now = new Date("2026-09-24T00:00:00.000Z");
    const policy = await writeHostLifecyclePolicyFromCli(
      ENVIRONMENT,
      "linked",
      now,
    );
    expect(policy.rev).toBe(1);
    expect(policy.mode).toBe("linked");
    expect(policy.updatedBy).toBe("cli");
  });

  it("bumps rev on a second call", async () => {
    const { writeHostLifecyclePolicyFromCli } =
      await import("../lifecycle-files");
    const first = await writeHostLifecyclePolicyFromCli(
      ENVIRONMENT,
      "linked",
      new Date("2026-09-24T00:00:00.000Z"),
    );
    expect(first.rev).toBe(1);
    const second = await writeHostLifecyclePolicyFromCli(
      ENVIRONMENT,
      "ask",
      new Date("2026-09-24T00:01:00.000Z"),
    );
    expect(second.rev).toBe(2);
    expect(second.updatedBy).toBe("cli");
  });

  it("salvages the rev from a corrupt-but-JSON file with a bad mode", async () => {
    const { writeHostLifecyclePolicyFromCli, hostLifecyclePolicyFilePath } =
      await import("../lifecycle-files");
    const path = hostLifecyclePolicyFilePath(ENVIRONMENT);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      `${JSON.stringify({
        v: 1,
        rev: 7,
        mode: "bogus",
        updatedAt: new Date().toISOString(),
        updatedBy: "cli",
      })}\n`,
    );

    const policy = await writeHostLifecyclePolicyFromCli(
      ENVIRONMENT,
      "linked",
      new Date("2026-09-24T00:02:00.000Z"),
    );
    expect(policy.rev).toBe(8);
    expect(policy.updatedBy).toBe("cli");
  });

  it("restarts the rev counter at 1 when the on-disk file is not JSON at all", async () => {
    const { writeHostLifecyclePolicyFromCli, hostLifecyclePolicyFilePath } =
      await import("../lifecycle-files");
    const path = hostLifecyclePolicyFilePath(ENVIRONMENT);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "totally not json {{{");

    const policy = await writeHostLifecyclePolicyFromCli(
      ENVIRONMENT,
      "linked",
      new Date("2026-09-24T00:03:00.000Z"),
    );
    expect(policy.rev).toBe(1);
  });

  it("writes bytes that parse back with parseHostLifecyclePolicyText after every write", async () => {
    const { writeHostLifecyclePolicyFromCli, hostLifecyclePolicyFilePath } =
      await import("../lifecycle-files");
    const path = hostLifecyclePolicyFilePath(ENVIRONMENT);

    await writeHostLifecyclePolicyFromCli(
      ENVIRONMENT,
      "stop-if-idle",
      new Date("2026-09-24T00:04:00.000Z"),
    );

    const fs = await import("node:fs/promises");
    const raw = await fs.readFile(path, "utf8");
    const parsed = parseHostLifecyclePolicyText(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.mode).toBe("stop-if-idle");
    expect(parsed?.rev).toBe(1);
    expect(parsed?.updatedBy).toBe("cli");
  });
});

describe("writeSupervisorRecords / removeSupervisorRecords", () => {
  it("removes both files when they name the same supervisor pid", async () => {
    const {
      writeSupervisorRecords,
      removeSupervisorRecords,
      readSupervisorRecord,
      readSupervisorRunState,
    } = await import("../lifecycle-files");

    const records = buildRecords(process.pid);
    await writeSupervisorRecords(ENVIRONMENT, records);

    expect((await readSupervisorRecord(ENVIRONMENT)).kind).toBe("valid");
    expect((await readSupervisorRunState(ENVIRONMENT)).kind).toBe("valid");

    await removeSupervisorRecords(ENVIRONMENT, process.pid, "all");

    expect((await readSupervisorRecord(ENVIRONMENT)).kind).toBe("absent");
    expect((await readSupervisorRunState(ENVIRONMENT)).kind).toBe("absent");
  });

  it("leaves both files intact without moving them when they name a different pid", async () => {
    const renameSources: string[] = [];
    vi.doMock("node:fs/promises", async (importOriginal) => {
      const actual = await importOriginal<typeof import("node:fs/promises")>();
      return {
        ...actual,
        rename: async (source: string, destination: string) => {
          renameSources.push(source);
          await actual.rename(source, destination);
        },
      };
    });
    const {
      writeSupervisorRecords,
      removeSupervisorRecords,
      supervisorRunStatePath,
    } = await import("../lifecycle-files");
    const { supervisorRecordPath } =
      await import("@traycer/protocol/config/supervisor-record");
    const { hostHomeDir } = await import("../../store/paths");

    const otherPid = process.pid + 1;
    const records = buildRecords(otherPid);
    await writeSupervisorRecords(ENVIRONMENT, records);

    const recordPath = supervisorRecordPath(hostHomeDir(ENVIRONMENT));
    const runStatePath = supervisorRunStatePath(ENVIRONMENT);
    const fs = await import("node:fs/promises");
    const recordBefore = await fs.readFile(recordPath, "utf8");
    const runStateBefore = await fs.readFile(runStatePath, "utf8");

    await removeSupervisorRecords(ENVIRONMENT, process.pid, "all");

    const recordAfter = await fs.readFile(recordPath, "utf8");
    const runStateAfter = await fs.readFile(runStatePath, "utf8");
    expect(recordAfter).toBe(recordBefore);
    expect(runStateAfter).toBe(runStateBefore);
    expect(renameSources).not.toContain(recordPath);
    expect(renameSources).not.toContain(runStatePath);
  });

  it("does not throw when no supervisor files are present", async () => {
    const { removeSupervisorRecords } = await import("../lifecycle-files");
    await expect(
      removeSupervisorRecords(ENVIRONMENT, process.pid, "all"),
    ).resolves.toBeUndefined();
  });

  it.each([
    ["supervisor-run.json", "gone"],
    ["supervisor.json", "gone"],
    ["supervisor-run.json", "may still run"],
    ["supervisor.json", "may still run"],
  ] as const)(
    "a %s that a successor replaces in the rename window reads as claimed aside, and a writer at the put-back keeps the name (successor %s)",
    async (recordName, successor) => {
      // A pid that has exited is gone; this process's parent may still run,
      // and with no start identity recorded nothing proves it gone.
      const successorPid =
        successor === "gone" ? await exitedPid() : process.ppid;
      const successorRunState = {
        v: 1 as const,
        supervisorPid: successorPid,
        supervisorStartIdentity: null,
        admission: "foreground" as const,
        origin: null,
        adopted: false,
        lastPresence: null,
        updatedAt: "2026-09-24T00:05:00.000Z",
      };
      const successorRunStateText = `${JSON.stringify(successorRunState, null, 2)}\n`;
      const thirdRunStateText = `${JSON.stringify(
        {
          ...successorRunState,
          supervisorPid: process.pid + 3,
        },
        null,
        2,
      )}\n`;
      const { hostHomeDir } = await import("../../store/paths");
      const { supervisorRecordPath, serializeSupervisorRecord } =
        await import("@traycer/protocol/config/supervisor-record");
      const successorRecordText = serializeSupervisorRecord({
        ...buildRecords(successorPid).record,
        startIdentity: null,
        admittedAs: "foreground",
      });
      const thirdRecordText = serializeSupervisorRecord({
        ...buildRecords(process.pid + 3).record,
        startIdentity: null,
        admittedAs: "foreground",
      });
      const successorText =
        recordName === "supervisor-run.json"
          ? successorRunStateText
          : successorRecordText;
      const thirdText =
        recordName === "supervisor-run.json"
          ? thirdRunStateText
          : thirdRecordText;

      vi.doMock("node:fs/promises", async (importOriginal) => {
        const actual =
          await importOriginal<typeof import("node:fs/promises")>();
        return {
          ...actual,
          rename: async (source: string, destination: string) => {
            if (source === renameWindow.target && !renameWindow.intercepted) {
              renameWindow.intercepted = true;
              await actual.rm(source, { force: true });
              await actual.writeFile(source, successorText);
              await actual.rename(source, destination);
              renameWindow.proof = await readRecordProvingAbsence(source);
              return;
            }
            await actual.rename(source, destination);
          },
          link: async (existingPath: string, newPath: string) => {
            if (newPath === renameWindow.target) {
              await actual.writeFile(newPath, thirdText);
            }
            return actual.link(existingPath, newPath);
          },
        };
      });

      const {
        writeSupervisorRecords,
        removeSupervisorRecords,
        supervisorRunStatePath,
      } = await import("../lifecycle-files");

      await writeSupervisorRecords(ENVIRONMENT, buildRecords(process.pid));
      const runStatePath = supervisorRunStatePath(ENVIRONMENT);
      const target =
        recordName === "supervisor-run.json"
          ? runStatePath
          : supervisorRecordPath(hostHomeDir(ENVIRONMENT));
      renameWindow.target = target;

      await removeSupervisorRecords(ENVIRONMENT, process.pid, "all");

      const fs = await import("node:fs/promises");
      expect(renameWindow.proof).toEqual({
        kind: "unreadable",
        cause: "record-claimed-aside",
      });
      expect(await fs.readFile(target, "utf8")).toBe(thirdText);
      const claims = (await fs.readdir(dirname(target))).filter((name) =>
        name.startsWith(`${recordName}.`),
      );
      if (successor === "gone") {
        expect(claims).toEqual([]);
      } else {
        expect(claims).toHaveLength(1);
        expect(
          await fs.readFile(join(dirname(target), claims[0] ?? ""), "utf8"),
        ).toBe(successorText);
      }
    },
  );
});

describe("reclaimSupervisorRecords ownership", () => {
  async function writeClaimedRecords(
    identity: ProcessStartIdentity,
  ): Promise<{ runClaim: string; supervisorClaim: string }> {
    const { supervisorRunStatePath, writeSupervisorRecords } =
      await import("../lifecycle-files");
    const { supervisorRecordPath } =
      await import("@traycer/protocol/config/supervisor-record");
    const { hostHomeDir } = await import("../../store/paths");
    const records = buildRecords(process.pid);
    await writeSupervisorRecords(ENVIRONMENT, {
      record: records.record,
      runState: { ...records.runState, supervisorStartIdentity: identity },
    });
    const deadPid = await exitedPid();
    const runPath = supervisorRunStatePath(ENVIRONMENT);
    const supervisorPath = supervisorRecordPath(hostHomeDir(ENVIRONMENT));
    const runClaim = recordClaimPath(runPath, "release", {
      pid: deadPid,
      fingerprint: null,
    });
    const supervisorClaim = recordClaimPath(supervisorPath, "release", {
      pid: deadPid,
      fingerprint: null,
    });
    renameSync(runPath, runClaim);
    renameSync(supervisorPath, supervisorClaim);
    return { runClaim, supervisorClaim };
  }

  it("does not take records with the same pid and another start identity", async () => {
    const { reclaimSupervisorRecords, supervisorRunStatePath } =
      await import("../lifecycle-files");
    const claims = await writeClaimedRecords(RECYCLED_IDENTITY);

    await reclaimSupervisorRecords(ENVIRONMENT, {
      pid: process.pid,
      startIdentity: OWNER_IDENTITY,
    });

    const fs = await import("node:fs/promises");
    await expect(fs.access(claims.runClaim)).resolves.toBeUndefined();
    await expect(fs.access(claims.supervisorClaim)).resolves.toBeUndefined();
    await expect(
      fs.access(supervisorRunStatePath(ENVIRONMENT)),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("takes nothing when the owner's start identity is null", async () => {
    const { reclaimSupervisorRecords, supervisorRunStatePath } =
      await import("../lifecycle-files");
    const claims = await writeClaimedRecords(OWNER_IDENTITY);

    await reclaimSupervisorRecords(ENVIRONMENT, {
      pid: process.pid,
      startIdentity: null,
    });

    const fs = await import("node:fs/promises");
    await expect(fs.access(claims.runClaim)).resolves.toBeUndefined();
    await expect(fs.access(claims.supervisorClaim)).resolves.toBeUndefined();
    await expect(
      fs.access(supervisorRunStatePath(ENVIRONMENT)),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("reclaimSupervisorRecords takes back the latest write only", () => {
  it("takes back its latest run state, not older ones dead claimers stranded, and its next write sweeps the older", async () => {
    const {
      reclaimSupervisorRecords,
      supervisorRunStatePath,
      writeSupervisorRecords,
    } = await import("../lifecycle-files");
    const { readFile, readdir, rename, stat } =
      await import("node:fs/promises");
    const records = buildRecords(process.pid);
    const owned = (updatedAt: string): SupervisorRecords => ({
      record: records.record,
      runState: {
        ...records.runState,
        supervisorStartIdentity: OWNER_IDENTITY,
        updatedAt,
      },
    });
    const runPath = supervisorRunStatePath(ENVIRONMENT);
    await writeSupervisorRecords(
      ENVIRONMENT,
      owned("2026-09-24T00:00:00.000Z"),
    );
    const older = await readFile(runPath, "utf8");
    await writeSupervisorRecords(
      ENVIRONMENT,
      owned("2026-09-24T00:00:05.000Z"),
    );
    const latest = await readFile(runPath, "utf8");
    const latestIno = (await stat(runPath)).ino;
    const deadPid = await exitedPid();
    const claimOf = (): string =>
      recordClaimPath(runPath, "release", { pid: deadPid, fingerprint: null });
    for (let copy = 0; copy < 3; copy += 1) writeFileSync(claimOf(), older);
    await rename(runPath, claimOf());

    const claims = async (): Promise<number> =>
      (await readdir(dirname(runPath))).filter((entry) =>
        entry.startsWith(`${basename(runPath)}.`),
      ).length;

    await reclaimSupervisorRecords(ENVIRONMENT, {
      pid: process.pid,
      startIdentity: OWNER_IDENTITY,
    });

    expect(await readFile(runPath, "utf8")).toBe(latest);
    expect((await stat(runPath)).ino).toBe(latestIno);
    expect(await claims()).toBe(3);

    await writeSupervisorRecords(
      ENVIRONMENT,
      owned("2026-09-24T00:00:10.000Z"),
    );

    expect(await claims()).toBe(0);
  });
});

describe("a claim holding another supervisor that may still run", () => {
  it("blocks the reclaim, and the owner's next write keeps it", async () => {
    const {
      reclaimSupervisorRecords,
      supervisorRunStatePath,
      writeSupervisorRecords,
    } = await import("../lifecycle-files");
    const { access, readFile, rename } = await import("node:fs/promises");
    const records = buildRecords(process.pid);
    const owned = (updatedAt: string): SupervisorRecords => ({
      record: records.record,
      runState: {
        ...records.runState,
        supervisorStartIdentity: OWNER_IDENTITY,
        updatedAt,
      },
    });
    const runPath = supervisorRunStatePath(ENVIRONMENT);
    await writeSupervisorRecords(
      ENVIRONMENT,
      owned("2026-09-24T00:00:00.000Z"),
    );
    const ownLatest = await readFile(runPath, "utf8");
    const othersLatest = `${JSON.stringify(buildRecords(process.ppid).runState, null, 2)}\n`;
    writeFileSync(runPath, othersLatest);
    const deadPid = await exitedPid();
    const ownClaim = recordClaimPath(runPath, "release", {
      pid: deadPid,
      fingerprint: null,
    });
    const othersClaim = recordClaimPath(runPath, "release", {
      pid: deadPid,
      fingerprint: null,
    });
    writeFileSync(ownClaim, ownLatest);
    await rename(runPath, othersClaim);

    await reclaimSupervisorRecords(ENVIRONMENT, {
      pid: process.pid,
      startIdentity: OWNER_IDENTITY,
    });

    await expect(access(runPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(ownClaim)).resolves.toBeUndefined();

    await writeSupervisorRecords(
      ENVIRONMENT,
      owned("2026-09-24T00:00:05.000Z"),
    );

    expect(await readFile(othersClaim, "utf8")).toBe(othersLatest);
    await expect(access(ownClaim)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("parseSupervisorRunStateText", () => {
  it("round-trips a valid SupervisorRunState", async () => {
    const { parseSupervisorRunStateText } = await import("../lifecycle-files");
    const state = {
      v: 1 as const,
      supervisorPid: 4242,
      supervisorStartIdentity: null,
      admission: "granted" as const,
      origin: "terminal" as const,
      adopted: true,
      lastPresence: {
        pid: 555,
        onExit: "stop" as const,
        liveness: "alive" as const,
        observedAt: "2026-09-24T00:00:00.000Z",
      },
      updatedAt: "2026-09-24T00:00:00.000Z",
    };

    const parsed = parseSupervisorRunStateText(JSON.stringify(state));
    expect(parsed).toEqual(state);
  });

  it("returns null for invalid JSON", async () => {
    const { parseSupervisorRunStateText } = await import("../lifecycle-files");
    expect(parseSupervisorRunStateText("not json {{{")).toBeNull();
  });

  it("returns null for the wrong v", async () => {
    const { parseSupervisorRunStateText } = await import("../lifecycle-files");
    expect(
      parseSupervisorRunStateText(
        JSON.stringify({
          v: 2,
          supervisorPid: 1,
          supervisorStartIdentity: null,
          admission: "foreground",
          origin: null,
          adopted: false,
          lastPresence: null,
          updatedAt: "2026-09-24T00:00:00.000Z",
        }),
      ),
    ).toBeNull();
  });

  it("returns null for missing fields", async () => {
    const { parseSupervisorRunStateText } = await import("../lifecycle-files");
    expect(
      parseSupervisorRunStateText(
        JSON.stringify({
          v: 1,
          supervisorPid: 1,
        }),
      ),
    ).toBeNull();
  });

  it("returns null for an invalid admission enum value", async () => {
    const { parseSupervisorRunStateText } = await import("../lifecycle-files");
    expect(
      parseSupervisorRunStateText(
        JSON.stringify({
          v: 1,
          supervisorPid: 1,
          supervisorStartIdentity: null,
          admission: "bogus",
          origin: null,
          adopted: false,
          lastPresence: null,
          updatedAt: "2026-09-24T00:00:00.000Z",
        }),
      ),
    ).toBeNull();
  });
});

describe("probeDesktopPresenceLiveness", () => {
  function presenceFixture(): import("@traycer/protocol/config/desktop-presence").DesktopPresence {
    return {
      v: 1,
      pid: 123,
      processStartIdentity: "abc:123",
      onExit: "stop",
      policyRev: 1,
      writtenAt: "2026-09-24T00:00:00.000Z",
    };
  }

  it("maps alive-same to alive", async () => {
    vi.doMock("../../store/process-identity", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("../../store/process-identity")>();
      return {
        ...actual,
        verifyProcessIdentityAsync: async () => "alive-same" as const,
      };
    });
    const { probeDesktopPresenceLiveness } = await import("../lifecycle-files");
    expect(await probeDesktopPresenceLiveness(presenceFixture())).toBe("alive");
  });

  it("maps dead to dead", async () => {
    vi.doMock("../../store/process-identity", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("../../store/process-identity")>();
      return {
        ...actual,
        verifyProcessIdentityAsync: async () => "dead" as const,
      };
    });
    const { probeDesktopPresenceLiveness } = await import("../lifecycle-files");
    expect(await probeDesktopPresenceLiveness(presenceFixture())).toBe("dead");
  });

  it("maps alive-different to dead", async () => {
    vi.doMock("../../store/process-identity", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("../../store/process-identity")>();
      return {
        ...actual,
        verifyProcessIdentityAsync: async () => "alive-different" as const,
      };
    });
    const { probeDesktopPresenceLiveness } = await import("../lifecycle-files");
    expect(await probeDesktopPresenceLiveness(presenceFixture())).toBe("dead");
  });

  it("maps indeterminate to indeterminate", async () => {
    vi.doMock("../../store/process-identity", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("../../store/process-identity")>();
      return {
        ...actual,
        verifyProcessIdentityAsync: async () => "indeterminate" as const,
      };
    });
    const { probeDesktopPresenceLiveness } = await import("../lifecycle-files");
    expect(await probeDesktopPresenceLiveness(presenceFixture())).toBe(
      "indeterminate",
    );
  });

  it("maps a thrown error to indeterminate", async () => {
    vi.doMock("../../store/process-identity", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("../../store/process-identity")>();
      return {
        ...actual,
        verifyProcessIdentityAsync: async () => {
          throw new Error("probe failed");
        },
      };
    });
    const { probeDesktopPresenceLiveness } = await import("../lifecycle-files");
    expect(await probeDesktopPresenceLiveness(presenceFixture())).toBe(
      "indeterminate",
    );
  });
});

describe("removeSupervisorRecords keep-run-state", () => {
  // A valid start identity (`isProcessStartIdentity`) is required, or the
  // run-state record fails to parse and the byte-equality assertion below
  // would hold whether or not `keep-run-state` actually skipped the removal.
  it("removes supervisor.json only and leaves supervisor-run.json byte-identical", async () => {
    const {
      writeSupervisorRecords,
      removeSupervisorRecords,
      readSupervisorRecord,
      readSupervisorRunState,
      supervisorRunStatePath,
    } = await import("../lifecycle-files");
    const { readProcessStartIdentity } =
      await import("../../store/process-identity");
    const identity = await readProcessStartIdentity(process.pid);
    if (identity === null) throw new Error("cannot read own start identity");
    await writeSupervisorRecords(ENVIRONMENT, {
      record: {
        v: 1,
        pid: process.pid,
        cliVersion: "0.0.0-test",
        capabilities: ["lifecycle-policy-v1"],
        startedAt: "2026-09-24T00:00:00.000Z",
      },
      runState: {
        v: 1,
        supervisorPid: process.pid,
        supervisorStartIdentity: identity,
        admission: "unattended",
        origin: null,
        adopted: true,
        lastPresence: null,
        updatedAt: "2026-09-24T00:00:00.000Z",
      },
    });
    expect((await readSupervisorRunState(ENVIRONMENT)).kind).toBe("valid");
    const fs = await import("node:fs/promises");
    const runStatePath = supervisorRunStatePath(ENVIRONMENT);
    const before = await fs.readFile(runStatePath, "utf8");

    await removeSupervisorRecords(ENVIRONMENT, process.pid, "keep-run-state");

    expect((await readSupervisorRecord(ENVIRONMENT)).kind).toBe("absent");
    expect(await fs.readFile(runStatePath, "utf8")).toBe(before);
  });
});

describe("markSupervisorRunOwed", () => {
  // A record the run-state parser accepts: the mark never rewrites a record
  // it cannot parse (a malformed start identity fails the schema).
  function runState(supervisorPid: number): SupervisorRecords["runState"] {
    return {
      v: 1,
      supervisorPid,
      supervisorStartIdentity: null,
      admission: "unattended",
      origin: null,
      adopted: true,
      lastPresence: null,
      updatedAt: "2026-09-24T00:00:00.000Z",
    };
  }

  function supervisorRecord(pid: number): SupervisorRecords["record"] {
    return {
      v: 1,
      pid,
      cliVersion: "0.0.0-test",
      capabilities: ["lifecycle-policy-v1"],
      startedAt: "2026-09-24T00:00:00.000Z",
    };
  }

  it("marks the run state this supervisor published, keeping every field", async () => {
    const {
      writeSupervisorRecords,
      markSupervisorRunOwed,
      readSupervisorRunState,
      supervisorRunStatePath,
    } = await import("../lifecycle-files");
    await writeSupervisorRecords(ENVIRONMENT, {
      record: supervisorRecord(4242),
      runState: runState(4242),
    });

    await markSupervisorRunOwed(ENVIRONMENT, 4242);

    const fs = await import("node:fs/promises");
    const raw: unknown = JSON.parse(
      await fs.readFile(supervisorRunStatePath(ENVIRONMENT), "utf8"),
    );
    expect(raw).toMatchObject({ owesSuccessor: true });
    const read = await readSupervisorRunState(ENVIRONMENT);
    expect(read).toEqual({ kind: "valid", record: runState(4242) });
  });

  it("leaves another pid's run state intact without moving it", async () => {
    const renameSources: string[] = [];
    vi.doMock("node:fs/promises", async (importOriginal) => {
      const actual = await importOriginal<typeof import("node:fs/promises")>();
      return {
        ...actual,
        rename: async (source: string, destination: string) => {
          renameSources.push(source);
          await actual.rename(source, destination);
        },
      };
    });
    const {
      writeSupervisorRecords,
      markSupervisorRunOwed,
      supervisorRunStatePath,
    } = await import("../lifecycle-files");
    await writeSupervisorRecords(ENVIRONMENT, {
      record: supervisorRecord(5151),
      runState: runState(5151),
    });
    const fs = await import("node:fs/promises");
    const path = supervisorRunStatePath(ENVIRONMENT);
    const before = await fs.readFile(path, "utf8");

    await markSupervisorRunOwed(ENVIRONMENT, 4242);

    expect(await fs.readFile(path, "utf8")).toBe(before);
    expect(renameSources).not.toContain(path);
    expect(
      (await fs.readdir(dirname(path))).filter((name) =>
        name.endsWith(".owed"),
      ),
    ).toEqual([]);
  });

  it("restores a successor that replaces the run state before the owed rename", async () => {
    vi.doMock("node:fs/promises", async (importOriginal) => {
      const actual = await importOriginal<typeof import("node:fs/promises")>();
      return {
        ...actual,
        rename: async (source: string, destination: string) => {
          if (source === renameWindow.target && !renameWindow.intercepted) {
            renameWindow.intercepted = true;
            await actual.rm(source, { force: true });
            await actual.writeFile(source, renameWindow.replacement);
            await actual.rename(source, destination);
            renameWindow.proof = await readRecordProvingAbsence(source);
            return;
          }
          await actual.rename(source, destination);
        },
      };
    });
    const {
      writeSupervisorRecords,
      markSupervisorRunOwed,
      supervisorRunStatePath,
    } = await import("../lifecycle-files");
    const path = supervisorRunStatePath(ENVIRONMENT);
    const successor = runState(5151);
    const successorText = `${JSON.stringify(successor, null, 2)}\n`;
    await writeSupervisorRecords(ENVIRONMENT, {
      record: supervisorRecord(4242),
      runState: runState(4242),
    });
    renameWindow.target = path;
    renameWindow.replacement = successorText;

    await markSupervisorRunOwed(ENVIRONMENT, 4242);

    const fs = await import("node:fs/promises");
    expect(renameWindow.proof).toEqual({
      kind: "unreadable",
      cause: "record-claimed-aside",
    });
    expect(await fs.readFile(path, "utf8")).toBe(successorText);
    expect(
      (await fs.readdir(dirname(path))).filter((name) =>
        name.startsWith("supervisor-run.json."),
      ),
    ).toEqual([]);
  });

  it("is a no-op when there is no run state", async () => {
    const { markSupervisorRunOwed, supervisorRunStatePath } =
      await import("../lifecycle-files");
    await markSupervisorRunOwed(ENVIRONMENT, 4242);
    const fs = await import("node:fs/promises");
    await expect(
      fs.stat(supervisorRunStatePath(ENVIRONMENT)),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("writeSupervisorRecords stamps supervisor.json's startIdentity from the run state", () => {
  async function readRawSupervisorRecordJson(): Promise<unknown> {
    const { supervisorRecordPath } =
      await import("@traycer/protocol/config/supervisor-record");
    const { hostHomeDir } = await import("../../store/paths");
    const fs = await import("node:fs/promises");
    const text = await fs.readFile(
      supervisorRecordPath(hostHomeDir(ENVIRONMENT)),
      "utf8",
    );
    const raw: unknown = JSON.parse(text);
    return raw;
  }

  it("stamps supervisor.json's startIdentity from runState.supervisorStartIdentity", async () => {
    const { writeSupervisorRecords } = await import("../lifecycle-files");
    const identity = "darwin:Sun Jul 6 12:00:00 2026";
    await writeSupervisorRecords(ENVIRONMENT, {
      record: {
        v: 1,
        pid: process.pid,
        cliVersion: "0.0.0-test",
        capabilities: ["lifecycle-policy-v1"],
        startedAt: "2026-09-24T00:00:00.000Z",
      },
      runState: {
        v: 1,
        supervisorPid: process.pid,
        supervisorStartIdentity: identity,
        admission: "foreground",
        origin: null,
        adopted: false,
        lastPresence: null,
        updatedAt: "2026-09-24T00:00:00.000Z",
      },
    });

    expect(await readRawSupervisorRecordJson()).toHaveProperty(
      "startIdentity",
      identity,
    );
  });

  it("stamps a null startIdentity, with the key present", async () => {
    const { writeSupervisorRecords } = await import("../lifecycle-files");
    await writeSupervisorRecords(ENVIRONMENT, {
      record: {
        v: 1,
        pid: process.pid,
        cliVersion: "0.0.0-test",
        capabilities: ["lifecycle-policy-v1"],
        startedAt: "2026-09-24T00:00:00.000Z",
      },
      runState: {
        v: 1,
        supervisorPid: process.pid,
        supervisorStartIdentity: null,
        admission: "foreground",
        origin: null,
        adopted: false,
        lastPresence: null,
        updatedAt: "2026-09-24T00:00:00.000Z",
      },
    });

    const raw = await readRawSupervisorRecordJson();
    expect(raw).toHaveProperty("startIdentity", null);
  });
});

describe("writeSupervisorRecords claim cleanup", () => {
  it("removes dead and recycled-pid claims while keeping both live claim formats", async () => {
    const { writeSupervisorRecords, supervisorRunStatePath } =
      await import("../lifecycle-files");
    const { ownPidStartFingerprintAsync, queryPidStartFingerprintAsync } =
      await import("@traycer/protocol/config/credentials-lock");
    const records = buildRecords(process.pid);
    await writeSupervisorRecords(ENVIRONMENT, records);
    const path = supervisorRunStatePath(ENVIRONMENT);
    const deadPid = await exitedPid();
    const dead = recordClaimPath(path, "release", {
      pid: deadPid,
      fingerprint: await queryPidStartFingerprintAsync(deadPid),
    });
    const fingerprint = await ownPidStartFingerprintAsync();
    const held = recordClaimPath(path, "owed", {
      pid: process.pid,
      fingerprint,
    });
    const legacy = recordClaimPath(path, "inherit", {
      pid: process.pid,
      fingerprint: null,
    });
    writeFileSync(dead, "dead");
    writeFileSync(held, "held");
    writeFileSync(legacy, "legacy");
    let recycled: string | null = null;
    if (process.platform !== "win32") {
      recycled = recordClaimPath(path, "release", {
        pid: process.pid,
        fingerprint: "different-process-start",
      });
      writeFileSync(recycled, "recycled");
    }

    await writeSupervisorRecords(ENVIRONMENT, records);

    const fs = await import("node:fs/promises");
    await expect(fs.access(dead)).rejects.toMatchObject({ code: "ENOENT" });
    if (recycled !== null)
      await expect(fs.access(recycled)).rejects.toMatchObject({
        code: "ENOENT",
      });
    await expect(fs.access(held)).resolves.toBeUndefined();
    await expect(fs.access(legacy)).resolves.toBeUndefined();
  });
});

// "The desktop leaves a host that a person started in a
// terminal untouched; the mode governs the service run only." `admittedAs`
// on `supervisor.json` is how a reader (the desktop) tells a mode-governed
// run from a person's own terminal start, stamped from the run state's
// `admission` this CLI already tracks privately: `granted` and `unattended`
// both collapse to `"service"` (a labelled, mode-governed start - an
// explicit admission proof or a service-manager relaunch), and `foreground`
// stays `"foreground"` (never parked). Read via raw JSON / `toHaveProperty`
// so this runs unmodified on current bytes, where the field does not exist
// yet - vitest does not type-check.
describe("writeSupervisorRecords stamps supervisor.json's admittedAs from the run state's admission", () => {
  async function readRawSupervisorRecordJson(): Promise<unknown> {
    const { supervisorRecordPath } =
      await import("@traycer/protocol/config/supervisor-record");
    const { hostHomeDir } = await import("../../store/paths");
    const fs = await import("node:fs/promises");
    const text = await fs.readFile(
      supervisorRecordPath(hostHomeDir(ENVIRONMENT)),
      "utf8",
    );
    const raw: unknown = JSON.parse(text);
    return raw;
  }

  const admissionCases: ReadonlyArray<{
    readonly admission: "granted" | "unattended" | "foreground";
    readonly expectedAdmittedAs: "service" | "foreground";
  }> = [
    { admission: "granted", expectedAdmittedAs: "service" },
    { admission: "unattended", expectedAdmittedAs: "service" },
    { admission: "foreground", expectedAdmittedAs: "foreground" },
  ];

  for (const testCase of admissionCases) {
    it(`stamps admittedAs "${testCase.expectedAdmittedAs}" from admission "${testCase.admission}"`, async () => {
      const { writeSupervisorRecords } = await import("../lifecycle-files");
      await writeSupervisorRecords(ENVIRONMENT, {
        record: {
          v: 1,
          pid: process.pid,
          cliVersion: "0.0.0-test",
          capabilities: ["lifecycle-policy-v1"],
          startedAt: "2026-09-24T00:00:00.000Z",
        },
        runState: {
          v: 1,
          supervisorPid: process.pid,
          supervisorStartIdentity: null,
          admission: testCase.admission,
          origin: null,
          adopted: false,
          lastPresence: null,
          updatedAt: "2026-09-24T00:00:00.000Z",
        },
      });

      expect(await readRawSupervisorRecordJson()).toHaveProperty(
        "admittedAs",
        testCase.expectedAdmittedAs,
      );
    });
  }
});

describe("readInheritableRunOwnership", () => {
  const PREDECESSOR_PID = 424_242;

  /** A well-formed token: the schema drops a malformed one to `null`. */
  async function validIdentity(): Promise<string> {
    const { readProcessStartIdentity } =
      await import("../../store/process-identity");
    const identity = await readProcessStartIdentity(process.pid);
    if (identity === null) throw new Error("cannot read own start identity");
    return identity;
  }

  interface ProbeCall {
    readonly pid: number;
    readonly startedAtMs: number | null;
    readonly startIdentity: string | null;
  }

  /**
   * A predecessor that exited owing a successor, made the way the supervisor
   * makes it: both records published, then the owed mark its exit writes
   * (`markSupervisorRunOwed`), then `removeSupervisorRecords(...,
   * "keep-run-state")` - the run state kept and marked, `supervisor.json`
   * gone. Without the mark the kept file alone proves nothing (a SIGKILL
   * leaves one too), which `readInheritableRunOwnership` must refuse
   * (`lifecycle-files-owed-exit.test.ts`) - so every row here that inherits,
   * or that refuses for some OTHER reason, starts from this footprint.
   */
  async function writePredecessor(input: {
    readonly adopted: boolean;
    readonly identity: string | null;
  }): Promise<void> {
    const {
      writeSupervisorRecords,
      markSupervisorRunOwed,
      removeSupervisorRecords,
    } = await import("../lifecycle-files");
    await writeSupervisorRecords(ENVIRONMENT, {
      record: {
        v: 1,
        pid: PREDECESSOR_PID,
        cliVersion: "0.0.0-test",
        capabilities: ["lifecycle-policy-v1"],
        startedAt: "2026-09-24T00:00:00.000Z",
      },
      runState: {
        v: 1,
        supervisorPid: PREDECESSOR_PID,
        supervisorStartIdentity: input.identity,
        admission: "unattended",
        origin: null,
        adopted: input.adopted,
        lastPresence: {
          pid: 777,
          onExit: "stop",
          liveness: "alive",
          observedAt: "2026-09-24T00:00:00.000Z",
        },
        updatedAt: "2026-09-24T00:00:00.000Z",
      },
    });
    await markSupervisorRunOwed(ENVIRONMENT, PREDECESSOR_PID);
    await removeSupervisorRecords(
      ENVIRONMENT,
      PREDECESSOR_PID,
      "keep-run-state",
    );
  }

  async function expectOwedClaimRestored(): Promise<void> {
    const { supervisorRunStatePath } = await import("../lifecycle-files");
    const path = supervisorRunStatePath(ENVIRONMENT);
    const fs = await import("node:fs/promises");
    const raw: unknown = JSON.parse(await fs.readFile(path, "utf8"));
    expect(raw).toHaveProperty("owesSuccessor", true);
    expect(
      (await fs.readdir(dirname(path))).filter((name) =>
        name.endsWith(".inherit"),
      ),
    ).toEqual([]);
  }

  function mockProbe(
    calls: ProbeCall[],
    verdict:
      | "alive-same"
      | "alive-different"
      | "dead"
      | "indeterminate"
      | "throw",
  ): void {
    vi.doMock("../../store/process-identity", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("../../store/process-identity")>();
      return {
        ...actual,
        verifyProcessIdentityAsync: async (target: ProbeCall) => {
          calls.push(target);
          if (verdict === "throw") throw new Error("probe failed");
          return verdict;
        },
      };
    });
  }

  it("keeps a refused owed claim, never deleting it, when its restore fails with EIO", async () => {
    const calls: ProbeCall[] = [];
    mockProbe(calls, "alive-same");
    await writePredecessor({ adopted: true, identity: await validIdentity() });
    const { supervisorRunStatePath } = await import("../lifecycle-files");
    const path = supervisorRunStatePath(ENVIRONMENT);
    vi.doMock("node:fs/promises", async (importOriginal) => {
      const actual = await importOriginal<typeof import("node:fs/promises")>();
      return {
        ...actual,
        link: async (source: string, target: string) => {
          if (target === path) {
            const error = new Error("injected link failure");
            return Promise.reject(Object.assign(error, { code: "EIO" }));
          }
          return actual.link(source, target);
        },
      };
    });
    vi.resetModules();
    const { readInheritableRunOwnership: readUnderFailure } =
      await import("../lifecycle-files");
    expect(await readUnderFailure(ENVIRONMENT)).toBeNull();
    const fs = await import("node:fs/promises");
    const claim = (await fs.readdir(dirname(path))).find(
      (name) =>
        name.startsWith(`${basename(path)}.`) && name.endsWith(".inherit"),
    );
    expect(claim).toBeDefined();
    if (claim === undefined) throw new Error("owed claim was not kept");
    const kept: unknown = JSON.parse(
      await fs.readFile(join(dirname(path), claim), "utf8"),
    );
    expect(kept).toHaveProperty("owesSuccessor", true);
    expect(await fs.stat(path).catch(() => null)).toBeNull();
  });

  it("keeps a successor that may still run under the inheritance claim, held for this process's life, when the name is taken at the put-back", async () => {
    const successorText = `${JSON.stringify(
      {
        v: 1,
        supervisorPid: process.ppid,
        supervisorStartIdentity: null,
        admission: "unattended",
        origin: null,
        adopted: false,
        lastPresence: null,
        updatedAt: "2026-09-24T00:05:00.000Z",
      },
      null,
      2,
    )}\n`;
    const takenText = "taken at the put-back";
    vi.doMock("node:fs/promises", async (importOriginal) => {
      const actual = await importOriginal<typeof import("node:fs/promises")>();
      return {
        ...actual,
        rename: async (source: string, destination: string) => {
          if (source === renameWindow.target && !renameWindow.intercepted) {
            renameWindow.intercepted = true;
            await actual.rm(source, { force: true });
            await actual.writeFile(source, successorText);
          }
          await actual.rename(source, destination);
        },
        link: async (existingPath: string, newPath: string) => {
          if (newPath === renameWindow.target) {
            await actual.writeFile(newPath, takenText);
          }
          return actual.link(existingPath, newPath);
        },
      };
    });
    await writePredecessor({ adopted: false, identity: null });
    const { readInheritableRunOwnership, supervisorRunStatePath } =
      await import("../lifecycle-files");
    const path = supervisorRunStatePath(ENVIRONMENT);
    renameWindow.target = path;

    expect(await readInheritableRunOwnership(ENVIRONMENT)).toBeNull();

    const fs = await import("node:fs/promises");
    expect(await fs.readFile(path, "utf8")).toBe(takenText);
    const claims = (await fs.readdir(dirname(path))).filter((name) =>
      name.startsWith("supervisor-run.json."),
    );
    expect(claims).toHaveLength(1);
    expect(claims[0]?.endsWith(".inherit")).toBe(true);
    expect(
      await fs.readFile(join(dirname(path), claims[0] ?? ""), "utf8"),
    ).toBe(successorText);
    await fs.rm(path);
    expect(await readRecordProvingAbsence(path)).toEqual({
      kind: "unreadable",
      cause: "record-claimed-aside",
    });
  });

  it.each(["dead", "alive-different"] as const)(
    "inherits ownership when the predecessor is %s, probing its pid and start identity",
    async (verdict) => {
      const calls: ProbeCall[] = [];
      mockProbe(calls, verdict);
      const identity = await validIdentity();
      await writePredecessor({ adopted: true, identity });
      const { readInheritableRunOwnership } =
        await import("../lifecycle-files");
      const inherited = await readInheritableRunOwnership(ENVIRONMENT);
      expect(inherited).toEqual({
        adopted: true,
        lastPresence: {
          pid: 777,
          onExit: "stop",
          liveness: "alive",
          observedAt: "2026-09-24T00:00:00.000Z",
        },
      });
      expect(calls).toEqual([
        {
          pid: PREDECESSOR_PID,
          startedAtMs: null,
          startIdentity: identity,
        },
      ]);
    },
  );

  it.each(["alive-same", "indeterminate", "throw"] as const)(
    "does not inherit when the probe says %s",
    async (verdict) => {
      const calls: ProbeCall[] = [];
      mockProbe(calls, verdict);
      await writePredecessor({
        adopted: true,
        identity: await validIdentity(),
      });
      const { readInheritableRunOwnership } =
        await import("../lifecycle-files");
      expect(await readInheritableRunOwnership(ENVIRONMENT)).toBeNull();
      expect(calls).toHaveLength(1);
      await expectOwedClaimRestored();
    },
  );

  it("does not inherit, and does not probe, when the predecessor was not adopted", async () => {
    const calls: ProbeCall[] = [];
    mockProbe(calls, "dead");
    await writePredecessor({ adopted: false, identity: await validIdentity() });
    const { readInheritableRunOwnership } = await import("../lifecycle-files");
    expect(await readInheritableRunOwnership(ENVIRONMENT)).toBeNull();
    expect(calls).toHaveLength(0);
    await expectOwedClaimRestored();
  });

  it("does not inherit, and does not probe, when the predecessor has no start identity", async () => {
    const calls: ProbeCall[] = [];
    mockProbe(calls, "dead");
    await writePredecessor({ adopted: true, identity: null });
    const { readInheritableRunOwnership } = await import("../lifecycle-files");
    expect(await readInheritableRunOwnership(ENVIRONMENT)).toBeNull();
    expect(calls).toHaveLength(0);
    await expectOwedClaimRestored();
  });

  it("restores the owed state when its claimed contents fail the run-state parser", async () => {
    const calls: ProbeCall[] = [];
    mockProbe(calls, "dead");
    await writePredecessor({ adopted: true, identity: await validIdentity() });
    const { supervisorRunStatePath } = await import("../lifecycle-files");
    const fs = await import("node:fs/promises");
    const path = supervisorRunStatePath(ENVIRONMENT);
    const raw: unknown = JSON.parse(await fs.readFile(path, "utf8"));
    if (raw === null || typeof raw !== "object") {
      throw new Error("run-state record should be an object");
    }
    await fs.writeFile(
      path,
      JSON.stringify({ ...raw, supervisorPid: "invalid" }),
    );
    vi.resetModules();
    const { readInheritableRunOwnership } = await import("../lifecycle-files");

    expect(await readInheritableRunOwnership(ENVIRONMENT)).toBeNull();
    expect(calls).toHaveLength(0);
    await expectOwedClaimRestored();
  });

  it("restores the owed state when reading the claimed run record fails", async () => {
    const calls: ProbeCall[] = [];
    mockProbe(calls, "dead");
    await writePredecessor({ adopted: true, identity: await validIdentity() });
    vi.doMock("node:fs/promises", async (importOriginal) => {
      const actual = await importOriginal<typeof import("node:fs/promises")>();
      return {
        ...actual,
        open: async (...args: Parameters<typeof actual.open>) => {
          if (String(args[0]).includes(".inherit")) {
            throw new Error("claimed record read failed");
          }
          return actual.open(...args);
        },
      };
    });
    vi.resetModules();
    const { readInheritableRunOwnership } = await import("../lifecycle-files");

    expect(await readInheritableRunOwnership(ENVIRONMENT)).toBeNull();
    expect(calls).toHaveLength(0);
    await expectOwedClaimRestored();
  });

  it("restores the claim after the proving-absence read throws", async () => {
    const calls: ProbeCall[] = [];
    mockProbe(calls, "dead");
    await writePredecessor({ adopted: true, identity: await validIdentity() });
    const { supervisorRecordPath } =
      await import("@traycer/protocol/config/supervisor-record");
    const { hostHomeDir } = await import("../../store/paths");
    const recordPath = supervisorRecordPath(hostHomeDir(ENVIRONMENT));
    vi.doMock("node:fs/promises", async (importOriginal) => {
      const actual = await importOriginal<typeof import("node:fs/promises")>();
      return {
        ...actual,
        open: async (...args: Parameters<typeof actual.open>) => {
          if (String(args[0]) === recordPath)
            throw new Error("proof read failed");
          return actual.open(...args);
        },
      };
    });
    vi.resetModules();
    const { readInheritableRunOwnership } = await import("../lifecycle-files");

    expect(await readInheritableRunOwnership(ENVIRONMENT)).toBeNull();
    expect(calls).toHaveLength(1);
    await expectOwedClaimRestored();
  });

  it("does not replace a newer run state when restoring a refused claim", async () => {
    const calls: ProbeCall[] = [];
    mockProbe(calls, "alive-same");
    await writePredecessor({ adopted: true, identity: await validIdentity() });
    const { supervisorRunStatePath, writeSupervisorRecords } =
      await import("../lifecycle-files");
    const path = supervisorRunStatePath(ENVIRONMENT);
    let newerWritten = false;
    vi.doMock("../../store/process-identity", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("../../store/process-identity")>();
      return {
        ...actual,
        verifyProcessIdentityAsync: async (target: ProbeCall) => {
          calls.push(target);
          await writeSupervisorRecords(
            ENVIRONMENT,
            buildRecords(PREDECESSOR_PID + 1),
          );
          newerWritten = true;
          return "alive-same" as const;
        },
      };
    });
    vi.resetModules();
    const { readInheritableRunOwnership } = await import("../lifecycle-files");

    expect(await readInheritableRunOwnership(ENVIRONMENT)).toBeNull();
    expect(newerWritten).toBe(true);
    const fs = await import("node:fs/promises");
    const raw: unknown = JSON.parse(await fs.readFile(path, "utf8"));
    expect(raw).toHaveProperty("supervisorPid", PREDECESSOR_PID + 1);
    expect(
      (await fs.readdir(dirname(path))).filter((name) =>
        name.endsWith(".inherit"),
      ),
    ).toEqual([]);
  });

  it("lets only one concurrent successor claim and inherit the owed run", async () => {
    const identity = await validIdentity();
    await writePredecessor({ adopted: true, identity });
    let enteredProbe = (): void => undefined;
    let releaseProbe = (): void => undefined;
    const probeEntered = new Promise<void>((resolve) => {
      enteredProbe = resolve;
    });
    const probeRelease = new Promise<void>((resolve) => {
      releaseProbe = resolve;
    });
    const calls: ProbeCall[] = [];
    vi.doMock("../../store/process-identity", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("../../store/process-identity")>();
      return {
        ...actual,
        verifyProcessIdentityAsync: async (target: ProbeCall) => {
          calls.push(target);
          if (calls.length > 1) releaseProbe();
          enteredProbe();
          await probeRelease;
          return "dead" as const;
        },
      };
    });
    vi.resetModules();
    const { readInheritableRunOwnership } = await import("../lifecycle-files");

    const first = readInheritableRunOwnership(ENVIRONMENT);
    await probeEntered;
    const second = await readInheritableRunOwnership(ENVIRONMENT);
    releaseProbe();
    const firstResult = await first;

    expect(firstResult).toEqual({
      adopted: true,
      lastPresence: {
        pid: 777,
        onExit: "stop",
        liveness: "alive",
        observedAt: "2026-09-24T00:00:00.000Z",
      },
    });
    expect(second).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it("refuses inheritance when another supervisor publishes during the PID probe", async () => {
    const identity = await validIdentity();
    await writePredecessor({ adopted: true, identity });
    const { writeSupervisorRecords } = await import("../lifecycle-files");
    const calls: ProbeCall[] = [];
    vi.doMock("../../store/process-identity", async (importOriginal) => {
      const actual =
        await importOriginal<typeof import("../../store/process-identity")>();
      return {
        ...actual,
        verifyProcessIdentityAsync: async (target: ProbeCall) => {
          calls.push(target);
          await writeSupervisorRecords(
            ENVIRONMENT,
            buildRecords(PREDECESSOR_PID + 1),
          );
          return "dead" as const;
        },
      };
    });
    vi.resetModules();
    const { readInheritableRunOwnership } = await import("../lifecycle-files");

    expect(await readInheritableRunOwnership(ENVIRONMENT)).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it("returns null for an absent or invalid run-state file", async () => {
    const calls: ProbeCall[] = [];
    mockProbe(calls, "dead");
    const { readInheritableRunOwnership, supervisorRunStatePath } =
      await import("../lifecycle-files");
    expect(await readInheritableRunOwnership(ENVIRONMENT)).toBeNull();
    const path = supervisorRunStatePath(ENVIRONMENT);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "not json {");
    expect(await readInheritableRunOwnership(ENVIRONMENT)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("does not claim a run state that was never marked owed", async () => {
    const {
      writeSupervisorRecords,
      readInheritableRunOwnership,
      supervisorRunStatePath,
    } = await import("../lifecycle-files");
    await writeSupervisorRecords(ENVIRONMENT, {
      record: {
        v: 1,
        pid: PREDECESSOR_PID,
        cliVersion: "0.0.0-test",
        capabilities: ["lifecycle-policy-v1"],
        startedAt: "2026-09-24T00:00:00.000Z",
      },
      runState: {
        v: 1,
        supervisorPid: PREDECESSOR_PID,
        supervisorStartIdentity: null,
        admission: "unattended",
        origin: null,
        adopted: true,
        lastPresence: null,
        updatedAt: "2026-09-24T00:00:00.000Z",
      },
    });

    expect(await readInheritableRunOwnership(ENVIRONMENT)).toBeNull();
    const path = supervisorRunStatePath(ENVIRONMENT);
    expect(
      (await (await import("node:fs/promises")).readdir(dirname(path))).filter(
        (name) => name.endsWith(".inherit"),
      ),
    ).toEqual([]);
  });

  /** `supervisor.json` naming `pid`, through the real serializer - never
   * hand-written JSON. */
  async function writeSupervisorJsonNaming(pid: number): Promise<void> {
    const { serializeSupervisorRecord } =
      await import("@traycer/protocol/config/supervisor-record");
    const { supervisorRecordPath } =
      await import("@traycer/protocol/config/supervisor-record");
    const { hostHomeDir } = await import("../../store/paths");
    const path = supervisorRecordPath(hostHomeDir(ENVIRONMENT));
    writeFileSync(
      path,
      serializeSupervisorRecord({
        v: 1,
        pid,
        cliVersion: "0.0.0-test",
        capabilities: ["lifecycle-policy-v1"],
        startedAt: "2026-09-24T00:00:00.000Z",
        startIdentity: null,
        admittedAs: null,
      }),
    );
  }

  // An owed exit removes `supervisor.json` on its way out
  // (`removeSupervisorRecords(..., "keep-run-state")`); a predecessor that
  // was killed, crashed or lost its session never reaches that step and
  // leaves BOTH files, still naming itself. `readInheritableRunOwnership`
  // must not inherit from that shape.
  it("a predecessor killed before its exit (supervisor.json still names it) is not inherited", async () => {
    mockProbe([], "dead");
    const identity = await validIdentity();
    await writePredecessor({ adopted: true, identity });
    await writeSupervisorJsonNaming(PREDECESSOR_PID);
    const { readInheritableRunOwnership } = await import("../lifecycle-files");
    expect(await readInheritableRunOwnership(ENVIRONMENT)).toBeNull();
  });

  // Another supervisor publishes its records, through the real writer,
  // between the reader's failed open of `supervisor.json` and the check
  // after it. The record is there when inheritance decides, so the decision
  // must not read it as absent. Skipped on Windows, whose reader looks with
  // lstat before it opens, so this open is never the first look.
  it.skipIf(process.platform === "win32")(
    "a supervisor.json published between the failed open and the check after it is not inherited beside",
    async () => {
      mockProbe([], "dead");
      await writePredecessor({
        adopted: true,
        identity: await validIdentity(),
      });
      const { supervisorRecordPath } =
        await import("@traycer/protocol/config/supervisor-record");
      const { hostHomeDir } = await import("../../store/paths");
      const recordPath = supervisorRecordPath(hostHomeDir(ENVIRONMENT));
      const published = { done: false };
      vi.doMock("node:fs/promises", async (importOriginal) => {
        const actual =
          await importOriginal<typeof import("node:fs/promises")>();
        const open = async (
          ...args: Parameters<typeof actual.open>
        ): Promise<FileHandle> => {
          try {
            return await actual.open(...args);
          } catch (error) {
            if (
              !published.done &&
              String(args[0]) === recordPath &&
              (error as NodeJS.ErrnoException).code === "ENOENT"
            ) {
              published.done = true;
              const { writeSupervisorRecords } =
                await import("../lifecycle-files");
              await writeSupervisorRecords(
                ENVIRONMENT,
                buildRecords(PREDECESSOR_PID + 1),
              );
            }
            throw error;
          }
        };
        return { ...actual, open };
      });
      vi.resetModules();
      const { readInheritableRunOwnership } =
        await import("../lifecycle-files");

      const inherited = await readInheritableRunOwnership(ENVIRONMENT);

      expect(published.done).toBe(true);
      expect(inherited).toBeNull();
      const { supervisorRunStatePath } = await import("../lifecycle-files");
      const runStatePath = supervisorRunStatePath(ENVIRONMENT);
      const fs = await import("node:fs/promises");
      expect(
        (await fs.readdir(dirname(runStatePath))).filter((name) =>
          name.endsWith(".inherit"),
        ),
      ).toEqual([]);
    },
  );

  // A `supervisor.json` naming a DIFFERENT pid than the
  // run state's predecessor is just as much evidence the predecessor never
  // reached its own exit cleanup (a second supervisor's live record, or a
  // stale one from a third process) - never inherited either.
  it("a supervisor.json naming a pid other than the run state's predecessor is not inherited either", async () => {
    mockProbe([], "dead");
    const identity = await validIdentity();
    await writePredecessor({ adopted: true, identity });
    await writeSupervisorJsonNaming(PREDECESSOR_PID + 1);
    const { readInheritableRunOwnership } = await import("../lifecycle-files");
    expect(await readInheritableRunOwnership(ENVIRONMENT)).toBeNull();
    await expectOwedClaimRestored();
  });

  it("refuses inheritance while supervisor.json is held under a live claim", async () => {
    mockProbe([], "dead");
    const identity = await validIdentity();
    await writePredecessor({ adopted: true, identity });
    const { supervisorRecordPath } =
      await import("@traycer/protocol/config/supervisor-record");
    const { hostHomeDir } = await import("../../store/paths");
    const { ownPidStartFingerprintAsync } =
      await import("@traycer/protocol/config/credentials-lock");
    const { recordClaimPath } =
      await import("@traycer/protocol/config/record-claim");
    const recordPath = supervisorRecordPath(hostHomeDir(ENVIRONMENT));
    const held = recordClaimPath(recordPath, "release", {
      pid: process.pid,
      fingerprint: await ownPidStartFingerprintAsync(),
    });
    writeFileSync(held, "claim");

    const { readInheritableRunOwnership } = await import("../lifecycle-files");
    expect(await readInheritableRunOwnership(ENVIRONMENT)).toBeNull();
    await expect(
      (await import("node:fs/promises")).access(held),
    ).resolves.toBeUndefined();
    await expectOwedClaimRestored();
  });

  // A stop exit that DID reach `removeSupervisorRecords`
  // but whose run-state half of the removal failed (`rename` rejects) is the
  // same observable shape as a never-attempted removal: `supervisor.json`
  // gone, `supervisor-run.json` left behind. Nothing a successor may inherit
  // survives it either.
  it("a stop exit whose run-state removal failed leaves nothing a successor inherits", async () => {
    const identity = await validIdentity();
    const { writeSupervisorRecords, supervisorRunStatePath } =
      await import("../lifecycle-files");
    await writeSupervisorRecords(ENVIRONMENT, {
      record: {
        v: 1,
        pid: PREDECESSOR_PID,
        cliVersion: "0.0.0-test",
        capabilities: ["lifecycle-policy-v1"],
        startedAt: "2026-09-24T00:00:00.000Z",
      },
      runState: {
        v: 1,
        supervisorPid: PREDECESSOR_PID,
        supervisorStartIdentity: identity,
        admission: "unattended",
        origin: null,
        adopted: true,
        lastPresence: {
          pid: 777,
          onExit: "stop",
          liveness: "alive",
          observedAt: "2026-09-24T00:00:00.000Z",
        },
        updatedAt: "2026-09-24T00:00:00.000Z",
      },
    });
    const runStatePath = supervisorRunStatePath(ENVIRONMENT);

    vi.doMock("node:fs/promises", async (importOriginal) => {
      const actual = await importOriginal<typeof import("node:fs/promises")>();
      return {
        ...actual,
        rename: (oldPath: string, newPath: string) => {
          if (oldPath === runStatePath) {
            const busy = new Error("resource busy");
            return Promise.reject(Object.assign(busy, { code: "EBUSY" }));
          }
          return actual.rename(oldPath, newPath);
        },
      };
    });
    vi.resetModules();
    const { removeSupervisorRecords: removeSupervisorRecordsUnderFailure } =
      await import("../lifecycle-files");

    // `supervisor.json` removes cleanly; `supervisor-run.json`'s rename
    // rejects, so `removeIfOwned` gives up and leaves it in place.
    await removeSupervisorRecordsUnderFailure(
      ENVIRONMENT,
      PREDECESSOR_PID,
      "all",
    );

    mockProbe([], "dead");
    vi.resetModules();
    const { readInheritableRunOwnership } = await import("../lifecycle-files");
    expect(await readInheritableRunOwnership(ENVIRONMENT)).toBeNull();
  });
});
