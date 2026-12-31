import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type { ResponseOfMethod } from "../../../../shared/host-transport/host-messenger";

// Sandbox the paths and homedir itself. `store/paths` binds its root at
// module load, so mocking its exports alone could leave the real home in use.
let sandboxRoot = "";

const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

vi.mock("../../store/paths", async () => {
  const actual =
    await vi.importActual<typeof import("../../store/paths")>(
      "../../store/paths",
    );
  type Environment = "dev" | "production";
  const hostHomeFor = (environment: Environment | undefined): string => {
    const base = join(sandboxRoot, "host");
    return environment === "dev" ? join(base, "dev") : base;
  };
  const installDirFor = (environment: Environment): string =>
    join(hostHomeFor(environment), "install");
  const stagedDirFor = (environment: Environment): string =>
    join(hostHomeFor(environment), "staged");
  return {
    ...actual,
    hostHomeDir: (environment: Environment | undefined) =>
      hostHomeFor(environment),
    hostInstallDir: (environment: Environment) => installDirFor(environment),
    hostInstallRecordPath: (environment: Environment) =>
      join(installDirFor(environment), "install.json"),
    hostStagedDir: (environment: Environment) => stagedDirFor(environment),
    hostStagedRecordPath: (environment: Environment) =>
      join(stagedDirFor(environment), "staged.json"),
    hostPidMetadataPath: (environment: Environment | undefined) =>
      join(hostHomeFor(environment), "pid.json"),
  };
});

// Real pids cannot reliably produce every liveness verdict in CI. Hoist
// the mocks so vi.mock factories can use them before top-level bindings.
const mocks = vi.hoisted(() => ({
  identityVerdictMock: vi.fn(),
  readHostPidMetadataMock: vi.fn(),
  callHostRpcMock: vi.fn(),
}));
const identityVerdictMock = mocks.identityVerdictMock;
const callHostRpcMock = mocks.callHostRpcMock;

vi.mock("../../store/process-identity", () => ({
  getPublishedProcessIdentityVerdict: mocks.identityVerdictMock,
}));

// Use the real sandboxed pid.json unless a test queues snapshots to
// simulate changes between reads within one observation.
vi.mock("../pid-metadata", async () => {
  const actual =
    await vi.importActual<typeof import("../pid-metadata")>("../pid-metadata");
  mocks.readHostPidMetadataMock.mockImplementation(actual.readHostPidMetadata);
  return { ...actual, readHostPidMetadata: mocks.readHostPidMetadataMock };
});

// Mock host.status at the RPC boundary to exclude transport and auth.
vi.mock("../../internal/host-rpc", () => ({
  callHostUpdateRpcAtEndpoint: mocks.callHostRpcMock,
  // No call here is ended by the gate: the mocked call throws the host's own.
  hostRpcGateEndingOf: () => null,
}));

import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { RetryEpisodeOutcomeUnknownError } from "@traycer-clients/shared/host-transport/retrying-messenger";
import { markRefusalAfterRejectedSignIn } from "../../internal/sign-in-rejection";
import * as paths from "../../store/paths";
import { writeHostInstallRecord } from "../../manifest/host-install";
import { writeHostStagedRecordAt } from "../../manifest/host-staged";
import {
  observeAttemptRecoveryEvidence,
  readAttemptRecoveryEvidence,
  sameAttemptRecoveryEvidenceObservation,
} from "../update-recovery-evidence";

