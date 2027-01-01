import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandContext } from "../../runner/runner";
import type { RuntimeContext } from "../../runner/runtime";
import { noopLogger } from "../../logger";
import type { HostPidMetadata } from "../../host/pid-metadata";
import type { BootstrapLogEntry } from "../../host/bootstrap-log";
import type {
  HostUpdateAttemptRead,
  HostUpdateAttemptRecord,
  HostUpdateLastAttempt,
} from "@traycer-clients/shared/host-update";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import type { HostInstallRecord } from "../../manifest/host-install";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

// CLI-001: `host status` reads state, it never provisions. This used to call
// `maybeAutoBootstrap` first, so asking a clean machine for its status could
// install a host, register an OS service, and start it - none of which the
// command's own help text ("Show host status") promised. The fix deleted
// `host/auto-bootstrap.ts` entirely and pinned the payload's `bootstrap`
// field at `null` (mirroring `commands/login.ts`, which had already dropped
// its own auto-bootstrap call for the same reason).
//
// This file replaces the deleted `auto-bootstrap-integration.test.ts`, which
// pinned the OPPOSITE contract (status triggers bootstrap). The strong
// property worth pinning now is not just "the payload looks right" but
// "status never even imports a provisioning path" - so `../../host/provision`
// and `../../service` are mocked and asserted untouched, not merely absent
// from the payload.

const mocks = vi.hoisted(() => ({
  readHostPidMetadataMock: vi.fn(),
  matchLiveIdentityMock: vi.fn(() => "same"),
  readBootstrapMarkersMock: vi.fn(),
  readBootstrapLogTailMock: vi.fn(),
  isProcessAliveMock: vi.fn(),
  provisionHostMock: vi.fn(),
  createServiceControllerMock: vi.fn(),
  readHostLifecycleSnapshotMock: vi.fn(),
  readUpdateAttemptRecordMock: vi.fn(),
  readHandoffFailureMock: vi.fn(),
  hostHome: "",
  hostInstallRecordPathValue: "",
}));

vi.mock("../../store/process-identity", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../store/process-identity")>();
  return {
    ...actual,
    matchLiveProcessStartIdentity: mocks.matchLiveIdentityMock,
  };
});

vi.mock("../../host/pid-metadata", async () => {
  // Only the read is stubbed; `publishedHostProcessGone` stays real so
  // `running` follows the (mocked) `isProcessAlive` as the command does.
  const actual = await vi.importActual<
    typeof import("../../host/pid-metadata")
  >("../../host/pid-metadata");
  return {
    ...actual,
    readHostPidMetadata: mocks.readHostPidMetadataMock,
  };
});

vi.mock("../../host/bootstrap-log", () => ({
  readBootstrapMarkers: mocks.readBootstrapMarkersMock,
  readBootstrapLogTail: mocks.readBootstrapLogTailMock,
}));

// Spread the real module: `host status` now reads the install record (through
// `manifest/host-install`) to tell a resumable park from a stale one, and that
// module imports further path helpers. Only the two the command's own reads
// resolve are redirected; `mocks.hostHome` holds no install record, so a
// parked fixture reads as "does not match the install" unless it is claim-less.
vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return {
    ...actual,
    bootstrapLogPath: () => "/tmp/test-bootstrap.log",
    hostHomeDir: () => mocks.hostHome,
    hostEnrollmentRecordPath: () => join(mocks.hostHome, "enrollment.json"),
    // `manifest/host-install` resolves its own path through this helper, not
    // through `hostHomeDir`; without the override these tests read the
    // machine's REAL install record (CodeRabbit, traycer#2208). Overridden per
    // test when a record is needed; the default is an absent file.
    hostInstallRecordPath: () => mocks.hostInstallRecordPathValue,
  };
});

// The lifecycle read probes pids and reads the real host home; only the read
// is stubbed, the row rendering stays real.
vi.mock("../../host/lifecycle-snapshot", async () => {
  const actual = await vi.importActual<
    typeof import("../../host/lifecycle-snapshot")
  >("../../host/lifecycle-snapshot");
  return {
    ...actual,
    readHostLifecycleSnapshot: mocks.readHostLifecycleSnapshotMock,
  };
});

vi.mock("../../store/cli-lock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/cli-lock")>();
  return { ...actual, isProcessAlive: mocks.isProcessAliveMock };
});

// A read of host status must never import (let alone call) a provisioning
// path - this is the strong property CLI-001 asks for, not merely "the
// payload's bootstrap field is null".
vi.mock("../../host/provision", () => ({
  provisionHost: mocks.provisionHostMock,
}));

vi.mock("../../service", () => ({
  createServiceController: mocks.createServiceControllerMock,
}));

// The receipt a handed-off command leaves when it did not finish.
vi.mock("../../service/windows-host-stop", () => ({
  readWindowsHostHandoffFailure: mocks.readHandoffFailureMock,
}));

// Only `readUpdateAttemptRecord` is stubbed - everything else (types,
// `parkedActivationMatchesInstall`, etc.) stays the real module via
// `importOriginal`, matching this file's pattern for `store/cli-lock` above.
vi.mock("@traycer-clients/shared/host-update", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@traycer-clients/shared/host-update")
    >();
  return {
    ...actual,
    readUpdateAttemptRecord: mocks.readUpdateAttemptRecordMock,
  };
});

import { hostStatusCommand } from "../host-status";
import {
  acquireUpdateAttemptLock,
  removeHostUpdateLastAttempt,
  writeHostUpdateLastAttempt,
} from "@traycer-clients/shared/host-update";
import { hostHomeDir } from "../../store/paths";
import type { HostLifecycleSnapshot } from "../../host/lifecycle-snapshot";

function makeRuntime(overrides: Partial<RuntimeContext>): RuntimeContext {
  return {
    json: false,
    quiet: false,
    noProgress: false,
    noBootstrap: false,
    nonInteractive: false,
    environment: "production",
    logger: noopLogger,
    ...overrides,
  };
}

