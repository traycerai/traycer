import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type AttemptState =
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable" }
  | { readonly kind: "valid"; readonly value: Record<string, unknown> };
type ValidAttemptState = Extract<AttemptState, { readonly kind: "valid" }>;

interface RecoveryFixtureState {
  attempt: AttemptState;
  install: Record<string, unknown> | null;
  evidencePresence: "absent" | "present" | "unavailable";
  staged: Record<string, unknown> | null;
  evidenceValid: boolean;
  homeDir: string;
  descriptorChecks: number;
  executableHashes: number;
}

const state = vi.hoisted((): RecoveryFixtureState => ({
  attempt: { kind: "absent" },
  install: null,
  evidencePresence: "absent",
  staged: null,
  evidenceValid: true,
  homeDir: "/test/home",
  descriptorChecks: 0,
  executableHashes: 0,
}));

vi.mock("@traycer-clients/shared/host-update", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@traycer-clients/shared/host-update")
    >();
  return {
    ...actual,
    readUpdateAttemptRecord: async () => state.attempt,
    supervisorRelaunchInstalledIdentityOf: (
      record: Record<string, unknown>,
    ) => ({
      installedVersion: record.version,
      installGeneration: record.installGeneration,
    }),
  };
});
vi.mock("../../manifest/host-install", () => ({
  readHostInstallRecord: async () => state.install,
}));
vi.mock("../../manifest/host-staged", () => ({
  readHostStagedRecordAt: async () => state.staged,
}));
vi.mock("../../registry/descriptor-eligibility", () => ({
  installedDescriptorEvidencePresence: async () => state.evidencePresence,
  checkDescriptorEvidence: async () => {
    state.descriptorChecks += 1;
    return state.evidenceValid;
  },
}));
vi.mock("../../store/paths", () => ({
  hostHomeDir: () => state.homeDir,
  hostInstallDir: () => join(state.homeDir, "install"),
  cliLockPath: () => join(dirname(state.homeDir), "cli", ".lock"),
  ensureCliInstallHomeDir: async () => undefined,
}));
vi.mock("../../registry/platform-key", () => ({
  currentHostPlatformKey: () => "linux-x64",
}));
vi.mock("../../installer/sha256", () => ({
  hashFileSha256: async () => {
    state.executableHashes += 1;
    return "exec-hash";
  },
}));
vi.mock("../../installer/platform", () => ({
  currentInstallPlatform: () => "linux",
  currentInstallArch: () => "x64",
}));

import { assertProtectedAutomaticRecovery } from "../protected-automatic-recovery";
import { assertProtectedRecoveryForLock } from "../protected-automatic-recovery";
import { publishHostStartAdoption } from "../host-start-adoption";
import { withCliUpdateContender } from "../update-contender";

const installed = {
  version: "1.5.4",
  runtimeVersion: null,
  installId: null,
  installGeneration: "generation-1",
  platform: "linux",
  arch: "x64",
  archiveSha256: "archive-hash",
  executableSha256: null,
  sizeBytes: 20,
  executablePath: "/test/home/install/host",
};

function attempt(overrides: Record<string, unknown>): ValidAttemptState {
  return {
    kind: "valid",
    value: {
      schemaVersion: 2,
      attemptId: "attempt-1",
      generation: 1,
      sequence: 1,
      trigger: "manual",
      targetVersion: "1.5.4",
      execution: "active",
      phase: "downloading",
      continuation: null,
      progress: null,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      completedAt: null,
      error: null,
      claim: { installedVersion: "1.5.4", installGeneration: "generation-1" },
      ...overrides,
    },
  };
}