function sha256Of(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

// The digest that a genuine materialization would have recorded for the
// bytes this file actually places on disk - "binary-bytes" everywhere below
// unless a test deliberately wants a stable-but-WRONG digest.
const GENUINE_EXECUTABLE_SHA256 = sha256Of("binary-bytes");

function installRecord(
  version: string,
  executablePath: string,
  installId: string | null,
  executableSha256: string | null,
) {
  return {
    installId,
    version,
    runtimeVersion: null,
    platform: "linux" as const,
    arch: "x64" as const,
    installedAt: "2026-01-01T00:00:00.000Z",
    source: { kind: "registry" as const, value: version },
    archiveSha256: "a".repeat(64),
    executableSha256,
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    signatureKeyId: "test-key",
    sizeBytes: 1234,
    executablePath,
  };
}

function stagedRecord(
  version: string,
  executablePath: string,
  stageId: string,
  executableSha256: string | null,
) {
  return {
    schemaVersion: 1 as const,
    stageId,
    version,
    runtimeVersion: "runtime-" + version,
    archiveSha256: "b".repeat(64),
    executableSha256,
    sizeBytes: 5678,
    source: { kind: "registry" as const, value: version },
    signatureKeyId: "test-key",
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    executablePath,
    platform: "linux" as const,
    arch: "x64" as const,
  };
}

function writePidMetadata(overrides: {
  readonly version: string;
  readonly processStartIdentity: string | null;
  readonly pid?: number;
}): void {
  mkdirSync(paths.hostHomeDir("production"), { recursive: true });
  writeFileSync(
    paths.hostPidMetadataPath("production"),
    JSON.stringify({
      pid: overrides.pid ?? 4242,
      hostId: "host-1",
      version: overrides.version,
      websocketUrl: "ws://127.0.0.1:58036/rpc",
      startedAt: "2026-01-01T00:00:00.000Z",
      processStartIdentity: overrides.processStartIdentity,
    }),
    "utf8",
  );
}

type HostStatusResponse = ResponseOfMethod<HostRpcRegistry, "host.status">;

function hostStatusResponse(
  overrides: Partial<HostStatusResponse>,
): HostStatusResponse {
  return {
    ready: true,
    hostVersion: "1.2.3",
    protocolVersion: { major: 1, minor: 2 },
    busy: false,
    busySessionCount: null,
    updateProgress: null,
    busyBreakdown: null,
    // `null` = this fixture's host did not report the durable attempt,
    // which is exactly what host.status@1.2-and-older peers send.
    updateOperation: null,
    updateTransaction: null,
    // `null` = this fixture's host did not report on-disk store formats,
    // which is what a host predating the field sends.
    storeFormats: null,
    install: null,
    processMemory: null,
    crossHostMessaging: null,
    sessions: null,
    updatesExternallyManaged: null,
    previousExit: null,
    recordsHub: false,
    ...overrides,
  };
}

async function writeInstalledExecutable(
  version: string,
  present: boolean,
  installId: string | null,
  executableSha256: string | null,
): Promise<string> {
  const installDir = paths.hostInstallDir("production");
  mkdirSync(installDir, { recursive: true });
  const executablePath = join(installDir, "traycer-host");
  if (present) writeFileSync(executablePath, "binary-bytes");
  await writeHostInstallRecord(
    "production",
    installRecord(version, executablePath, installId, executableSha256),
  );
  return executablePath;
}

async function writeStagedExecutable(
  version: string,
  present: boolean,
  stageId: string,
  executableSha256: string | null,
): Promise<string> {
  const stagedDir = paths.hostStagedDir("production");
  mkdirSync(stagedDir, { recursive: true });
  const relativeExecutablePath = "traycer-host";
  if (present) {
    writeFileSync(join(stagedDir, relativeExecutablePath), "binary-bytes");
  }
  await writeHostStagedRecordAt(
    stagedDir,
    stagedRecord(version, relativeExecutablePath, stageId, executableSha256),
  );
  return join(stagedDir, relativeExecutablePath);
}

beforeEach(() => {
  sandboxRoot = mkdtempSync(join(tmpdir(), "update-recovery-evidence-test-"));
  osHome.current = sandboxRoot;
  identityVerdictMock.mockReset();
  callHostRpcMock.mockReset();
  // Clear call history without resetting the real-reader default.
  mocks.readHostPidMetadataMock.mockClear();
});

afterEach(() => {
  rmSync(sandboxRoot, { recursive: true, force: true });
});

describe("observeAttemptRecoveryEvidence - foreign-home guard", () => {
  it("returns fully unreadable evidence when the passed hostHomeDir does not match the environment's canonical home", async () => {
    const evidence = await readAttemptRecoveryEvidence(
      "production",
      join(sandboxRoot, "not-the-real-host-home"),
    );
    expect(evidence).toEqual({
      installed: { kind: "unreadable" },
      staged: { kind: "unreadable" },
      running: { kind: "unreadable" },
    });
  });
});

describe("observeAttemptRecoveryEvidence - installed/staged artifacts: absent, verified, missing, corrupt-present", () => {
  it("reports absent for every leg when nothing has ever been written", async () => {
    identityVerdictMock.mockResolvedValue("dead");
    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.installed).toEqual({ kind: "absent" });
    expect(evidence.staged).toEqual({ kind: "absent" });
    expect(evidence.running).toEqual({ kind: "absent" });
  });

  it("verifies an installed executable that exists on disk at the recorded path", async () => {
    await writeInstalledExecutable(
      "1.2.3",
      true,
      "install-1",
      GENUINE_EXECUTABLE_SHA256,
    );
    identityVerdictMock.mockResolvedValue("dead");
    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.installed).toEqual({ kind: "verified", version: "1.2.3" });
  });

  it("never verifies an installed executable whose placed bytes are STABLE but do not match the recorded digest - proves double observation cannot upgrade untrusted bytes into attested bytes", async () => {
    // Seeing the same bytes twice cannot establish that the digest matches.
    await writeInstalledExecutable(
      "1.2.3",
      true,
      "install-1",
      "f".repeat(64), // does not match sha256("binary-bytes")
    );
    identityVerdictMock.mockResolvedValue("dead");
    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.installed).toEqual({ kind: "unreadable" });
  });

  it("never verifies a staged executable whose placed bytes are STABLE but do not match the recorded digest", async () => {
    await writeStagedExecutable(
      "2.0.0",
      true,
      "test-stage-id",
      "f".repeat(64), // does not match sha256("binary-bytes")
    );
    identityVerdictMock.mockResolvedValue("dead");
    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.staged).toEqual({ kind: "unreadable" });
  });

  it("never verifies an installed executable when the record carries no executableSha256 at all (legacy/absent attestation is not a weaker verified)", async () => {
    await writeInstalledExecutable("1.2.3", true, "install-1", null);
    identityVerdictMock.mockResolvedValue("dead");
    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.installed).toEqual({ kind: "unreadable" });
  });

  it("reports missing when the install record exists but its executable does not", async () => {
    await writeInstalledExecutable(
      "1.2.3",
      false,
      "install-1",
      GENUINE_EXECUTABLE_SHA256,
    );
    identityVerdictMock.mockResolvedValue("dead");
    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.installed).toEqual({ kind: "missing", version: "1.2.3" });
  });

  it("verifies a staged executable that exists on disk at the recorded path", async () => {
    await writeStagedExecutable(
      "2.0.0",
      true,
      "test-stage-id",
      GENUINE_EXECUTABLE_SHA256,
    );
    identityVerdictMock.mockResolvedValue("dead");
    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.staged).toEqual({ kind: "verified", version: "2.0.0" });
  });

  it("reports missing when the staged record exists but its executable does not", async () => {
    await writeStagedExecutable(
      "2.0.0",
      false,
      "test-stage-id",
      GENUINE_EXECUTABLE_SHA256,
    );
    identityVerdictMock.mockResolvedValue("dead");
    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.staged).toEqual({ kind: "missing", version: "2.0.0" });
  });

  it("fails closed as unreadable (not absent) for a corrupt-but-present install.json", async () => {
    const installDir = paths.hostInstallDir("production");
    mkdirSync(installDir, { recursive: true });
    writeFileSync(paths.hostInstallRecordPath("production"), "not-json-{");
    identityVerdictMock.mockResolvedValue("dead");

    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    // `readHostInstallRecord` throws on invalid JSON; recovery must not
    // interpret that as "no install ever happened".
    expect(evidence.installed).toEqual({ kind: "unreadable" });
  });

  it("fails closed as unreadable (not absent) for a corrupt-but-present staged.json", async () => {
    const stagedDir = paths.hostStagedDir("production");
    mkdirSync(stagedDir, { recursive: true });
    writeFileSync(paths.hostStagedRecordPath("production"), "not-json-{");
    identityVerdictMock.mockResolvedValue("dead");

    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    // `readHostStagedRecordAt` is deliberately tolerant and returns `null`
    // for malformed JSON (legacy reconciliation) - recovery must still
    // distinguish "present but unusable" from "genuinely absent" by
    // re-probing the path directly.
    expect(evidence.staged).toEqual({ kind: "unreadable" });
  });

  it("fails closed as unreadable when the install record's executablePath escapes the install dir", async () => {
    const installDir = paths.hostInstallDir("production");
    mkdirSync(installDir, { recursive: true });
    const outsidePath = join(sandboxRoot, "outside-install-dir", "host-bin");
    mkdirSync(join(sandboxRoot, "outside-install-dir"), { recursive: true });
    writeFileSync(outsidePath, "binary-bytes");
    await writeHostInstallRecord(
      "production",
      installRecord(
        "1.2.3",
        outsidePath,
        "install-1",
        GENUINE_EXECUTABLE_SHA256,
      ),
    );
    identityVerdictMock.mockResolvedValue("dead");

    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.installed).toEqual({ kind: "unreadable" });
  });

  it("fails closed as unreadable when the installed executable is a FIFO (or any non-regular file): opened non-blocking and never read, bounded", async () => {
    if (process.platform === "win32") return;
    const installDir = paths.hostInstallDir("production");
    mkdirSync(installDir, { recursive: true });
    const fifoPath = join(installDir, "traycer-host");
    execFileSync("mkfifo", [fifoPath]);
    await writeHostInstallRecord(
      "production",
      installRecord("1.2.3", fifoPath, "install-1", GENUINE_EXECUTABLE_SHA256),
    );
    identityVerdictMock.mockResolvedValue("dead");

    // O_NONBLOCK avoids waiting for a FIFO writer. Reject the non-file
    // before reading or a read could still hang.
    const evidence = await Promise.race([
      readAttemptRecoveryEvidence(
        "production",
        paths.hostHomeDir("production"),
      ),
      new Promise<never>((_resolve, reject) =>
        setTimeout(
          () => reject(new Error("readAttemptRecoveryEvidence hung on a FIFO")),
          2_000,
        ),
      ),
    ]);
    expect(evidence.installed).toEqual({ kind: "unreadable" });
  });

  it("fails closed as unreadable when the installed executable is a symlink to a regular file", async () => {
    if (process.platform === "win32") return;
    const installDir = paths.hostInstallDir("production");
    mkdirSync(installDir, { recursive: true });
    const targetPath = join(installDir, "traycer-host-real");
    writeFileSync(targetPath, "binary-bytes");
    const executablePath = join(installDir, "traycer-host");
    symlinkSync(targetPath, executablePath);
    await writeHostInstallRecord(
      "production",
      installRecord(
        "1.2.3",
        executablePath,
        "install-1",
        GENUINE_EXECUTABLE_SHA256,
      ),
    );
    identityVerdictMock.mockResolvedValue("dead");

    // O_NOFOLLOW makes `open()` reject any trailing symlink outright (ELOOP),
    // whether or not its target exists - so a live target is still refused.
    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.installed).toEqual({ kind: "unreadable" });
  });

  it("fails closed as unreadable when the installed executable is a dangling symlink", async () => {
    if (process.platform === "win32") return;
    const installDir = paths.hostInstallDir("production");
    mkdirSync(installDir, { recursive: true });
    const executablePath = join(installDir, "traycer-host");
    symlinkSync(join(installDir, "does-not-exist"), executablePath);
    await writeHostInstallRecord(
      "production",
      installRecord(
        "1.2.3",
        executablePath,
        "install-1",
        GENUINE_EXECUTABLE_SHA256,
      ),
    );
    identityVerdictMock.mockResolvedValue("dead");

    // O_NOFOLLOW rejects the trailing symlink with ELOOP before the missing
    // target is ever consulted, so this is refused rather than reported
    // absent - unlike the no-entry-at-all case below.
    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.installed).toEqual({ kind: "unreadable" });
  });

  it("fails closed as unreadable when a directory sits at the installed executable's path", async () => {
    if (process.platform === "win32") return;
    const installDir = paths.hostInstallDir("production");
    mkdirSync(installDir, { recursive: true });
    const executablePath = join(installDir, "traycer-host");
    mkdirSync(executablePath);
    await writeHostInstallRecord(
      "production",
      installRecord(
        "1.2.3",
        executablePath,
        "install-1",
        GENUINE_EXECUTABLE_SHA256,
      ),
    );
    identityVerdictMock.mockResolvedValue("dead");

    // A directory opens without error, so this is rejected by the fstat'd
    // `.isFile()` check rather than by the open call itself.
    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.installed).toEqual({ kind: "unreadable" });
  });

  it("fails closed as unreadable when the install record's installId is null - an incomplete/legacy attestation is not a weaker verified", async () => {
    await writeInstalledExecutable(
      "1.2.3",
      true,
      null,
      GENUINE_EXECUTABLE_SHA256,
    );
    identityVerdictMock.mockResolvedValue("dead");

    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.installed).toEqual({ kind: "unreadable" });
  });

  it("fails closed as unreadable when the staged record's stageId is empty - an incomplete/legacy attestation is not a weaker verified", async () => {
    // `stageId` on the wire schema defaults to non-empty via `z.string().min(1)`;
    // the reader itself additionally requires it non-null before trusting the
    // placed bytes as a verified stage.
    const stagedDir = paths.hostStagedDir("production");
    mkdirSync(stagedDir, { recursive: true });
    const relativeExecutablePath = "traycer-host";
    writeFileSync(join(stagedDir, relativeExecutablePath), "binary-bytes");
    writeFileSync(
      paths.hostStagedRecordPath("production"),
      JSON.stringify({
        ...stagedRecord(
          "2.0.0",
          relativeExecutablePath,
          "test-stage-id",
          GENUINE_EXECUTABLE_SHA256,
        ),
        stageId: null,
      }),
    );
    identityVerdictMock.mockResolvedValue("dead");

    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.staged).toEqual({ kind: "unreadable" });
  });
});