function makeCtx(runtime: RuntimeContext): CommandContext {
  return {
    runtime,
    output: {
      progress: vi.fn(),
      human: vi.fn(),
      humanRequired: vi.fn(),
      emitResult: vi.fn(),
      emitError: vi.fn(),
    },
    progress: vi.fn(),
  };
}

const runningPidMetadata: HostPidMetadata = {
  pid: 4242,
  hostId: "host-1",
  version: "1.7.2",
  websocketUrl: "ws://127.0.0.1:9876",
  startedAt: "2026-08-01T00:00:00.000Z",
  processStartIdentity: null,
  processStartIdentityRead: "absent",
  layer0: null,
  layer0Slot: null,
};

const bootstrapMarkers: readonly BootstrapLogEntry[] = [];

const lifecycleSnapshot: HostLifecycleSnapshot = {
  policy: {
    state: "absent",
    mode: "background",
    rev: null,
    updatedAt: null,
    updatedBy: null,
    path: "/tmp/lifecycle-policy.json",
  },
  presence: {
    state: "absent",
    pid: null,
    onExit: null,
    policyRev: null,
    liveness: null,
  },
  supervisor: {
    state: "absent",
    pid: null,
    cliVersion: null,
    capabilities: [],
    liveness: null,
    enforcesLifecyclePolicy: false,
  },
  run: null,
  owner: { kind: "unknown" },
};

// Mirrors `attempt-record-test-support.ts`'s `attemptRecord()` fixture -
// only the fields these tests override differ per case, everything else is
// a plain terminal-shaped default. Kept local because this file mocks the
// whole shared `host-update` read, not a real on-disk record.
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

function validRead(
  overrides: Partial<HostUpdateAttemptRecord>,
): HostUpdateAttemptRead {
  return { kind: "valid", value: attemptRecord(overrides), version: 2 };
}

let hostHomeParent: string | undefined;

// Mirrors `host-restart.test.ts`'s `writeInstallRecordForAttestation` fixture
// shape - only the fields these tests override differ per case.
function installRecordFixture(
  overrides: Partial<HostInstallRecord>,
): HostInstallRecord {
  return {
    installId: "host-status-observational-install",
    version: "2.0.0",
    runtimeVersion: null,
    platform: "darwin",
    arch: "arm64",
    installedAt: "2026-01-01T00:00:00.000Z",
    source: { kind: "registry", value: "2.0.0" },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    signatureKeyId: "test-key",
    sizeBytes: 1,
    executablePath: join(mocks.hostHome, "host", "traycer-host"),
    executableSha256: null,
    ...overrides,
  };
}

// Per-test temp dir for a written install record, torn down in `afterEach`.
// `hostInstallRecordPathValue` is reset to the absent default in the SAME
// `beforeEach` so a test that does not call this leaves the mock exactly
// where it started.
let installRecordTmpDir: string | null = null;

function pointInstallRecordAtTempFile(contents: string): void {
  installRecordTmpDir = mkdtempSync(
    join(tmpdir(), "traycer-host-status-install-"),
  );
  const path = join(installRecordTmpDir, "install.json");
  writeFileSync(path, contents, "utf8");
  mocks.hostInstallRecordPathValue = path;
}

// Same cleanup discipline as `pointInstallRecordAtTempFile`, but the path
// itself is a DIRECTORY rather than a file, so `readFile` throws a real
// errno (EISDIR) instead of parsing JSON. No chmod - CI may run as root,
// which ignores permission bits - so a directory is the reader's own
// unprivileged errno rather than a simulated one.
function pointInstallRecordAtTempDirectory(): void {
  installRecordTmpDir = mkdtempSync(
    join(tmpdir(), "traycer-host-status-install-"),
  );
  const path = join(installRecordTmpDir, "install.json");
  mkdirSync(path, { recursive: true });
  mocks.hostInstallRecordPathValue = path;
}

beforeEach(() => {
  vi.clearAllMocks();
  // Some status cases require the host home itself to be absent.
  hostHomeParent = mkdtempSync(join(tmpdir(), "host-status-"));
  mocks.hostHome = join(hostHomeParent, "host");
  mocks.readHostPidMetadataMock.mockResolvedValue(null);
  mocks.readBootstrapMarkersMock.mockResolvedValue(bootstrapMarkers);
  mocks.readBootstrapLogTailMock.mockResolvedValue("");
  mocks.isProcessAliveMock.mockReturnValue(false);
  mocks.readHostLifecycleSnapshotMock.mockResolvedValue(lifecycleSnapshot);
  mocks.readHandoffFailureMock.mockResolvedValue(null);
  // No update attempt record by default - most of these tests are about the
  // pre-existing payload shape and must not gain a hidden dependency on it.
  mocks.readUpdateAttemptRecordMock.mockResolvedValue({ kind: "absent" });
  mocks.hostInstallRecordPathValue = join(
    mocks.hostHome,
    "absent-install.json",
  );
});

afterEach(() => {
  if (hostHomeParent !== undefined) {
    rmSync(hostHomeParent, { recursive: true, force: true });
    hostHomeParent = undefined;
  }
  if (installRecordTmpDir !== null) {
    rmSync(installRecordTmpDir, { recursive: true, force: true });
    installRecordTmpDir = null;
  }
});

