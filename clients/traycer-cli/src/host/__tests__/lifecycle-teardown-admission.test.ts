import { rmSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import {
  readUpdateAttemptRecord,
  updateAttemptLockPath,
  updateAttemptRecordPath,
  type HostUpdateAttemptRecord,
} from "@traycer-clients/shared/host-update";
import { readHostTeardownProcesses } from "@traycer-clients/shared/host-lifecycle";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import type { HostInstallRecord } from "@traycer/protocol/config/installation-records";

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

// The supervisor's Linked-mode lifecycle teardown
// (`createLifecycleTeardownPlatform().withLock`, `update-mutation.ts`
// ~591-610) takes its lock under admission `lifecycle-teardown-maintenance`.
// `lifecycleTeardownDisposition` (`clients/shared/host-update/contender.ts`
// ~1356) admits EVERY `waiting-to-activate` record unconditionally, with no
// claim/install check at all - unlike `supervisorRelaunchDisposition`
// (~1458-1487), which judges every later start against that record and
// REFUSES a `waiting-to-activate` whose claim is missing, whose claim
// generation disagrees with the installed one, or whose installed version
// disagrees with the claim or the target. So the teardown can stop a host
// that nothing can ever start again: it admits parks that the very next
// start (supervisor relaunch, or `host ensure`) would refuse.
//
// The review's ruling: the teardown should admit `waiting-to-activate` only where
// `supervisorRelaunchDisposition` would. This suite drives the REAL
// `createLifecycleTeardownPlatform().withLock("production", run)` against a
// real attempt record on disk, proving today's over-admission (b1-b4, RED)
// and pinning the shapes that are already correct on both sides of the fix
// (b5-b8, GREEN guards).
//
// HOME is redirected to a private temp dir BEFORE anything reads it -
// `withLock` reaches the real outer attempt lock and `hostHomeDir()`, same
// reasoning as `cli-finalize-upgrade-over-update-attempt.test.ts`.
const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const { mkdtempSync } = await import("node:fs");
  const { join } = await import("node:path");
  if (osHome.current === "") {
    osHome.current = mkdtempSync(
      join(actual.tmpdir(), "traycer-lifecycle-teardown-admission-test-"),
    );
  }
  return { ...actual, homedir: () => osHome.current };
});

const mocks = vi.hoisted(() => ({
  readHostInstallRecordMock: vi.fn(),
  probeCliScopedFileLockMock: vi.fn(),
  pid: vi.fn(),
  pidEvidence: vi.fn(),
  probeIdentity: vi.fn(),
  asyncIdentity: vi.fn(),
  guardedClaim: vi.fn(),
  shutdownRpc: vi.fn(),
  refuseReceiptRename: false,
}));

vi.mock("@traycer/protocol/config/credentials-fs", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@traycer/protocol/config/credentials-fs")
    >();
  return {
    ...actual,
    renameWithWindowsRetry: (
      ...args: Parameters<typeof actual.renameWithWindowsRetry>
    ) => {
      if (
        mocks.refuseReceiptRename &&
        args[1].endsWith("teardown-processes.json")
      ) {
        return Promise.reject(
          new Error("fixture filesystem details must not be logged"),
        );
      }
      return actual.renameWithWindowsRetry(...args);
    },
  };
});

// Same seam `cli-finalize-upgrade-over-update-attempt.test.ts` mocks: the
// CLI-side reader `readSupervisorRelaunchInstalledIdentity`
// (`update-contender.ts`) calls straight through to this, so a real install
// record never needs to be staged on disk in the exact bytes
// `readHostInstallRecord`'s own decoder expects.
vi.mock("../../manifest/host-install", () => ({
  readHostInstallRecord: mocks.readHostInstallRecordMock,
}));

vi.mock("../../store/cli-lock", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../store/cli-lock")>()),
  probeCliScopedFileLock: mocks.probeCliScopedFileLockMock,
}));

vi.mock("../pid-metadata", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../pid-metadata")>()),
  readHostPidMetadata: mocks.pid,
  readHostPidMetadataEvidence: mocks.pidEvidence,
}));
vi.mock("../../store/process-identity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../store/process-identity")>()),
  getPublishedProcessIdentityVerdict: mocks.probeIdentity,
  verifyProcessIdentityAsync: mocks.asyncIdentity,
}));
vi.mock("../../internal/host-rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../internal/host-rpc")>()),
  callHostRpcAtEndpoint: mocks.shutdownRpc,
  callHostRpcAtEndpointRequiringCapability: mocks.guardedClaim,
}));