describe("observeAttemptRecoveryEvidence - running evidence: owner-bound vs dead vs indeterminate vs unhealthy RPC", () => {
  it("reports absent when no pid.json exists", async () => {
    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.running).toEqual({ kind: "absent" });
    expect(identityVerdictMock).not.toHaveBeenCalled();
    expect(callHostRpcMock).not.toHaveBeenCalled();
  });

  it("verifies a host-home-bound owner when process identity is current AND host.status reports ready at the exact recorded version", async () => {
    writePidMetadata({
      version: "1.2.3",
      processStartIdentity: "linux:boot-a 4242",
    });
    identityVerdictMock.mockResolvedValue("current");
    callHostRpcMock.mockResolvedValue(
      hostStatusResponse({ ready: true, hostVersion: "1.2.3" }),
    );

    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.running).toEqual({
      kind: "verified",
      version: "1.2.3",
      owner: "host-home-bound",
    });
    expect(identityVerdictMock).toHaveBeenCalledWith(4242, "linux:boot-a 4242");
    expect(callHostRpcMock).toHaveBeenCalledWith(
      "host.status",
      {},
      {
        hostId: "host-1",
        websocketUrl: "ws://127.0.0.1:58036/rpc",
        hostVersion: "1.2.3",
      },
      null,
    );
  });

  it.each(["dead", "mismatch"] as const)(
    "reports absent (never verified) when the published process is %s - positive proof no live host owns this pid.json",
    async (verdict) => {
      writePidMetadata({
        version: "1.2.3",
        processStartIdentity: "linux:boot-a 4242",
      });
      identityVerdictMock.mockResolvedValue(verdict);

      const evidence = await readAttemptRecoveryEvidence(
        "production",
        paths.hostHomeDir("production"),
      );
      expect(evidence.running).toEqual({ kind: "absent" });
      expect(callHostRpcMock).not.toHaveBeenCalled();
    },
  );

  it("fails closed as unreadable when the process-liveness probe is indeterminate", async () => {
    writePidMetadata({
      version: "1.2.3",
      processStartIdentity: "linux:boot-a 4242",
    });
    identityVerdictMock.mockResolvedValue("indeterminate");

    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    // Indeterminate must never be read as "verified enough to terminalize
    // complete" - it is an explicit refusal, not a positive proof either way.
    expect(evidence.running).toEqual({ kind: "unreadable" });
    expect(callHostRpcMock).not.toHaveBeenCalled();
  });

  it("fails closed as unreadable for a corrupt-but-present pid.json", async () => {
    mkdirSync(paths.hostHomeDir("production"), { recursive: true });
    writeFileSync(paths.hostPidMetadataPath("production"), "not-json-{");

    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.running).toEqual({ kind: "unreadable" });
    expect(identityVerdictMock).not.toHaveBeenCalled();
  });

  it("fails closed as unreadable when host.status reports not ready, even at the exact recorded version", async () => {
    writePidMetadata({
      version: "1.2.3",
      processStartIdentity: "linux:boot-a 4242",
    });
    identityVerdictMock.mockResolvedValue("current");
    callHostRpcMock.mockResolvedValue(
      hostStatusResponse({ ready: false, hostVersion: "1.2.3" }),
    );

    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.running).toEqual({ kind: "unreadable" });
  });

  it("fails closed as unreadable when host.status's hostVersion disagrees with the recorded pid.json version", async () => {
    writePidMetadata({
      version: "1.2.3",
      processStartIdentity: "linux:boot-a 4242",
    });
    identityVerdictMock.mockResolvedValue("current");
    callHostRpcMock.mockResolvedValue(
      hostStatusResponse({ ready: true, hostVersion: "9.9.9" }),
    );

    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.running).toEqual({ kind: "unreadable" });
  });

  it("fails closed as unreadable when the RPC call itself throws (host unreachable/refused)", async () => {
    writePidMetadata({
      version: "1.2.3",
      processStartIdentity: "linux:boot-a 4242",
    });
    identityVerdictMock.mockResolvedValue("current");
    callHostRpcMock.mockRejectedValue(new Error("connection refused"));

    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.running).toEqual({ kind: "unreadable" });
  });

  it("fails closed as unreadable when pid.json changes between the pre- and post-RPC re-reads (a restart during the health check)", async () => {
    identityVerdictMock.mockResolvedValue("current");
    callHostRpcMock.mockResolvedValue(
      hostStatusResponse({ ready: true, hostVersion: "1.2.3" }),
    );
    const baseMetadata = {
      pid: 4242,
      hostId: "host-1",
      version: "1.2.3",
      websocketUrl: "ws://127.0.0.1:58036/rpc",
      startedAt: "2026-01-01T00:00:00.000Z",
      layer0: null,
      layer0Slot: null,
    };
    mocks.readHostPidMetadataMock
      .mockResolvedValueOnce({
        ...baseMetadata,
        processStartIdentity: "linux:boot-a 4242",
      })
      .mockResolvedValueOnce({
        // Recycled onto a different pid after the RPC returned - the
        // post-RPC re-bind check must catch this even though the RPC itself
        // reported healthy.
        ...baseMetadata,
        pid: 5252,
        processStartIdentity: "linux:boot-c 5252",
      });

    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.running).toEqual({ kind: "unreadable" });
  });
});