describe("hostStatusCommand - observational (CLI-001)", () => {
  it("never touches provisioning: provisionHost and createServiceController are not called", async () => {
    await hostStatusCommand(makeCtx(makeRuntime({})));

    expect(mocks.provisionHostMock).not.toHaveBeenCalled();
    expect(mocks.createServiceControllerMock).not.toHaveBeenCalled();
  });

  it("only shows a verification code from the running computer's public enrollment", async () => {
    mocks.readHostPidMetadataMock.mockResolvedValue(runningPidMetadata);
    mocks.isProcessAliveMock.mockReturnValue(true);
    mkdirSync(mocks.hostHome, { recursive: true });
    const path = join(mocks.hostHome, "enrollment.json");
    const record = {
      hostId: runningPidMetadata.hostId,
      publicKey: Buffer.alloc(32, 7).toString("base64"),
      pqPublicKey: null,
    };
    writeFileSync(path, JSON.stringify(record));
    const result = await hostStatusCommand(makeCtx(makeRuntime({})));
    const digest = createHash("sha256")
      .update('["traycer-host-verification-v1","host-1"]')
      .update(Buffer.alloc(32, 7))
      .digest("hex")
      .toUpperCase();
    expect(result.human).toContain(digest.replace(/(.{8})(?=.)/g, "$1-"));
    expect(result.human).not.toContain(record.publicKey);
    writeFileSync(path, JSON.stringify({ ...record, hostId: "other" }));
    expect(
      (await hostStatusCommand(makeCtx(makeRuntime({})))).human,
    ).not.toContain("Verification code");
  });

  it("payload pins bootstrap: null and leaves the observed fields as read", async () => {
    mocks.readHostPidMetadataMock.mockResolvedValue(runningPidMetadata);
    mocks.isProcessAliveMock.mockReturnValue(true);
    mocks.readBootstrapMarkersMock.mockResolvedValue(bootstrapMarkers);
    mocks.readBootstrapLogTailMock.mockResolvedValue("log tail");

    const result = await hostStatusCommand(makeCtx(makeRuntime({})));

    expect(result.data).toEqual({
      running: true,
      servingState: null,
      pidMetadata: runningPidMetadata,
      bootstrapMarkers,
      bootstrapLogPath: "/tmp/test-bootstrap.log",
      bootstrapLogTail: "log tail",
      bootstrap: null,
      lifecycle: lifecycleSnapshot,
      updateAttempt: null,
      lastUpdateAttempt: null,
      lastDownloadFailure: null,
      updateLockHolder: null,
    });
    expect(mocks.readHostLifecycleSnapshotMock).toHaveBeenCalledWith(
      "production",
      true,
    );
    expect(result.exitCode).toBe(0);
  });

  describe("the last handed-off command", () => {
    const FAILED = {
      kind: "accepted",
      command: "host restart",
      message: "Completion is unconfirmed.",
    };

    it("shows an accepted hand-off with unconfirmed completion", async () => {
      mocks.readHandoffFailureMock.mockResolvedValue(FAILED);

      const result = await hostStatusCommand(makeCtx(makeRuntime({})));

      expect(result.data).toMatchObject({ lastHandoffFailure: FAILED });
      expect(result.human).toContain(
        "The last `traycer host restart`: Completion is unconfirmed.",
      );
    });

    it("reports a completed command that did not relaunch without calling it unfinished", async () => {
      const receipt = {
        kind: "no-relaunch",
        command: "host restart",
        message: "host is now down pending activation",
      };
      mocks.readHandoffFailureMock.mockResolvedValue(receipt);
      const result = await hostStatusCommand(makeCtx(makeRuntime({})));
      expect(result.data).toMatchObject({ lastHandoffFailure: receipt });
      expect(result.human).toContain(
        "finished without relaunching: host is now down pending activation",
      );
      expect(result.human).not.toContain("did not finish");
    });
  });

  it("completes with exit 0 even when nothing is installed (pidMetadata null, not running)", async () => {
    mocks.readHostPidMetadataMock.mockResolvedValue(null);
    mocks.isProcessAliveMock.mockReturnValue(false);

    const result = await hostStatusCommand(makeCtx(makeRuntime({})));

    expect(result.exitCode).toBe(0);
    expect(result.data).toMatchObject({ running: false, bootstrap: null });
    expect(mocks.provisionHostMock).not.toHaveBeenCalled();
  });

  it("reads a machine with no update lock as no holder, and creates nothing", async () => {
    const result = await hostStatusCommand(makeCtx(makeRuntime({})));

    expect(result.data).toMatchObject({ updateLockHolder: null });
    expect(existsSync(mocks.hostHome)).toBe(false);
  });

  it("says who is changing the host while they are at it", async () => {
    mkdirSync(mocks.hostHome, { recursive: true });
    const held = await acquireUpdateAttemptLock({
      hostHomeDir: hostHomeDir("production"),
      reason: "desktop:host-download",
      waitMs: 0,
      pollIntervalMs: 25,
    });
    if (held.kind !== "acquired") throw new Error("the lock was not free");
    try {
      const result = await hostStatusCommand(makeCtx(makeRuntime({})));
      expect(result.data).toMatchObject({
        updateLockHolder: "The Traycer app is downloading a host update",
      });
      expect(result.human).toContain(
        "The Traycer app is downloading a host update.",
      );
    } finally {
      await held.handle.release();
    }
  });

  it("says how the last update ended, and who started it", async () => {
    const attempt = {
      command: "host update",
      initiator: "manual",
      outcome: "refused",
      targetVersion: "1.5.2",
      attemptId: null,
      code: "E_CLI_LOCK_BUSY",
      message: "The Traycer app is downloading a host update",
      recordedAt: "2026-11-01T06:57:02.000Z",
    } as const;
    await writeHostUpdateLastAttempt(hostHomeDir("production"), attempt, {
      info: vi.fn(),
    });
    try {
      const result = await hostStatusCommand(makeCtx(makeRuntime({})));
      expect(result.data).toMatchObject({
        lastUpdateAttempt: { ...attempt, recordedAt: expect.any(String) },
      });
      expect(result.human).toContain("Last update");
      expect(result.human).toContain("did not run");
      expect(result.human).toContain("1.5.2");
      expect(result.human).toContain("a command");
      expect(result.human).toContain(attempt.message);
    } finally {
      await removeHostUpdateLastAttempt(hostHomeDir("production"));
    }
  });

  describe("the last download", () => {
    const failure = {
      command: "host download",
      initiator: "desktop",
      outcome: "failed",
      targetVersion: "1.5.2",
      attemptId: null,
      code: null,
      message: "connection reset",
    } as const;
    const update = {
      ...failure,
      command: "host update",
      initiator: "manual",
      outcome: "complete",
      message: null,
    } as const;
    const write = (attempt: Omit<HostUpdateLastAttempt, "recordedAt">) =>
      writeHostUpdateLastAttempt(hostHomeDir("production"), attempt, {
        info: vi.fn(),
      });

    afterEach(async () => {
      await removeHostUpdateLastAttempt(hostHomeDir("production"));
    });

    it("shows beside the last update, not over it", async () => {
      await write({ ...update, outcome: "refused" });
      await write(failure);

      const result = await hostStatusCommand(makeCtx(makeRuntime({})));

      expect(result.human).toContain("Last update");
      expect(result.human).toContain("Last download");
      expect(result.human).toContain("connection reset");
    });

    it("a no-op says nothing about the bytes that never came", async () => {
      await write(failure);
      await write({ ...update, outcome: "no-op" });

      const result = await hostStatusCommand(makeCtx(makeRuntime({})));

      expect(result.human).toContain("Last download");
    });

    it("does not come back once an update has got past it", async () => {
      await write(failure);
      await write(update);
      await write({ ...update, targetVersion: "1.6.0", outcome: "refused" });

      const result = await hostStatusCommand(makeCtx(makeRuntime({})));

      expect(result.data).toMatchObject({ lastDownloadFailure: null });
      expect(result.human).not.toContain("Last download");
    });
  });

  it("human output on the not-running branch includes the 'host ensure' hint", async () => {
    mocks.readHostPidMetadataMock.mockResolvedValue(null);
    mocks.isProcessAliveMock.mockReturnValue(false);

    const result = await hostStatusCommand(makeCtx(makeRuntime({})));

    expect(result.human).toContain(
      "Run 'traycer host ensure' to install, register, and start the host.",
    );
  });

  it("human output on the running branch omits the 'host ensure' hint", async () => {
    mocks.readHostPidMetadataMock.mockResolvedValue(runningPidMetadata);
    mocks.isProcessAliveMock.mockReturnValue(true);

    const result = await hostStatusCommand(makeCtx(makeRuntime({})));

    expect(result.human).not.toContain("traycer host ensure");
  });

  it("human output includes the 'Lifecycle' section", async () => {
    const result = await hostStatusCommand(makeCtx(makeRuntime({})));

    expect(result.human).toContain("Lifecycle");
    // The rows themselves, not just the heading.
    expect(result.human).toContain("Lifecycle mode");
    expect(result.human).toContain("Supervisor");
  });

  it("names a corrupt lifecycle policy file as corrupt in the Lifecycle section", async () => {
    mocks.readHostLifecycleSnapshotMock.mockResolvedValue({
      ...lifecycleSnapshot,
      policy: {
        ...lifecycleSnapshot.policy,
        state: "invalid",
        path: "/tmp/lifecycle-policy.json",
      },
    });

    const result = await hostStatusCommand(makeCtx(makeRuntime({})));

    expect(result.human).toContain("Lifecycle");
    expect(result.human).toContain("corrupt");
  });

  // A Windows requested-kill is recorded as `killed` with the
  // handle-bound kill's exit CODE and no signal (`persistChildExit`). The
  // human renderer must show that code, not silently drop it the way a bare
  // `killed` (no code, no signal) would.
  it("renders a killed marker's exit code in both the Recent activity list and the Last phase row", async () => {
    mocks.readBootstrapMarkersMock.mockResolvedValue([
      {
        timestamp: "2026-08-01T00:00:00.000Z",
        phase: "killed",
        fields: { code: "4294967295" },
        writer: "supervisor",
      },
    ] satisfies readonly BootstrapLogEntry[]);

    const result = await hostStatusCommand(makeCtx(makeRuntime({})));

    expect(result.human).toContain("Recent activity");
    expect(result.human).toContain("code=4294967295");
    // The single-row "Last phase" summary uses the parenthesized form.
    expect(result.human).toContain("killed (code=4294967295)");
  });

  // The 2026-09-27 staging outage: a parked record made `host ensure` and
  // every service command refuse, and `host status` still pointed at
  // `ensure` - the exact refusal loop the reader had no way out of. `host
  // update` is the one command that resumes a park, so the not-running hint
  // must name it, and must NOT keep naming `ensure` once a record stands.
  describe("updateAttempt", () => {
    it("a parked record while not running: payload populated, hint names 'host update' and not 'host ensure'", async () => {
      mocks.readHostPidMetadataMock.mockResolvedValue(null);
      mocks.isProcessAliveMock.mockReturnValue(false);
      mocks.readUpdateAttemptRecordMock.mockResolvedValue(
        validRead({
          attemptId: "attempt-parked",
          targetVersion: "2.0.0",
          phase: "waiting-to-activate",
          execution: "parked",
          continuation: "activate",
        }),
      );

      const result = await hostStatusCommand(makeCtx(makeRuntime({})));

      expect(result.data).toMatchObject({
        running: false,
        updateAttempt: {
          attemptId: "attempt-parked",
          targetVersion: "2.0.0",
          phase: "waiting-to-activate",
          execution: "parked",
          continuation: "activate",
        },
      });
      expect(result.human).toContain("traycer host update");
      expect(result.human).not.toContain("traycer host ensure");
    });

    it("an active record (restarting/active) while not running: 'in progress' hint names 'host update'", async () => {
      mocks.readHostPidMetadataMock.mockResolvedValue(null);
      mocks.isProcessAliveMock.mockReturnValue(false);
      mocks.readUpdateAttemptRecordMock.mockResolvedValue(
        validRead({
          attemptId: "attempt-active",
          targetVersion: "2.0.0",
          phase: "restarting",
          execution: "active",
          continuation: "activate",
        }),
      );

      const result = await hostStatusCommand(makeCtx(makeRuntime({})));

      expect(result.data).toMatchObject({
        updateAttempt: { execution: "active" },
      });
      expect(result.human).toContain("in progress");
      expect(result.human).toContain("traycer host update");
    });

    it("a terminal record while not running: updateAttempt is null, old ensure hint stays", async () => {
      mocks.readHostPidMetadataMock.mockResolvedValue(null);
      mocks.isProcessAliveMock.mockReturnValue(false);
      mocks.readUpdateAttemptRecordMock.mockResolvedValue(
        validRead({ execution: "terminal", phase: "verifying" }),
      );

      const result = await hostStatusCommand(makeCtx(makeRuntime({})));

      expect(result.data).toMatchObject({ updateAttempt: null });
      expect(result.human).toContain(
        "Run 'traycer host ensure' to install, register, and start the host.",
      );
    });

    it("an unreadable/corrupt record while not running: updateAttempt is null and status never fails", async () => {
      mocks.readHostPidMetadataMock.mockResolvedValue(null);
      mocks.isProcessAliveMock.mockReturnValue(false);
      mocks.readUpdateAttemptRecordMock.mockResolvedValue({ kind: "corrupt" });

      const result = await hostStatusCommand(makeCtx(makeRuntime({})));

      expect(result.exitCode).toBe(0);
      expect(result.data).toMatchObject({ updateAttempt: null });
      expect(result.human).toContain(
        "Run 'traycer host ensure' to install, register, and start the host.",
      );
    });

    it("running host + parked record: no hint at all, but updateAttempt is still populated", async () => {
      mocks.readHostPidMetadataMock.mockResolvedValue(runningPidMetadata);
      mocks.isProcessAliveMock.mockReturnValue(true);
      mocks.readUpdateAttemptRecordMock.mockResolvedValue(
        validRead({
          attemptId: "attempt-parked-while-running",
          targetVersion: "2.0.0",
          phase: "waiting-to-activate",
          execution: "parked",
          continuation: "activate",
        }),
      );

      const result = await hostStatusCommand(makeCtx(makeRuntime({})));

      expect(result.data).toMatchObject({
        running: true,
        updateAttempt: { execution: "parked" },
      });
      expect(result.human).not.toContain("traycer host update");
      expect(result.human).not.toContain("traycer host ensure");
    });

    // `waiting-for-work` is the busy-before-apply checkpoint: no bytes are
    // placed yet, so the resume compares nothing and always proceeds -
    // `parkedActivationRelaunchable` answers `false` for it by design (it
    // admits only a claimed `waiting-to-activate` park), and `host status`
    // must not report that `false` as `null`-worthy "stale". A claim on the
    // record must not change that (traycer#2208 review).
    it("a waiting-for-work parked record with a claim while not running: parkMatchesInstall is null, hint is resumable", async () => {
      mocks.readHostPidMetadataMock.mockResolvedValue(null);
      mocks.isProcessAliveMock.mockReturnValue(false);
      mocks.readUpdateAttemptRecordMock.mockResolvedValue(
        validRead({
          attemptId: "attempt-waiting-for-work",
          targetVersion: "2.0.0",
          phase: "waiting-for-work",
          execution: "parked",
          continuation: "resume-apply",
          claim: {
            installedVersion: "1.7.0",
            installGeneration: "id:some-install",
            stageFingerprint: null,
            allowDowngrade: false,
            acceptStoreFormatLoss: false,
          },
        }),
      );

      const result = await hostStatusCommand(makeCtx(makeRuntime({})));

      expect(result.data).toMatchObject({
        updateAttempt: { parkMatchesInstall: null },
      });
      expect(result.human).toContain("run 'traycer host update' to resume it");
      expect(result.human).not.toContain("no longer matches");
      expect(result.human).not.toContain("traycer host ensure");
    });

    // A malformed `install.json` makes `readHostInstallRecord` throw
    // `HOST_INSTALL_RECORD_INVALID`; `parkedActivationRelaunchable` turns
    // that into `null` rather than propagating, and `host status` (an
    // OBSERVATIONAL read, CLI-001) must resolve rather than die on it.
    it("a claimed waiting-to-activate park whose install record is malformed JSON: command resolves, parkMatchesInstall null, hint names 'traycer host doctor'", async () => {
      mocks.readHostPidMetadataMock.mockResolvedValue(null);
      mocks.isProcessAliveMock.mockReturnValue(false);
      pointInstallRecordAtTempFile("{ not json");
      mocks.readUpdateAttemptRecordMock.mockResolvedValue(
        validRead({
          attemptId: "attempt-parked-unreadable-install",
          targetVersion: "2.0.0",
          phase: "waiting-to-activate",
          execution: "parked",
          continuation: "activate",
          claim: {
            installedVersion: "2.0.0",
            installGeneration: "id:whatever-install",
            stageFingerprint: null,
            allowDowngrade: false,
            acceptStoreFormatLoss: false,
          },
        }),
      );

      const result = await hostStatusCommand(makeCtx(makeRuntime({})));

      expect(result.exitCode).toBe(0);
      expect(result.data).toMatchObject({
        running: false,
        updateAttempt: { parkMatchesInstall: null },
      });
      expect(result.human).toContain("install record could not be read");
      expect(result.human).toContain("'traycer host doctor'");
    });

    // A DIRECTORY at the install record's path makes `readHostInstallRecord`
    // throw a real errno (EISDIR) rather than `HOST_INSTALL_RECORD_INVALID`;
    // the reader maps only ENOENT to "absent" and rethrows every other
    // errno, and `parkedActivationRelaunchable` folds that errno into `null`
    // the same way it folds malformed JSON. This pins the observational
    // path (`host status`) surviving it rather than dying (traycer#2208
    // review, Codex P2).
    it("a claimed waiting-to-activate park whose install record cannot be read (errno, not ENOENT): command resolves, parkMatchesInstall null, hint names 'traycer host doctor'", async () => {
      mocks.readHostPidMetadataMock.mockResolvedValue(null);
      mocks.isProcessAliveMock.mockReturnValue(false);
      pointInstallRecordAtTempDirectory();
      mocks.readUpdateAttemptRecordMock.mockResolvedValue(
        validRead({
          attemptId: "attempt-parked-unreadable-install-errno",
          targetVersion: "2.0.0",
          phase: "waiting-to-activate",
          execution: "parked",
          continuation: "activate",
          claim: {
            installedVersion: "2.0.0",
            installGeneration: "id:whatever-install",
            stageFingerprint: null,
            allowDowngrade: false,
            acceptStoreFormatLoss: false,
          },
        }),
      );

      const result = await hostStatusCommand(makeCtx(makeRuntime({})));

      expect(result.exitCode).toBe(0);
      expect(result.data).toMatchObject({
        running: false,
        updateAttempt: { parkMatchesInstall: null },
      });
      expect(result.human).toContain("install record could not be read");
      expect(result.human).toContain("'traycer host doctor'");
    });

    it("a claimed waiting-to-activate park whose claim matches a temp install record: parkMatchesInstall true, resumable hint", async () => {
      mocks.readHostPidMetadataMock.mockResolvedValue(null);
      mocks.isProcessAliveMock.mockReturnValue(false);
      const installed = installRecordFixture({
        installId: "host-status-matching-install",
        version: "2.0.0",
      });
      pointInstallRecordAtTempFile(JSON.stringify(installed));
      mocks.readUpdateAttemptRecordMock.mockResolvedValue(
        validRead({
          attemptId: "attempt-parked-matching-install",
          targetVersion: "2.0.0",
          phase: "waiting-to-activate",
          execution: "parked",
          continuation: "activate",
          claim: {
            installedVersion: "2.0.0",
            installGeneration: encodeInstallGeneration(installed),
            stageFingerprint: null,
            allowDowngrade: false,
            acceptStoreFormatLoss: false,
          },
        }),
      );

      const result = await hostStatusCommand(makeCtx(makeRuntime({})));

      expect(result.data).toMatchObject({
        updateAttempt: { parkMatchesInstall: true },
      });
      expect(result.human).toContain("run 'traycer host update' to resume it");
      expect(result.human).not.toContain("no longer matches");
    });

    it("a claimed waiting-to-activate park whose claim mismatches a temp install record: parkMatchesInstall false, stale hint", async () => {
      mocks.readHostPidMetadataMock.mockResolvedValue(null);
      mocks.isProcessAliveMock.mockReturnValue(false);
      const installed = installRecordFixture({
        installId: "host-status-mismatching-install",
        version: "2.0.0",
      });
      pointInstallRecordAtTempFile(JSON.stringify(installed));
      mocks.readUpdateAttemptRecordMock.mockResolvedValue(
        validRead({
          attemptId: "attempt-parked-mismatching-install",
          targetVersion: "2.0.0",
          phase: "waiting-to-activate",
          execution: "parked",
          continuation: "activate",
          claim: {
            // Disagrees with `installed.version` ("2.0.0") above.
            installedVersion: "1.6.0",
            installGeneration: encodeInstallGeneration(installed),
            stageFingerprint: null,
            allowDowngrade: false,
            acceptStoreFormatLoss: false,
          },
        }),
      );

      const result = await hostStatusCommand(makeCtx(makeRuntime({})));

      expect(result.data).toMatchObject({
        updateAttempt: { parkMatchesInstall: false },
      });
      expect(result.human).toContain("installed host no longer matches");
      expect(result.human).toContain("'traycer host ensure' to start the host");
    });
  });
});