describe("protected automatic recovery admission", () => {
  beforeEach(() => {
    state.attempt = { kind: "absent" };
    state.install = { ...installed };
    state.evidencePresence = "absent";
    state.staged = null;
    state.evidenceValid = true;
    state.homeDir = "/test/home";
    state.descriptorChecks = 0;
    state.executableHashes = 0;
  });

  it("allows ordinary no-attempt legacy recovery with a null runtime stamp", async () => {
    await expect(
      assertProtectedAutomaticRecovery("production", false),
    ).resolves.toMatchObject({
      kind: "ordinary-recovery",
      installGeneration: "generation-1",
    });
  });

  it.each([
    "platform",
    "arch",
    "archive digest",
    "byte count",
    "executable digest",
  ])(
    "rejects installed descriptor evidence when staged identity differs by %s",
    async (field) => {
      state.evidencePresence = "present";
      state.install = {
        ...installed,
        archiveSha256: "archive-hash",
        executableSha256: "exec-hash",
      };
      state.staged = {
        stageId: "install-stage-1",
        source: { kind: "registry", value: "1.5.4" },
        version: "1.5.4",
        platform: installed.platform,
        arch: installed.arch,
        archiveSha256: "archive-hash",
        sizeBytes: 20,
        executableSha256: "exec-hash",
      };
      const stagedRecord = state.staged;
      if (stagedRecord === null) throw new Error("expected staged fixture");
      if (field === "platform") stagedRecord.platform = "wrong-platform";
      if (field === "arch") stagedRecord.arch = "wrong-arch";
      if (field === "archive digest")
        stagedRecord.archiveSha256 = "wrong-digest";
      if (field === "byte count") stagedRecord.sizeBytes = 21;
      if (field === "executable digest")
        stagedRecord.executableSha256 = "wrong-exec";
      await expect(
        assertProtectedAutomaticRecovery("production", false),
      ).rejects.toMatchObject({ code: "E_HOST_UPDATE_ATTEMPT_ACTIVE" });
    },
  );

  it.each(["waiting-for-work", "downloading", "preparing"])(
    "allows matching-generation pre-placement phase %s",
    async (phase) => {
      state.attempt = attempt({
        phase,
        continuation: phase === "preparing" ? "download" : null,
      });
      await expect(
        assertProtectedAutomaticRecovery("production", false),
      ).resolves.toMatchObject({
        kind: "ordinary-recovery",
        installGeneration: "generation-1",
      });
    },
  );

  it.each(["waiting-for-work", "downloading", "preparing"])(
    "rejects changed-generation pre-placement phase %s",
    async (phase) => {
      state.attempt = attempt({
        phase,
        continuation: phase === "preparing" ? "download" : null,
        claim: {
          installedVersion: "1.5.4",
          installGeneration: "stale-generation",
        },
      });
      await expect(
        assertProtectedAutomaticRecovery("production", false),
      ).rejects.toMatchObject({ code: "E_HOST_UPDATE_ATTEMPT_ACTIVE" });
    },
  );

  it.each([
    ["preparing", "activate"],
    ["waiting-to-activate", null],
    ["applying", null],
    ["restarting", null],
    ["verifying", null],
  ])("rejects possible-placement phase %s/%s", async (phase, continuation) => {
    state.attempt = attempt({ phase, continuation });
    await expect(
      assertProtectedAutomaticRecovery("production", false),
    ).rejects.toMatchObject({ code: "E_HOST_UPDATE_ATTEMPT_ACTIVE" });
  });

  it("allows a retained terminal complete attempt with no unresolved placement debt", async () => {
    state.attempt = attempt({
      execution: "terminal",
      phase: "complete",
      continuation: null,
    });
    await expect(
      assertProtectedAutomaticRecovery("production", false),
    ).resolves.toMatchObject({
      kind: "ordinary-recovery",
      installGeneration: "generation-1",
    });
  });

  it("defers terminal placement debt: failed attempt targets installed version", async () => {
    state.attempt = attempt({
      execution: "terminal",
      phase: "failed",
      targetVersion: "1.5.4",
      continuation: null,
      claim: { installedVersion: "1.5.3", installGeneration: "old-generation" },
      completedAt: "2026-01-01T00:02:00.000Z",
      error: {
        code: "download-failed",
        message: "failed",
        phase: "downloading",
      },
    });
    await expect(
      assertProtectedAutomaticRecovery("production", false),
    ).rejects.toMatchObject({ code: "E_HOST_UPDATE_ATTEMPT_ACTIVE" });
  });

  it("admits a superseded attempt that claims the current generation", async () => {
    state.attempt = attempt({
      execution: "terminal",
      phase: "superseded",
      targetVersion: "1.5.5",
      continuation: null,
      claim: { installedVersion: "1.5.4", installGeneration: "generation-1" },
      completedAt: "2026-01-01T00:02:00.000Z",
      error: null,
    });
    await expect(
      assertProtectedAutomaticRecovery("production", false),
    ).resolves.toMatchObject({
      kind: "ordinary-recovery",
      installGeneration: "generation-1",
    });
  });

  it("admits a terminal failed preparing attempt with no recovery", async () => {
    state.attempt = attempt({
      execution: "terminal",
      phase: "failed",
      targetVersion: "1.5.5",
      continuation: null,
      claim: { installedVersion: "1.5.4", installGeneration: "generation-1" },
      completedAt: "2026-01-01T00:02:00.000Z",
      error: {
        code: "prepare-failed",
        message: "failed",
        phase: "preparing",
      },
    });
    await expect(
      assertProtectedAutomaticRecovery("production", false),
    ).resolves.toMatchObject({
      kind: "ordinary-recovery",
      installGeneration: "generation-1",
    });
  });

  // `decideAttemptClaim` supersedes a post-placement park in place. The
  // parked target stays, `error` is null, and recovery is omitted. The
  // refusal is that the target is already the installed version.
  it("defers a superseded park whose target equals the installed version", async () => {
    state.attempt = attempt({
      execution: "terminal",
      phase: "superseded",
      targetVersion: "1.5.4",
      continuation: null,
      claim: { installedVersion: "1.5.4", installGeneration: "generation-1" },
      completedAt: "2026-01-01T00:02:00.000Z",
      error: null,
    });
    await expect(
      assertProtectedAutomaticRecovery("production", false),
    ).rejects.toMatchObject({ code: "E_HOST_UPDATE_ATTEMPT_ACTIVE" });
  });

  it("admits a terminal failed download whose claim matches the current install", async () => {
    state.attempt = attempt({
      execution: "terminal",
      phase: "failed",
      targetVersion: "1.5.5",
      continuation: null,
      claim: { installedVersion: "1.5.4", installGeneration: "generation-1" },
      completedAt: "2026-01-01T00:02:00.000Z",
      error: {
        code: "download-failed",
        message: "failed",
        phase: "downloading",
      },
    });
    await expect(
      assertProtectedAutomaticRecovery("production", false),
    ).resolves.toMatchObject({
      kind: "ordinary-recovery",
      installGeneration: "generation-1",
    });
  });

  it("admits a superseded downloading attempt that claims the current generation", async () => {
    state.attempt = attempt({
      execution: "terminal",
      phase: "superseded",
      targetVersion: "1.5.5",
      continuation: null,
      claim: { installedVersion: "1.5.4", installGeneration: "generation-1" },
      completedAt: "2026-01-01T00:02:00.000Z",
      error: {
        code: "download-failed",
        message: "failed",
        phase: "downloading",
      },
    });
    await expect(
      assertProtectedAutomaticRecovery("production", false),
    ).resolves.toMatchObject({
      kind: "ordinary-recovery",
      installGeneration: "generation-1",
    });
  });

  it("admits a superseded attempt whose recovery does not show the target installed", async () => {
    state.attempt = attempt({
      execution: "terminal",
      phase: "superseded",
      targetVersion: "1.5.5",
      continuation: null,
      claim: { installedVersion: "1.5.4", installGeneration: "generation-1" },
      completedAt: "2026-01-01T00:02:00.000Z",
      error: null,
      recovery: {
        evidence: {
          installed: { kind: "missing", version: "1.5.4" },
          staged: { kind: "absent" },
          running: { kind: "absent" },
        },
      },
    });
    await expect(
      assertProtectedAutomaticRecovery("production", false),
    ).resolves.toMatchObject({
      kind: "ordinary-recovery",
      installGeneration: "generation-1",
    });
  });

  it("defers a superseded attempt whose recovery shows the target installed and verified", async () => {
    state.attempt = attempt({
      execution: "terminal",
      phase: "superseded",
      targetVersion: "1.5.5",
      continuation: null,
      claim: { installedVersion: "1.5.4", installGeneration: "generation-1" },
      completedAt: "2026-01-01T00:02:00.000Z",
      error: null,
      recovery: {
        evidence: {
          installed: { kind: "verified", version: "1.5.5" },
          staged: { kind: "absent" },
          running: { kind: "absent" },
        },
      },
    });
    await expect(
      assertProtectedAutomaticRecovery("production", false),
    ).rejects.toMatchObject({ code: "E_HOST_UPDATE_ATTEMPT_ACTIVE" });
  });

  it("defers a terminal failed attempt whose last phase was placement", async () => {
    state.attempt = attempt({
      execution: "terminal",
      phase: "failed",
      targetVersion: "1.5.5",
      continuation: null,
      claim: { installedVersion: "1.5.4", installGeneration: "generation-1" },
      completedAt: "2026-01-01T00:02:00.000Z",
      error: { code: "apply-failed", message: "failed", phase: "applying" },
    });
    await expect(
      assertProtectedAutomaticRecovery("production", false),
    ).rejects.toMatchObject({ code: "E_HOST_UPDATE_ATTEMPT_ACTIVE" });
  });

  it("allows terminal failure with a different target and install generation", async () => {
    state.attempt = attempt({
      execution: "terminal",
      phase: "superseded",
      targetVersion: "1.5.5",
      continuation: null,
      claim: { installedVersion: "1.5.3", installGeneration: "old-generation" },
      completedAt: "2026-01-01T00:02:00.000Z",
    });
    await expect(
      assertProtectedAutomaticRecovery("production", false),
    ).resolves.toMatchObject({
      kind: "ordinary-recovery",
      installGeneration: "generation-1",
    });
  });

  it("rejects unreadable attempt state", async () => {
    state.attempt = { kind: "unreadable" };
    await expect(
      assertProtectedAutomaticRecovery("production", false),
    ).rejects.toMatchObject({ code: "E_HOST_UPDATE_ATTEMPT_ACTIVE" });
  });

  it("publishes from the cached real-lock decision once and refuses a changed generation", async () => {
    const root = await mkdtemp(join(tmpdir(), "protected-recovery-cache-"));
    state.homeDir = join(root, "host");
    await mkdir(dirname(join(root, "cli", ".lock")), { recursive: true });
    state.evidencePresence = "present";
    state.install = {
      ...installed,
      archiveSha256: "archive-hash",
      executableSha256: "exec-hash",
    };
    state.staged = {
      stageId: "install-stage-1",
      source: { kind: "registry", value: "1.5.4" },
      version: "1.5.4",
      platform: "linux",
      arch: "x64",
      archiveSha256: "archive-hash",
      sizeBytes: 20,
      executableSha256: "exec-hash",
    };
    const options = {
      environment: "production" as const,
      hostHomeDir: state.homeDir,
      reason: "protected-recovery-cache-test",
      waitMs: 0,
      pollIntervalMs: 5,
      admission: "protected-recovery-maintenance" as const,
    };

    try {
      await withCliUpdateContender(options, async (capability, cliLock) => {
        await expect(
          assertProtectedRecoveryForLock("production", false, cliLock),
        ).resolves.toMatchObject({
          kind: "verified-install",
          installGeneration: "generation-1",
        });
        const lease = await publishHostStartAdoption(
          capability,
          options,
          "com.traycer.host",
          "terminal",
        );
        const grant = JSON.parse(
          await readFile(
            join(state.homeDir, ".host-start-adoption.json"),
            "utf8",
          ),
        ) as {
          admissionKind: string;
          protectedAdmission: { installGeneration: string };
        };
        expect(grant).toMatchObject({
          admissionKind: "protected",
          protectedAdmission: { installGeneration: "generation-1" },
        });
        expect(state.descriptorChecks).toBe(1);
        expect(state.executableHashes).toBe(1);
        await lease.cancel();
      });

      state.descriptorChecks = 0;
      state.executableHashes = 0;
      await withCliUpdateContender(options, async (capability, cliLock) => {
        await assertProtectedRecoveryForLock("production", false, cliLock);
        state.install = { ...installed, installGeneration: "generation-2" };
        await expect(
          publishHostStartAdoption(
            capability,
            options,
            "com.traycer.host",
            "terminal",
          ),
        ).rejects.toThrow("protected host-start admission is unavailable");
        expect(state.descriptorChecks).toBe(1);
        expect(state.executableHashes).toBe(1);
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