describe("observeAttemptRecoveryEvidence - running snapshot flap fails closed (fingerprint-level, across the two full observations)", () => {
  it("does not flap when the two internal running observations agree", async () => {
    writePidMetadata({
      version: "1.2.3",
      processStartIdentity: "linux:boot-a 4242",
    });
    identityVerdictMock.mockResolvedValue("current");
    callHostRpcMock.mockResolvedValue(
      hostStatusResponse({ ready: true, hostVersion: "1.2.3" }),
    );

    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.running).toEqual({
      kind: "verified",
      version: "1.2.3",
      owner: "host-home-bound",
    });
  });

  it("sameAttemptRecoveryEvidenceObservation detects an installed-digest change between two observations", async () => {
    await writeInstalledExecutable(
      "1.2.3",
      true,
      "install-1",
      GENUINE_EXECUTABLE_SHA256,
    );
    identityVerdictMock.mockResolvedValue("dead");
    const first = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "identity-required",
    );

    // Same recorded version, but the placed bytes changed underneath it -
    // a different sha256 for the "same" install.json.
    writeFileSync(
      join(paths.hostInstallDir("production"), "traycer-host"),
      "different-binary-bytes",
    );
    const second = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "identity-required",
    );

    expect(sameAttemptRecoveryEvidenceObservation(first, second)).toBe(false);
  });

  it("sameAttemptRecoveryEvidenceObservation detects a process-identity change between two observations", async () => {
    writePidMetadata({
      version: "1.2.3",
      processStartIdentity: "linux:boot-a 4242",
    });
    identityVerdictMock.mockResolvedValue("current");
    callHostRpcMock.mockResolvedValue(
      hostStatusResponse({ ready: true, hostVersion: "1.2.3" }),
    );
    const first = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "identity-required",
    );

    writePidMetadata({
      version: "1.2.3",
      processStartIdentity: "linux:boot-b 4242",
    });
    const second = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "identity-required",
    );

    expect(sameAttemptRecoveryEvidenceObservation(first, second)).toBe(false);
  });

  it("sameAttemptRecoveryEvidenceObservation detects a host.status health change between two observations", async () => {
    writePidMetadata({
      version: "1.2.3",
      processStartIdentity: "linux:boot-a 4242",
    });
    identityVerdictMock.mockResolvedValue("current");
    callHostRpcMock.mockResolvedValue(
      hostStatusResponse({ ready: true, hostVersion: "1.2.3" }),
    );
    const first = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "identity-required",
    );

    callHostRpcMock.mockResolvedValue(
      hostStatusResponse({ ready: false, hostVersion: "1.2.3" }),
    );
    const second = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "identity-required",
    );

    expect(first.evidence.running.kind).toBe("verified");
    expect(second.evidence.running).toEqual({ kind: "unreadable" });
    expect(sameAttemptRecoveryEvidenceObservation(first, second)).toBe(false);
  });

  it("fails closed as unreadable when the published process identity differs between the two internal reads within ONE observation at the SAME version - a restart mid-read, not a stable process", async () => {
    // Queue both snapshots so the process changes across the RPC without
    // relying on the timing of a real pid.json rewrite.
    const baseMetadata = {
      pid: 4242,
      hostId: "host-1",
      version: "1.2.3",
      websocketUrl: "ws://127.0.0.1:58036/rpc",
      startedAt: "2026-01-01T00:00:00.000Z",
      layer0: null,
      layer0Slot: null,
    };
    mocks.readHostPidMetadataMock
      .mockResolvedValueOnce({
        ...baseMetadata,
        processStartIdentity: "linux:boot-a 4242",
      })
      .mockResolvedValueOnce({
        // Same version, but the recorded process instance changed - a
        // restart happened between the two reads.
        ...baseMetadata,
        processStartIdentity: "linux:boot-b 4242",
      });
    identityVerdictMock.mockResolvedValue("current");
    callHostRpcMock.mockResolvedValue(
      hostStatusResponse({ ready: true, hostVersion: "1.2.3" }),
    );

    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    // The pre/post-RPC mismatch makes the first reading unreadable. The next
    // uses the real reader and finds no pid.json, so the fingerprints differ.
    expect(evidence.running).toEqual({ kind: "unreadable" });
  });
});