describe("serving state", () => {
  it("reports an owner-confirmation hold from the running host", async () => {
    const metadata = {
      ...runningPidMetadata,
      processStartIdentity: "linux:test 123",
      processStartIdentityRead: "present" as const,
    };
    mocks.readHostPidMetadataMock.mockResolvedValue(metadata);
    mocks.isProcessAliveMock.mockReturnValue(true);
    mkdirSync(mocks.hostHome, { recursive: true });
    writeFileSync(
      join(
        mocks.hostHome,
        `serving-state.${metadata.pid}.${createHash("sha256")
          .update(metadata.processStartIdentity ?? "")
          .digest("hex")}.json`,
      ),
      JSON.stringify({
        version: 1,
        pid: metadata.pid,
        processStartIdentity: metadata.processStartIdentity,
        state: "not_serving",
        reason: "owner_unconfirmed",
        since: "2026-08-01T00:00:00.000Z",
      }),
    );
    const result = await hostStatusCommand(makeCtx(makeRuntime({})));
    expect(result.human).toContain("Traycer host is running but not serving");
    expect(result.human).toContain("because its owner could not be confirmed.");
  });
});

describe("host serving record states", () => {
  it("reports the running host when an older process writes last", async () => {
    mkdirSync(mocks.hostHome, { recursive: true });
    const script = `const {writeFileSync}=require('node:fs'); const {join}=require('node:path'); const [dir, reason]=process.argv.slice(1); process.on('message', () => { writeFileSync(join(dir, 'serving-state.' + process.pid + '.' + require('node:crypto').createHash('sha256').update('linux:test 123').digest('hex') + '.json'), JSON.stringify({version:1,pid:process.pid,processStartIdentity:'linux:test 123',state:'not_serving',reason,since:'2026-08-01T00:00:00.000Z'})); process.send('written'); }); process.send('ready');`;
    const old = spawn(
      process.execPath,
      ["-e", script, mocks.hostHome, "owner_change"],
      { stdio: ["ignore", "ignore", "ignore", "ipc"] },
    );
    const current = spawn(
      process.execPath,
      ["-e", script, mocks.hostHome, "owner_unconfirmed"],
      { stdio: ["ignore", "ignore", "ignore", "ipc"] },
    );
    try {
      await Promise.all([once(old, "message"), once(current, "message")]);
      const currentWritten = once(current, "message");
      current.send("write");
      await currentWritten;
      const oldWritten = once(old, "message");
      old.send("write");
      await oldWritten;
      if (current.pid === undefined) throw new Error("fake host did not start");
      mocks.readHostPidMetadataMock.mockResolvedValue({
        ...runningPidMetadata,
        pid: current.pid,
        processStartIdentity: "linux:test 123",
        processStartIdentityRead: "present",
      });
      mocks.isProcessAliveMock.mockReturnValue(true);
      const result = await hostStatusCommand(makeCtx(makeRuntime({})));
      expect(result.human).toContain(
        "because its owner could not be confirmed",
      );
      expect(result.human).not.toContain("while it changes owners");
    } finally {
      old.kill();
      current.kill();
    }
  });
  it.each([
    ["owner_change", "while it changes owners. Check again shortly."],
    ["owner_unconfirmed", "because its owner could not be confirmed."],
    ["restarting", "because it is restarting. Check again shortly."],
    [
      "previous_account_settings",
      "because the previous account's settings are still here. Remove them in the app, or run `traycer host remove-previous`.",
    ],
  ])("shows %s", async (reason, message) => {
    const metadata = {
      ...runningPidMetadata,
      processStartIdentity: "linux:test 123",
      processStartIdentityRead: "present" as const,
    };
    mocks.readHostPidMetadataMock.mockResolvedValue(metadata);
    mocks.isProcessAliveMock.mockReturnValue(true);
    mkdirSync(mocks.hostHome, { recursive: true });
    writeFileSync(
      join(
        mocks.hostHome,
        `serving-state.${metadata.pid}.${createHash("sha256")
          .update(metadata.processStartIdentity ?? "")
          .digest("hex")}.json`,
      ),
      JSON.stringify({
        version: 1,
        pid: metadata.pid,
        processStartIdentity: metadata.processStartIdentity,
        state: "not_serving",
        reason,
        since: "2026-08-01T00:00:00.000Z",
      }),
    );
    const result = await hostStatusCommand(makeCtx(makeRuntime({})));
    expect(result.human).toContain("Traycer host is running but not serving");
    expect(result.human).toContain(message);
  });
  it("reports unknown when the record belongs to a different process", async () => {
    const metadata = {
      ...runningPidMetadata,
      processStartIdentity: "linux:test 123",
      processStartIdentityRead: "present" as const,
    };
    mocks.readHostPidMetadataMock.mockResolvedValue(metadata);
    mocks.isProcessAliveMock.mockReturnValue(true);
    mkdirSync(mocks.hostHome, { recursive: true });
    writeFileSync(
      join(
        mocks.hostHome,
        `serving-state.${metadata.pid}.${createHash("sha256")
          .update(metadata.processStartIdentity ?? "")
          .digest("hex")}.json`,
      ),
      JSON.stringify({
        version: 1,
        pid: metadata.pid,
        processStartIdentity: "linux:other 999",
        state: "not_serving",
        reason: "owner_change",
        since: "2026-08-01T00:00:00.000Z",
      }),
    );
    const result = await hostStatusCommand(makeCtx(makeRuntime({})));
    expect(result.human).toContain("whether it is serving is unknown");
  });
});