import { createLifecycleTeardownPlatform } from "../update-mutation";
import {
  createLifecycleTeardown,
  TEARDOWN_SUCCESSOR_EVIDENCE_UNAVAILABLE,
  type TeardownAttemptResult,
} from "../lifecycle-teardown";
import { createCliLogger } from "../../logger";
import type { HostPidMetadata } from "../pid-metadata";
import { CLI_ERROR_CODES, type CliError } from "../../runner/errors";
import {
  cliLogPath,
  cliLockPath,
  hostHomeDir,
  hostStopIntentPath,
} from "../../store/paths";
import type { CliScopedFileLockProbe } from "../../store/cli-lock";

beforeAll(() => {
  expect(osHome.current).not.toBe("");
  expect(hostHomeDir("production")).toBe(
    join(osHome.current, ".traycer", "host"),
  );
});
beforeEach(() => {
  mocks.pid.mockReset().mockResolvedValue(null);
  mocks.pidEvidence.mockReset().mockResolvedValue({ kind: "absent" });
  mocks.probeIdentity.mockReset().mockResolvedValue("indeterminate");
  mocks.asyncIdentity.mockReset().mockResolvedValue("indeterminate");
  mocks.guardedClaim.mockReset();
  mocks.shutdownRpc.mockReset();
  mocks.refuseReceiptRename = false;
});

afterAll(() => {
  rmSync(osHome.current, { recursive: true, force: true });
});

afterEach(async () => {
  vi.clearAllMocks();
  const host = join(osHome.current, ".traycer", "host");
  expect(hostHomeDir("production")).toBe(host);
  await rm(host, { recursive: true, force: true });
});

const INSTALLED_VERSION = "2.0.0";

it.each([
  { mismatch: "none", expected: true },
  { mismatch: "reason", expected: false },
  { mismatch: "start-identity", expected: false },
  { mismatch: "intent", expected: false },
  { mismatch: "acquired-after-intent", expected: false },
] as const)(
  "checks native teardown ownership before yielding ($mismatch)",
  async ({ mismatch, expected }) => {
    const environment = "production";
    const hostHome = hostHomeDir(environment);
    const pid = process.pid + 1;
    const now = Date.now();
    const holder = {
      pid,
      reason: "host-controller-deregister",
      startedAt: new Date(now - 2).toISOString(),
      processStartedAtMs: now - 100,
      processStartIdentity: "darwin:fixture-start",
      hostname: null,
      token: "fixture-lock",
    };
    const cliLock = {
      kind: "held",
      liveness: "alive-same",
      holder,
    } satisfies CliScopedFileLockProbe;
    const attemptLock = {
      ...cliLock,
      holder: {
        ...holder,
        reason:
          mismatch === "reason" ? "host-controller-remove" : holder.reason,
        startedAt:
          mismatch === "acquired-after-intent"
            ? new Date(now + 1).toISOString()
            : holder.startedAt,
        processStartIdentity:
          mismatch === "start-identity"
            ? "darwin:other-start"
            : holder.processStartIdentity,
      },
    };
    const locks = new Map([
      [cliLockPath(environment), cliLock],
      [updateAttemptLockPath(hostHome), attemptLock],
    ]);
    mocks.probeCliScopedFileLockMock.mockImplementation(async (path: string) =>
      locks.get(path),
    );
    await mkdir(hostHome, { recursive: true });
    await writeFile(
      hostStopIntentPath(environment),
      JSON.stringify({
        v: 1,
        requestedAt: new Date(now).toISOString(),
        requestedByPid: pid,
        reason: mismatch === "intent" ? "restart" : "uninstall",
      }),
    );

    await expect(
      createLifecycleTeardownPlatform().enclosingStop(environment),
    ).resolves.toBe(expected);
  },
);

function sampleInstallRecord(version: string): HostInstallRecord {
  return {
    installId: `install-${version}`,
    version,
    runtimeVersion: null,
    platform: "darwin",
    arch: "arm64",
    installedAt: "2026-01-01T00:00:00.000Z",
    source: { kind: "registry", value: version },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    signatureKeyId: "test-key",
    sizeBytes: 1,
    executablePath: "/tmp/traycer-host",
    executableSha256: null,
  };
}