describe("observeAttemptRecoveryEvidence - the running leg is typed AGAINST the install record (D9)", () => {
  /**
   * A genuine, attested install fixture with a caller-chosen `runtimeVersion`
   * - the field every case in this block classifies against - through the
   * same real fs read `readInstalledObservation` performs.
   */
  async function writeInstalledExecutableWithRuntime(
    version: string,
    runtimeVersion: string | null,
    installId: string,
  ): Promise<void> {
    const installDir = paths.hostInstallDir("production");
    mkdirSync(installDir, { recursive: true });
    const executablePath = join(installDir, "traycer-host");
    writeFileSync(executablePath, "binary-bytes");
    await writeHostInstallRecord("production", {
      installId,
      version,
      runtimeVersion,
      platform: "linux",
      arch: "x64",
      installedAt: "2026-01-01T00:00:00.000Z",
      source: { kind: "registry", value: version },
      archiveSha256: "a".repeat(64),
      executableSha256: GENUINE_EXECUTABLE_SHA256,
      signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
      signatureKeyId: "test-key",
      sizeBytes: 1234,
      executablePath,
    });
  }

  function healthyRunning(reportedVersion: string): void {
    writePidMetadata({
      version: reportedVersion,
      processStartIdentity: "linux:boot-a 4242",
    });
    identityVerdictMock.mockResolvedValue("current");
    callHostRpcMock.mockResolvedValue(
      hostStatusResponse({ ready: true, hostVersion: reportedVersion }),
    );
  }

  it("C1: a staging build - the process reports the record's OWN runtimeVersion stamp, and the running leg reads the CATALOG version", async () => {
    await writeInstalledExecutableWithRuntime(
      "1.2.3",
      "staging.1700000000.abc123",
      "install-1",
    );
    healthyRunning("staging.1700000000.abc123");

    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.running).toEqual({
      kind: "verified",
      version: "1.2.3",
      owner: "host-home-bound",
    });
  });

  it("C2: the C/R collision - the record's catalog version reported while the record names a DIFFERENT runtimeVersion - is `foreign`, never `verified`", async () => {
    await writeInstalledExecutableWithRuntime(
      "1.2.3",
      "staging.1700000000.abc123",
      "install-1",
    );
    healthyRunning("1.2.3");

    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.running).toEqual({
      kind: "foreign",
      runtimeIdentity: "1.2.3",
    });
    expect(evidence.running).not.toEqual({
      kind: "verified",
      version: "1.2.3",
      owner: "host-home-bound",
    });
  });

  it("C3: a different released build running - verified at THAT version, not the record's", async () => {
    await writeInstalledExecutableWithRuntime("1.2.3", null, "install-1");
    healthyRunning("2.0.0");

    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.running).toEqual({
      kind: "verified",
      version: "2.0.0",
      owner: "host-home-bound",
    });
  });

  it("C4: a non-catalog identity with no record vouching for it is `foreign`", async () => {
    await writeInstalledExecutableWithRuntime("1.2.3", null, "install-1");
    healthyRunning("staging.1700000000.abc123");

    const evidence = await readAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
    );
    expect(evidence.running).toEqual({
      kind: "foreign",
      runtimeIdentity: "staging.1700000000.abc123",
    });
  });

  it("C5: the fingerprint changes when `runtimeVersion` changes, even when the classification's OUTCOME does not", async () => {
    // The process reports a DIFFERENT released build ("2.0.0") than the
    // record's catalog version ("1.2.3") on both reads, so the classification
    // takes the "plain catalog version other than the record's" branch
    // regardless of `runtimeVersion` - the only axis this test moves.
    await writeInstalledExecutableWithRuntime("1.2.3", null, "install-1");
    healthyRunning("2.0.0");
    const first = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "identity-required",
    );

    // Same executable bytes, same installedAt, same installId, same digests -
    // ONLY `runtimeVersion` differs.
    await writeInstalledExecutableWithRuntime(
      "1.2.3",
      "runtime-1.2.3-updated",
      "install-1",
    );
    const second = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "identity-required",
    );

    expect(first.evidence.running).toEqual({
      kind: "verified",
      version: "2.0.0",
      owner: "host-home-bound",
    });
    expect(second.evidence.running).toEqual(first.evidence.running);
    expect(sameAttemptRecoveryEvidenceObservation(first, second)).toBe(false);
  });

  it("C6: the observation exposes the identity a park refreshes from - present with records, null with neither", async () => {
    await writeInstalledExecutableWithRuntime("1.2.3", null, "install-1");
    await writeStagedExecutable(
      "2.0.0",
      true,
      "test-stage-id",
      GENUINE_EXECUTABLE_SHA256,
    );
    identityVerdictMock.mockResolvedValue("dead");

    const withRecords = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "identity-required",
    );
    expect(withRecords.installIdentity).toEqual({
      installId: "install-1",
      installedAt: "2026-01-01T00:00:00.000Z",
      archiveSha256: "a".repeat(64),
      version: "1.2.3",
    });
    expect(withRecords.stageFingerprint).toBe("test-stage-id");

    rmSync(paths.hostInstallDir("production"), {
      recursive: true,
      force: true,
    });
    rmSync(paths.hostStagedDir("production"), { recursive: true, force: true });
    const withoutRecords = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "identity-required",
    );
    expect(withoutRecords.installIdentity).toBeNull();
    expect(withoutRecords.stageFingerprint).toBeNull();
  });
});