function servingRecordPath(metadata: HostPidMetadata): string {
  return join(
    mocks.hostHome,
    `serving-state.${metadata.pid}.${createHash("sha256")
      .update(metadata.processStartIdentity ?? "")
      .digest("hex")}.json`,
  );
}

const UNKNOWN_SERVING_SENTENCE =
  "This computer is running, but whether it is serving is unknown. Run `traycer host doctor`.";

describe("a record the running host published that cannot be trusted", () => {
  it.each([
    "malformed",
    "version",
    "shape",
    "other-pid",
    "unreadable",
    "identity-unavailable",
    "unknown-reason",
  ])("says serving is unknown for %s", async (variant) => {
    const metadata = {
      ...runningPidMetadata,
      processStartIdentity: "linux:test 123",
      processStartIdentityRead: "present" as const,
    };
    mocks.readHostPidMetadataMock.mockResolvedValue(metadata);
    mocks.isProcessAliveMock.mockReturnValue(true);
    mocks.matchLiveIdentityMock.mockReturnValue(
      variant === "identity-unavailable" ? "unknown" : "same",
    );
    mkdirSync(mocks.hostHome, { recursive: true });
    if (variant === "unreadable")
      // A directory at the record's path: a real errno (EISDIR) that is not
      // absence, with no permission bits a root CI run would ignore.
      mkdirSync(servingRecordPath(metadata));
    else
      writeFileSync(
        servingRecordPath(metadata),
        variant === "malformed"
          ? "{"
          : JSON.stringify({
              version: variant === "version" ? 2 : 1,
              pid: variant === "other-pid" ? metadata.pid + 1 : metadata.pid,
              processStartIdentity: metadata.processStartIdentity,
              state: variant === "shape" ? "paused" : "not_serving",
              // A word from a later host is one this reader cannot trust.
              reason:
                variant === "unknown-reason"
                  ? "a_later_reason"
                  : "owner_change",
              since: "2026-08-01T00:00:00.000Z",
            }),
      );
    try {
      const result = await hostStatusCommand(makeCtx(makeRuntime({})));
      expect(result.human?.split("\n").slice(0, 3)).toEqual([
        "● Traycer host is running",
        UNKNOWN_SERVING_SENTENCE,
        "",
      ]);
      expect(result.data).toMatchObject({
        running: true,
        servingState: { state: "unknown" },
      });
    } finally {
      mocks.matchLiveIdentityMock.mockReturnValue("same");
    }
  });
});