// Copied inline, same base shape as
// `cli-finalize-upgrade-over-update-attempt.test.ts`'s `attemptRecord`.
function attemptRecord(
  overrides: Partial<HostUpdateAttemptRecord>,
): HostUpdateAttemptRecord {
  return {
    schemaVersion: 2,
    attemptId: "attempt-1",
    generation: 1,
    sequence: 1,
    trigger: "manual",
    targetVersion: "1.2.3",
    phase: "downloading",
    execution: "active",
    continuation: null,
    progress: null,
    startedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    completedAt: null,
    error: null,
    ...overrides,
  };
}

async function writeAttemptRecord(
  hostHomeDirPath: string,
  overrides: Partial<HostUpdateAttemptRecord>,
): Promise<void> {
  await mkdir(hostHomeDirPath, { recursive: true });
  await writeFile(
    updateAttemptRecordPath(hostHomeDirPath),
    `${JSON.stringify(attemptRecord(overrides))}\n`,
    "utf8",
  );
}

async function runTeardown(): Promise<{
  readonly ran: boolean;
  readonly error: CliError | null;
}> {
  let ran = false;
  const run = async (
    _verify: () => Promise<void>,
  ): Promise<TeardownAttemptResult> => {
    ran = true;
    return { kind: "complete" };
  };
  try {
    await createLifecycleTeardownPlatform().withLock("production", run);
    return { ran, error: null };
  } catch (cause) {
    return { ran, error: cause as CliError };
  }
}