describe("observeAttemptRecoveryEvidence - the running leg's DIAGNOSIS (Linux E13)", () => {
  // Dead and recycled PIDs both mean absence. Keep their diagnoses
  // distinct so a verification timeout can explain which occurred.
  it.each([
    ["a dead pid", "dead", "absent", "host-process-dead"],
    ["a RECYCLED pid", "mismatch", "absent", "host-process-recycled"],
    [
      "an indeterminate verdict",
      "indeterminate",
      "unreadable",
      "pid-identity-indeterminate",
    ],
  ] as const)(
    "tells %s apart while the evidence kind stays the same",
    async (_label, verdict, kind, diagnosis) => {
      writePidMetadata({
        version: "1.2.3",
        processStartIdentity: "linux:boot-a 4242",
      });
      identityVerdictMock.mockResolvedValue(verdict);

      const observation = await observeAttemptRecoveryEvidence(
        "production",
        paths.hostHomeDir("production"),
        "identity-required",
      );

      expect(observation.evidence.running.kind).toBe(kind);
      expect(observation.runningDiagnosis).toBe(diagnosis);
    },
  );

  it.each([
    [
      "an UNAUTHORIZED frame is a refusal",
      "UNAUTHORIZED",
      false,
      "host-refuses-authenticated-rpc",
    ],
    [
      "a FORBIDDEN frame is a refusal",
      "FORBIDDEN",
      false,
      "host-refuses-authenticated-rpc",
    ],
    [
      "a FORBIDDEN refusal that ended a retry episode is still a refusal",
      "FORBIDDEN",
      true,
      "host-refuses-authenticated-rpc",
    ],
    [
      "any OTHER RPC error keeps the budgeted reading",
      "WORKTREE_BUSY",
      false,
      "host-rpc-unreachable",
    ],
  ] as const)("%s", async (_label, code, endedRetryEpisode, diagnosis) => {
    // The gate is the RPC error CODE, never the host's wording. `WORKTREE_BUSY`
    // is here as the negative: a host that answered with something that is not
    // about admission has not decided anything the next poll cannot change, so
    // it must NOT shorten the budget.
    // Unwrap a retry episode before checking the final refusal code.
    writePidMetadata({
      version: "1.2.3",
      processStartIdentity: "linux:boot-a 4242",
    });
    identityVerdictMock.mockResolvedValue("current");
    const refusal = new HostRpcError({
      code,
      message: "no applicable key found in the JSON Web Key Set",
      requestId: "r",
      method: "host.status",
      fatalDetails: null,
    });
    callHostRpcMock.mockRejectedValue(
      endedRetryEpisode
        ? new RetryEpisodeOutcomeUnknownError(refusal)
        : refusal,
    );

    const observation = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      // Isolate refusal classification from the version-only fallback.
      "identity-required",
    );

    expect(observation.runningDiagnosis).toBe(diagnosis);
    expect(observation.evidence.running).toEqual({ kind: "unreadable" });
  });

  it("reads a refusal that followed a rejected sign-in refresh as sign-in-rejected", async () => {
    // The host refused, and the refresh of this CLI's own sign-in was rejected
    // too: the credential is dead and the host did nothing wrong. Without the
    // mark the same frame reads as a host that will not authenticate us.
    writePidMetadata({
      version: "1.2.3",
      processStartIdentity: "linux:boot-a 4242",
    });
    identityVerdictMock.mockResolvedValue("current");
    const refusal = new HostRpcError({
      code: "UNAUTHORIZED",
      message: "Token expired",
      requestId: "r",
      method: "host.status",
      fatalDetails: null,
    });
    markRefusalAfterRejectedSignIn(refusal);
    callHostRpcMock.mockRejectedValue(refusal);

    const observation = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "identity-required",
    );

    expect(observation.runningDiagnosis).toBe("sign-in-rejected");
    expect(observation.runningRefusal?.startsWith("UNAUTHORIZED: ")).toBe(true);
    expect(observation.evidence.running).toEqual({ kind: "unreadable" });
  });

  it("Q19: the host's refusal text is CAPPED where it is minted", async () => {
    // Cap host text at the source. The verify failure reaches writer.fail and
    // host.status.operation.error without a decoder limit. Fixed GUI copy
    // cannot bound the durable record.
    writePidMetadata({
      version: "1.2.3",
      processStartIdentity: "linux:boot-a 4242",
    });
    identityVerdictMock.mockResolvedValue("current");
    callHostRpcMock.mockRejectedValue(
      new HostRpcError({
        code: "UNAUTHORIZED",
        message: "x".repeat(10_000),
        requestId: "r",
        method: "host.status",
        fatalDetails: null,
      }),
    );

    const observation = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      // Isolate refusal classification from the version-only fallback.
      "identity-required",
    );

    expect(observation.runningRefusal).not.toBeNull();
    // The code, a separator, the capped body and the truncation marker.
    expect(observation.runningRefusal?.length).toBeLessThan(250);
    expect(observation.runningRefusal?.startsWith("UNAUTHORIZED: ")).toBe(true);
    expect(observation.runningRefusal?.endsWith("...")).toBe(true);
  });

  it("names a MISSING start stamp rather than lumping it in with an unreadable record", async () => {
    // #1763's stamp: a record without it is refused rather than failed open,
    // and "there is no stamp" is a different thing to fix than "the file is
    // corrupt".
    writePidMetadata({ version: "1.2.3", processStartIdentity: null });
    identityVerdictMock.mockResolvedValue("current");

    const observation = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "identity-required",
    );

    expect(observation.evidence.running).toEqual({ kind: "unreadable" });
    expect(observation.runningDiagnosis).toBe("pid-start-stamp-missing");
  });

  it("names an absent pid record, and a home that is not this environment's", async () => {
    identityVerdictMock.mockResolvedValue("dead");
    const absent = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "identity-required",
    );
    expect(absent.runningDiagnosis).toBe("pid-metadata-absent");

    const wrongHome = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("dev"),
      "identity-required",
    );
    expect(wrongHome.runningDiagnosis).toBe("host-home-mismatch");
  });

  it("keeps the diagnosis OUT of the fingerprint, so it can never move an equality", async () => {
    writePidMetadata({
      version: "1.2.3",
      processStartIdentity: "linux:boot-a 4242",
    });
    identityVerdictMock.mockResolvedValue("dead");
    const first = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "identity-required",
    );
    identityVerdictMock.mockResolvedValue("mismatch");
    const second = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "identity-required",
    );

    expect(first.runningDiagnosis).toBe("host-process-dead");
    expect(second.runningDiagnosis).toBe("host-process-recycled");
    expect(sameAttemptRecoveryEvidenceObservation(first, second)).toBe(true);
  });
});

