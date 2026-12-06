import { beforeEach, describe, expect, it, vi } from "vitest";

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
}

const state = vi.hoisted((): RecoveryFixtureState => ({
  attempt: { kind: "absent" },
  install: null,
  evidencePresence: "absent",
  staged: null,
  evidenceValid: true,
}));

vi.mock("@traycer-clients/shared/host-update", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@traycer-clients/shared/host-update")
    >();
  return {
    ...actual,
    readUpdateAttemptRecord: async () => state.attempt,
    supervisorRelaunchInstalledIdentityOf: () => ({
      installedVersion: "1.5.4",
      installGeneration: "generation-1",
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
  checkDescriptorEvidence: async () => state.evidenceValid,
}));
vi.mock("../../store/paths", () => ({
  hostHomeDir: () => "/test/home",
  hostInstallDir: () => "/test/home/install",
}));
vi.mock("../../registry/platform-key", () => ({
  currentHostPlatformKey: () => "linux-x64",
}));
vi.mock("../../installer/sha256", () => ({
  hashFileSha256: async () => "exec-hash",
}));

import { assertProtectedAutomaticRecovery } from "../protected-automatic-recovery";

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
      execution: "active",
      phase: "downloading",
      continuation: null,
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
  });

  it("allows ordinary no-attempt legacy recovery with a null runtime stamp", async () => {
    await expect(
      assertProtectedAutomaticRecovery("production", false),
    ).resolves.toBeUndefined();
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
      ).resolves.toBeUndefined();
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

  it.each([
    { execution: "terminal", phase: "complete" },
    { kind: "unreadable" },
  ])("rejects terminal or unreadable attempt state %#", async (value) => {
    if ("kind" in value) {
      state.attempt =
        value.kind === "unreadable"
          ? { kind: "unreadable" }
          : { kind: "absent" };
    } else {
      state.attempt = { kind: "valid", value };
    }
    await expect(
      assertProtectedAutomaticRecovery("production", false),
    ).rejects.toMatchObject({ code: "E_HOST_UPDATE_ATTEMPT_ACTIVE" });
  });
});