// Every host older than the serving record publishes none. Beside such a
// host `host status` must read exactly as it did before the record existed.
describe("a running host that published no serving record", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // The text `host status` printed for this fixture before the serving record
  // existed, captured from that code with the clock held at the same instant.
  const STATUS_BEFORE_THE_RECORD = [
    "● Traycer host is running",
    "",
    "  PID        4242",
    "  Version    1.7.2",
    "  WebSocket  ws://127.0.0.1:9876",
    "  Started    2026-08-01 00:00:00Z (5 min ago)",
    "  Host ID    host-1",
    "  Log        /tmp/test-bootstrap.log",
    "",
    "Lifecycle",
    "  Lifecycle mode    background (default; no policy file)",
    "  Desktop presence  none",
    "  Supervisor        no lifecycle record (not running, or predates the lifecycle policy)",
    "  Run origin        unknown",
    "  Owner             unknown",
    "",
    "Run with --json for the full structured payload.",
  ].join("\n");

  it.each(["identity-published", "identity-unavailable", "no-identity"])(
    "prints what it printed before the record existed (%s)",
    async (variant) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-08-01T00:05:00.000Z"));
      mocks.readHostPidMetadataMock.mockResolvedValue(
        variant === "no-identity"
          ? runningPidMetadata
          : {
              ...runningPidMetadata,
              processStartIdentity: "linux:test 123",
              processStartIdentityRead: "present" as const,
            },
      );
      mocks.isProcessAliveMock.mockReturnValue(true);
      mocks.matchLiveIdentityMock.mockReturnValue(
        variant === "identity-unavailable" ? "unknown" : "same",
      );
      // The host home exists and holds no record for this process; another
      // process's record beside it is not this host's.
      mkdirSync(mocks.hostHome, { recursive: true });
      writeFileSync(
        join(mocks.hostHome, `serving-state.1.${"0".repeat(64)}.json`),
        JSON.stringify({
          version: 1,
          pid: 1,
          processStartIdentity: "linux:other 999",
          state: "not_serving",
          reason: "owner_change",
          since: "2026-08-01T00:00:00.000Z",
        }),
      );
      try {
        const result = await hostStatusCommand(makeCtx(makeRuntime({})));
        expect(result.human).toBe(STATUS_BEFORE_THE_RECORD);
        expect(result.data).toMatchObject({
          running: true,
          servingState: null,
        });
      } finally {
        mocks.matchLiveIdentityMock.mockReturnValue("same");
      }
    },
  );
});