// KNOWN GAP: sameRegularFileIdentity rejects zero dev or ino (unusable
// identity on Windows). Forcing zero via node:fs/promises could break the
// fixture writers and real metadata reader here. Cover it with a dedicated
// mock or a Windows runner that returns zero.

describe("observeAttemptRecoveryEvidence - Q1: the version-only fallback for a pre-stamp host", () => {
  /** A healthy 1.2.0-era host: serving, correct version, and NO start stamp. */
  function seedHealthyPreStampHost(): void {
    writePidMetadata({ version: "1.2.3", processStartIdentity: null });
    callHostRpcMock.mockResolvedValue(
      hostStatusResponse({ ready: true, hostVersion: "1.2.3" }),
    );
  }

  it("THE Q1 BUG: identity-required refuses a healthy pre-stamp host", async () => {
    // Strict control. Even a healthy host at the right version can exhaust
    // the 45 s verification budget without a start stamp.
    seedHealthyPreStampHost();

    const observation = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "identity-required",
    );

    expect(observation.evidence.running).toEqual({ kind: "unreadable" });
    expect(observation.runningDiagnosis).toBe("pid-start-stamp-missing");
    expect(observation.identityCompared).toBe(false);
    expect(callHostRpcMock).not.toHaveBeenCalled();
  });

  it("THE FIX: version-only verifies that same host, and says identity was not compared", async () => {
    seedHealthyPreStampHost();

    const observation = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "version-only",
    );

    expect(observation.evidence.running).toEqual({
      kind: "verified",
      version: "1.2.3",
      owner: "host-home-bound",
    });
    expect(observation.runningDiagnosis).toBe("classified");
    expect(observation.identityCompared).toBe(false);
    // The identity verdict was never consulted - there was no stamp to consult
    // it with. This is what separates "skipped a check it could not make" from
    // "made the check and ignored the answer".
    expect(identityVerdictMock).not.toHaveBeenCalled();
  });

  it("FALLBACK, NOT BLANKET: version-only still compares identity when the host HAS a stamp", async () => {
    writePidMetadata({
      version: "1.2.3",
      processStartIdentity: "linux:boot-a 4242",
    });
    identityVerdictMock.mockResolvedValue("current");
    callHostRpcMock.mockResolvedValue(
      hostStatusResponse({ ready: true, hostVersion: "1.2.3" }),
    );

    const observation = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "version-only",
    );

    expect(observation.evidence.running).toEqual({
      kind: "verified",
      version: "1.2.3",
      owner: "host-home-bound",
    });
    expect(observation.identityCompared).toBe(true);
    expect(identityVerdictMock).toHaveBeenCalled();
  });

  it("FALLBACK, NOT BLANKET: a RECYCLED pid still fails under version-only when there IS a stamp", async () => {
    // Even under version-only policy, a stamped host must pass the process
    // identity check. A recycled PID means the host is absent.
    writePidMetadata({
      version: "1.2.3",
      processStartIdentity: "linux:boot-a 4242",
    });
    identityVerdictMock.mockResolvedValue("mismatch");
    callHostRpcMock.mockResolvedValue(
      hostStatusResponse({ ready: true, hostVersion: "1.2.3" }),
    );

    const observation = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "version-only",
    );

    expect(observation.evidence.running).toEqual({ kind: "absent" });
    expect(observation.runningDiagnosis).toBe("host-process-recycled");
    expect(observation.identityCompared).toBe(false);
  });

  it("the fallback keeps every OTHER check: a stamp-less host on the wrong version still fails", async () => {
    // What `version-only` does NOT mean. The endpoint binding, readiness and
    // the version agreement are all still enforced - only the identity
    // comparison is skipped, and only because it cannot be made.
    writePidMetadata({ version: "1.2.3", processStartIdentity: null });
    callHostRpcMock.mockResolvedValue(
      hostStatusResponse({ ready: true, hostVersion: "9.9.9" }),
    );

    const observation = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "version-only",
    );

    expect(observation.evidence.running).toEqual({ kind: "unreadable" });
    expect(observation.runningDiagnosis).toBe("host-version-disagrees-pid");
  });

  it("the fallback keeps every OTHER check: a stamp-less host that is not ready still fails", async () => {
    writePidMetadata({ version: "1.2.3", processStartIdentity: null });
    callHostRpcMock.mockResolvedValue(
      hostStatusResponse({ ready: false, hostVersion: "1.2.3" }),
    );

    const observation = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "version-only",
    );

    expect(observation.evidence.running).toEqual({ kind: "unreadable" });
    expect(observation.runningDiagnosis).toBe("host-not-ready");
  });

  // ---- X1: the fallback's PRECONDITION, which was shipped unpinned --------
  //
  // Only `processStartIdentityRead === "absent"` permits the fallback.
  // A malformed stamp also decodes to null and must never weaken the check.
  //
  // `"not-a-stamp"` is PRESENT and does not parse: `isProcessStartIdentity`
  // requires a `linux|darwin|win32` platform tag before the separator, so this
  // decodes to `unrecognized` rather than to `absent`.
  function seedUnparseableStampHost(): void {
    writePidMetadata({
      version: "1.2.3",
      processStartIdentity: "not-a-stamp",
    });
    callHostRpcMock.mockResolvedValue(
      hostStatusResponse({ ready: true, hostVersion: "1.2.3" }),
    );
  }

  it("X1: an UNPARSEABLE stamp does not buy the fallback, even under version-only", async () => {
    seedUnparseableStampHost();

    const observation = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "version-only",
    );

    expect(observation.evidence.running).toEqual({ kind: "unreadable" });
    expect(observation.runningDiagnosis).toBe("pid-start-stamp-unrecognized");
    expect(observation.identityCompared).toBe(false);
    expect(callHostRpcMock).not.toHaveBeenCalled();
  });

  it("X1 CONTROL: the same unparseable stamp under identity-required is unchanged", async () => {
    // Both policies must distinguish a malformed stamp from a missing one.
    seedUnparseableStampHost();

    const observation = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "identity-required",
    );

    expect(observation.evidence.running).toEqual({ kind: "unreadable" });
    expect(observation.runningDiagnosis).toBe("pid-start-stamp-unrecognized");
    expect(observation.identityCompared).toBe(false);
  });

  it("the fallback keeps every OTHER check: a dead stamp-less host is caught by the RPC, not by liveness", async () => {
    // Without a stamp there is no liveness verdict. The host still has to
    // answer at its recorded endpoint.
    writePidMetadata({ version: "1.2.3", processStartIdentity: null });
    callHostRpcMock.mockRejectedValue(new Error("ECONNREFUSED"));

    const observation = await observeAttemptRecoveryEvidence(
      "production",
      paths.hostHomeDir("production"),
      "version-only",
    );

    expect(observation.evidence.running).toEqual({ kind: "unreadable" });
    expect(observation.runningDiagnosis).toBe("host-rpc-unreachable");
  });
});