it.each([
  "already retained",
  "seen before purge",
  "seen before fence",
  "receipt write failed",
] as const)(
  "requires a guarded supervisor retry to prove an unpublished process gone (%s)",
  async (source) => {
    const environment = "production";
    const home = hostHomeDir(environment);
    await writeAttemptRecord(home, {
      phase: "waiting-for-work",
      execution: "parked",
      continuation: "resume-apply",
    });
    const host: HostPidMetadata = {
      pid: 4429,
      hostId: "test-host",
      version: INSTALLED_VERSION,
      websocketUrl: "ws://127.0.0.1:51110/rpc",
      startedAt: "2026-11-29T10:00:00.000Z",
      processStartIdentity: "linux:fixture-boot 6",
      processStartIdentityRead: "present",
      layer0: null,
      layer0Slot: null,
    };
    const old = { pid: 4430, startIdentity: "linux:fixture-boot 4" };
    const foreign: HostPidMetadata = {
      ...host,
      pid: old.pid,
      processStartIdentity: old.startIdentity,
    };
    if (source === "already retained") {
      await writeFile(
        join(home, "teardown-processes.json"),
        JSON.stringify({ v: 1, processes: [old] }),
      );
    }
    const first = await readUpdateAttemptRecord(home);
    if (first.kind !== "valid") throw new Error("missing test park");
    mocks.pid.mockResolvedValue(host);
    mocks.pidEvidence.mockResolvedValue({ kind: "read", metadata: host });
    mocks.guardedClaim.mockResolvedValue({
      granted: { token: "fixture-token" },
    });
    let ended = false;
    let retiredOld = false;
    const observing = Promise.withResolvers<void>();
    const observed = Promise.withResolvers<void>();
    mocks.asyncIdentity.mockImplementation(async () =>
      ended ? "dead" : "alive-same",
    );
    mocks.probeIdentity.mockImplementation(async (pid: number) => {
      if (pid === old.pid && source === "seen before purge") {
        observing.resolve();
        await observed.promise;
      }
      if (pid === old.pid) return retiredOld ? "mismatch" : "current";
      return ended ? "dead" : "current";
    });
    mocks.shutdownRpc.mockImplementation(async (method: string) => {
      expect(method).toBe("lifecycle.commitShutdown");
      expect(await readHostTeardownProcesses(home)).toContainEqual({
        pid: host.pid,
        startIdentity: host.processStartIdentity,
      });
      ended = true;
      mocks.pid.mockResolvedValue(
        source === "seen before purge" ? foreign : null,
      );
      mocks.pidEvidence.mockResolvedValue({ kind: "absent" });
      if (source === "seen before fence" || source === "receipt write failed") {
        mocks.pidEvidence
          .mockImplementationOnce(async () => {
            observing.resolve();
            await observed.promise;
            return { kind: "absent" };
          })
          .mockResolvedValueOnce({ kind: "read", metadata: foreign });
      }
      return { committed: true };
    });
    const child = {
      pid: host.pid,
      ended: () => ended,
      waitForEnd: async () => ended,
      signal: vi.fn(),
    };
    const teardown = createLifecycleTeardown({
      environment,
      logger: createCliLogger(environment),
      platform: createLifecycleTeardownPlatform(),
      ownChild: () => child,
      commit: vi.fn(),
    });

    const attempt = () =>
      teardown.attempt(
        async () => true,
        () => false,
      );
    const firstTeardown = attempt();
    if (source !== "already retained") {
      await observing.promise;
      mocks.pid.mockResolvedValue(null);
      mocks.refuseReceiptRename = source === "receipt write failed";
      observed.resolve();
    }
    await expect(firstTeardown).resolves.toEqual({
      kind: "retry",
      reason:
        source === "receipt write failed"
          ? TEARDOWN_SUCCESSOR_EVIDENCE_UNAVAILABLE
          : "park-fence-unconfirmed",
    });
    expect(await readUpdateAttemptRecord(home)).toEqual(first);
    if (source === "receipt write failed") {
      expect(await readHostTeardownProcesses(home)).toEqual([
        { pid: host.pid, startIdentity: host.processStartIdentity },
      ]);
      const rows = (await readFile(cliLogPath(environment), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(rows.filter((row) => row.level === "warn")).toEqual([
        {
          timestamp: expect.any(String),
          level: "warn",
          message:
            "Traycer couldn't confirm an earlier host stop finished. Run 'traycer host restart', then try again.",
          fields: {
            slot: environment,
            errorClass: "HostTeardownProcessEvidenceError",
          },
          error: null,
        },
      ]);
      return;
    }
    expect(await readHostTeardownProcesses(home)).toContainEqual(old);

    await expect(attempt()).resolves.toEqual({
      kind: "retry",
      reason: "park-fence-unconfirmed",
    });
    expect(await readUpdateAttemptRecord(home)).toEqual(first);
    retiredOld = true;
    await expect(attempt()).resolves.toEqual({ kind: "complete" });
    expect(await readHostTeardownProcesses(home)).toEqual([]);
    expect(await readUpdateAttemptRecord(home)).toMatchObject({
      kind: "valid",
      value: { sequence: first.value.sequence + 1 },
    });
    expect(mocks.guardedClaim).toHaveBeenCalledTimes(1);
    expect(child.signal).not.toHaveBeenCalled();
  },
);

describe("createLifecycleTeardownPlatform().withLock - admission over a standing update-attempt record", () => {
  it("(b1) waiting-to-activate with NO claim: refused, run never called", async () => {
    const hostHomeDirPath = hostHomeDir("production");
    const installRecord = sampleInstallRecord(INSTALLED_VERSION);
    mocks.readHostInstallRecordMock.mockResolvedValue(installRecord);
    await writeAttemptRecord(hostHomeDirPath, {
      phase: "waiting-to-activate",
      execution: "parked",
      continuation: "activate",
      targetVersion: INSTALLED_VERSION,
      // No `claim` at all - the shape the real decoder accepts for a park
      // (`parseClaimBaseline` is not phase-gated), and the exact shape
      // `supervisorRelaunchDisposition` refuses ("A claim-less park is
      // REFUSED, deliberately").
    });

    const { ran, error } = await runTeardown();

    expect(ran).toBe(false);
    expect(error?.code).toBe(CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE);
  });

  it("(b2) waiting-to-activate, claim installGeneration mismatched: refused, run never called", async () => {
    const hostHomeDirPath = hostHomeDir("production");
    const installRecord = sampleInstallRecord(INSTALLED_VERSION);
    mocks.readHostInstallRecordMock.mockResolvedValue(installRecord);
    await writeAttemptRecord(hostHomeDirPath, {
      phase: "waiting-to-activate",
      execution: "parked",
      continuation: "activate",
      targetVersion: INSTALLED_VERSION,
      claim: {
        installedVersion: INSTALLED_VERSION,
        installGeneration:
          "mismatched-generation-does-not-match-install-record",
        stageFingerprint: null,
        allowDowngrade: false,
        acceptStoreFormatLoss: false,
      },
    });

    const { ran, error } = await runTeardown();

    expect(ran).toBe(false);
    expect(error?.code).toBe(CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE);
  });

  it("(b3) waiting-to-activate, claim matches the shape, install record ABSENT: refused, run never called", async () => {
    const hostHomeDirPath = hostHomeDir("production");
    mocks.readHostInstallRecordMock.mockResolvedValue(null);
    await writeAttemptRecord(hostHomeDirPath, {
      phase: "waiting-to-activate",
      execution: "parked",
      continuation: "activate",
      targetVersion: INSTALLED_VERSION,
      claim: {
        installedVersion: INSTALLED_VERSION,
        installGeneration: encodeInstallGeneration(
          sampleInstallRecord(INSTALLED_VERSION),
        ),
        stageFingerprint: null,
        allowDowngrade: false,
        acceptStoreFormatLoss: false,
      },
    });

    const { ran, error } = await runTeardown();

    expect(ran).toBe(false);
    expect(error?.code).toBe(CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE);
  });

  it("(b4) waiting-to-activate, claim matches the install record, but installed version != target: refused, run never called", async () => {
    const hostHomeDirPath = hostHomeDir("production");
    const installRecord = sampleInstallRecord(INSTALLED_VERSION);
    mocks.readHostInstallRecordMock.mockResolvedValue(installRecord);
    await writeAttemptRecord(hostHomeDirPath, {
      phase: "waiting-to-activate",
      execution: "parked",
      continuation: "activate",
      // The target this park is FOR is not the version actually installed -
      // the claim still names the installed identity faithfully, so only the
      // target/installed mismatch triggers the refusal.
      targetVersion: "9.9.9",
      claim: {
        installedVersion: INSTALLED_VERSION,
        installGeneration: encodeInstallGeneration(installRecord),
        stageFingerprint: null,
        allowDowngrade: false,
        acceptStoreFormatLoss: false,
      },
    });

    const { ran, error } = await runTeardown();

    expect(ran).toBe(false);
    expect(error?.code).toBe(CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE);
  });

  it("(b5) guard: waiting-to-activate, claim and install match, target == installed: run IS called", async () => {
    const hostHomeDirPath = hostHomeDir("production");
    const installRecord = sampleInstallRecord(INSTALLED_VERSION);
    mocks.readHostInstallRecordMock.mockResolvedValue(installRecord);
    await writeAttemptRecord(hostHomeDirPath, {
      phase: "waiting-to-activate",
      execution: "parked",
      continuation: "activate",
      targetVersion: INSTALLED_VERSION,
      claim: {
        installedVersion: INSTALLED_VERSION,
        installGeneration: encodeInstallGeneration(installRecord),
        stageFingerprint: null,
        allowDowngrade: false,
        acceptStoreFormatLoss: false,
      },
    });

    const { ran, error } = await runTeardown();

    expect(error).toBeNull();
    expect(ran).toBe(true);
  });

  it("(b6) guard: waiting-for-work: run IS called", async () => {
    const hostHomeDirPath = hostHomeDir("production");
    mocks.readHostInstallRecordMock.mockResolvedValue(
      sampleInstallRecord(INSTALLED_VERSION),
    );
    await writeAttemptRecord(hostHomeDirPath, {
      phase: "waiting-for-work",
      execution: "parked",
      continuation: "resume-apply",
      targetVersion: "9.9.9",
    });

    const { ran, error } = await runTeardown();

    expect(error).toBeNull();
    expect(ran).toBe(true);
  });

  it("(b7) guard: downloading (a live, non-parked phase): refused, run never called", async () => {
    const hostHomeDirPath = hostHomeDir("production");
    mocks.readHostInstallRecordMock.mockResolvedValue(
      sampleInstallRecord(INSTALLED_VERSION),
    );
    await writeAttemptRecord(hostHomeDirPath, {
      phase: "downloading",
      execution: "active",
      continuation: null,
      targetVersion: "9.9.9",
    });

    const { ran, error } = await runTeardown();

    expect(ran).toBe(false);
    expect(error?.code).toBe(CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE);
  });

  it("(b8) guard: no record at all: run IS called", async () => {
    mocks.readHostInstallRecordMock.mockResolvedValue(
      sampleInstallRecord(INSTALLED_VERSION),
    );

    const { ran, error } = await runTeardown();

    expect(error).toBeNull();
    expect(ran).toBe(true);
  });
});