it("keeps the status headline when team authorization is refused", async () => {
  const metadata = {
    ...runningPidMetadata,
    processStartIdentity: "linux:test 123",
    processStartIdentityRead: "present" as const,
  };
  mocks.readHostPidMetadataMock.mockResolvedValue(metadata);
  mocks.isProcessAliveMock.mockReturnValue(true);
  mkdirSync(mocks.hostHome, { recursive: true });
  writeFileSync(
    join(
      mocks.hostHome,
      `serving-state.${metadata.pid}.${createHash("sha256")
        .update(metadata.processStartIdentity ?? "")
        .digest("hex")}.json`,
    ),
    JSON.stringify({
      version: 1,
      pid: metadata.pid,
      processStartIdentity: metadata.processStartIdentity,
      state: "serving",
      reason: "team_authorization_refused",
      validUntil: "2100-01-01T00:00:00.000Z",
      since: "2026-08-01T00:00:00.000Z",
    }),
  );
  const result = await hostStatusCommand(makeCtx(makeRuntime({})));
  expect(result.human).toContain("Traycer host is running");
  expect(result.human).not.toContain("not serving");
});

it("treats an expired refusal record as unknown", async () => {
  const metadata = {
    ...runningPidMetadata,
    processStartIdentity: "linux:test 123",
    processStartIdentityRead: "present" as const,
  };
  mocks.readHostPidMetadataMock.mockResolvedValue(metadata);
  mocks.isProcessAliveMock.mockReturnValue(true);
  mkdirSync(mocks.hostHome, { recursive: true });
  writeFileSync(
    join(
      mocks.hostHome,
      `serving-state.${metadata.pid}.${createHash("sha256")
        .update(metadata.processStartIdentity ?? "")
        .digest("hex")}.json`,
    ),
    JSON.stringify({
      version: 1,
      pid: metadata.pid,
      processStartIdentity: metadata.processStartIdentity,
      state: "serving",
      reason: "team_authorization_refused",
      since: "2026-08-01T00:00:00.000Z",
      validUntil: "2001-01-01T00:00:00.000Z",
    }),
  );
  const result = await hostStatusCommand(makeCtx(makeRuntime({})));
  expect(result.human).toContain("whether it is serving is unknown");
});

it("keeps an enrolled personal bearer current until its expiry", async () => {
  const metadata = {
    ...runningPidMetadata,
    processStartIdentity: "linux:test 123",
    processStartIdentityRead: "present" as const,
  };
  mocks.readHostPidMetadataMock.mockResolvedValue(metadata);
  mocks.isProcessAliveMock.mockReturnValue(true);
  mkdirSync(mocks.hostHome, { recursive: true });
  writeFileSync(
    join(
      mocks.hostHome,
      `serving-state.${metadata.pid}.${createHash("sha256")
        .update(metadata.processStartIdentity ?? "")
        .digest("hex")}.json`,
    ),
    JSON.stringify({
      version: 1,
      pid: metadata.pid,
      processStartIdentity: metadata.processStartIdentity,
      state: "serving",
      reason: "personal_authorization_refused",
      since: "2026-08-01T00:00:00.000Z",
      validUntil: new Date(Date.now() + 5_000).toISOString(),
    }),
  );
  const result = await hostStatusCommand(makeCtx(makeRuntime({})));
  expect(result.human).toContain("Traycer host is running");
  expect(result.human).not.toContain("whether it is serving is unknown");
});