describe("interrupted Mac update admission at the pre-swap boundary", () => {
  it.each([
    ["matching baseline and stage", "baseline", "matching", true],
    ["moved install generation", "moved", "matching", false],
    ["replaced stage", "baseline", "replaced", false],
    ["corrupt staged bytes", "baseline", "corrupt", false],
    ["installed target after placement", "target", "matching", true],
  ] as const)("%s", async (_case, install, stage, admitted) => {
    const { encodeInstallGeneration } =
      await import("@traycer-clients/shared/host-version/install-generation");
    const {
      updateAttemptRecordPath,
      verifyUpdateMutationCapability,
      withSupervisorRelaunchContender,
    } = await import("@traycer-clients/shared/host-update");
    const { canStartInterruptedMacUpdate } =
      await import("../resume-interrupted-mac-update");
    const home = paths.hostHomeDir("production");
    await writeInstalledExecutable(
      install === "target" ? "2.0.0" : "1.2.3",
      true,
      install === "moved" ? "install-moved" : "install-1",
      GENUINE_EXECUTABLE_SHA256,
    );
    const stagePath = await writeStagedExecutable(
      "2.0.0",
      true,
      stage === "replaced" ? "stage-replaced" : "stage-1",
      GENUINE_EXECUTABLE_SHA256,
    );
    if (stage === "corrupt") writeFileSync(stagePath, "corrupt bytes");
    const now = new Date().toISOString();
    const record = {
      schemaVersion: 2,
      attemptId: "pre-swap-attempt",
      generation: 2,
      sequence: 5,
      trigger: "manual",
      targetVersion: "2.0.0",
      phase: "preparing",
      execution: "active",
      continuation: null,
      progress: null,
      startedAt: now,
      updatedAt: now,
      completedAt: null,
      error: null,
      claim: {
        installedVersion: "1.2.3",
        installGeneration: encodeInstallGeneration({
          installId: "install-1",
          installedAt: "2026-01-01T00:00:00.000Z",
          archiveSha256: "a".repeat(64),
          version: "1.2.3",
        }),
        stageFingerprint: "stage-1",
        allowDowngrade: false,
        acceptStoreFormatLoss: false,
      },
    };
    writeFileSync(updateAttemptRecordPath(home), JSON.stringify(record));
    let inspected = 0;
    let started = 0;
    const result = await withSupervisorRelaunchContender(
      {
        hostHomeDir: home,
        reason: "test-interrupted-mac-update",
        waitMs: 0,
        pollIntervalMs: 10,
        readInstalledIdentity: async () => null,
        recoverInterruptedStart: async (current) => {
          inspected += 1;
          return canStartInterruptedMacUpdate("production", current);
        },
      },
      async (capability) => {
        expect(await verifyUpdateMutationCapability(capability, home)).toEqual({
          kind: "live",
        });
        started += 1;
        return "host-started";
      },
    );
    expect(inspected).toBe(1);
    expect(started).toBe(admitted ? 1 : 0);
    if (admitted)
      expect(result).toEqual({ kind: "ran", result: "host-started" });
    else expect(result.kind).toBe("nonterminal-attempt");
  });
});
