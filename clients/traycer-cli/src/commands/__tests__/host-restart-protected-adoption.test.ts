import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import { writeAttemptRecordForEnvironment } from "./attempt-record-test-support";
import type { HostInstallRecord } from "../../manifest/host-install";
import type { CommandContext } from "../../runner/runner";

const observed = vi.hoisted(() => ({
  home: "",
  calls: [] as string[],
  grant: null as string | null,
  grantLockToken: null as string | null,
  canonicalLockToken: null as string | null,
  consumerResult: null as string | null,
}));

// Keep host-start-adoption, update-contender and cli-lock real in this file.
// This file intentionally does not reset modules: its publisher and consumer
// must share the issuer's in-memory lock registration.
vi.mock("../../service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../service")>();
  return {
    ...actual,
    createServiceController: () => ({
      install: async () => undefined,
      uninstall: async () => undefined,
      status: async () => ({
        state: "stopped" as const,
        version: null,
        listenUrl: null,
        pid: null,
      }),
      stop: async () => undefined,
      start: async () => undefined,
      restart: async () => undefined,
      hostStartAdoptionLabel: async (label: { id: string }) => label.id,
      stopForRestart: async () => {
        observed.calls.push("stopForRestart");
        return { forcedRecycle: false };
      },
      relaunchAfterRestart: async () => {
        observed.calls.push("relaunchAfterRestart");
        const { atServiceSpawnEdge } = await import("../../service/spawn-edge");
        await atServiceSpawnEdge();

        const [adoption, paths, locks, start] = await Promise.all([
          import("../../host/host-start-adoption"),
          import("../../store/paths"),
          import("@traycer-clients/shared/host-lock/cross-process-lock"),
          import("../host-start"),
        ]);
        const home = paths.hostHomeDir("production");
        observed.grant = await readFile(
          join(home, ".host-start-adoption.json"),
          "utf8",
        );
        const parsed = JSON.parse(observed.grant) as {
          protectedAdmission?: { innerLockToken?: string };
        };
        observed.grantLockToken =
          parsed.protectedAdmission?.innerLockToken ?? null;
        const lock = await locks.readLockHolder(
          paths.cliLockPath("production"),
        );
        observed.canonicalLockToken =
          lock.kind === "held" ? lock.holder.token : null;
        const nonce = await adoption.readHostStartAdoptionNonce(
          "production",
          "ai.traycer.host",
        );
        if (nonce === null)
          throw new Error("protected restart grant has no nonce");

        const result = await start.defaultRunHostStartDeps.admitHostStartSpawn(
          {
            environment: "production",
            cwd: null,
            serviceLabel: "ai.traycer.host",
            adoptionNonce: nonce,
          },
          async () => {
            const child = spawn(process.execPath, ["-e", ""], {
              stdio: "ignore",
            });
            child.unref();
            return child;
          },
          () => undefined,
          { consumed: null, onGranted: () => undefined },
        );
        observed.consumerResult = result.kind;
      },
      takeoverDesktopRegistration: async () => ({
        kind: "not-applicable" as const,
      }),
      retireCompetingRegistration: async () => ({
        kind: "not-applicable" as const,
      }),
    }),
  };
});

let previousHome: string | undefined;
let workHome = "";
let previousTrust: readonly string[] = [];

function commandContext(): CommandContext {
  return {
    runtime: {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive: false,
      environment: "production",
      logger: {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      },
    },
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

describe("protected automatic host restart adoption", () => {
  beforeEach(async () => {
    previousHome = process.env.HOME;
    workHome = await mkdtemp(join(tmpdir(), "traycer-protected-restart-"));
    process.env.HOME = workHome;
    observed.home = workHome;
    observed.calls = [];
    observed.grant = null;
    observed.grantLockToken = null;
    observed.canonicalLockToken = null;
    observed.consumerResult = null;
    const { config } = await import("../../config");
    previousTrust = config.hostTrustedMldsaPubkeys;
    config.hostTrustedMldsaPubkeys = ["test-trust-key"];
  });

  afterEach(async () => {
    const { config } = await import("../../config");
    config.hostTrustedMldsaPubkeys = previousTrust;
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(workHome, { recursive: true, force: true });
  });

  it("publishes real lock-bound recovery proof and the real trust-on supervisor consumes it", async () => {
    const [
      { writeHostInstallRecord },
      platform,
      { buildHostRestartCommand },
      paths,
    ] = await Promise.all([
      import("../../manifest/host-install"),
      import("../../installer/platform"),
      import("../host-restart"),
      import("../../store/paths"),
    ]);
    const install: HostInstallRecord = {
      installId: "protected-restart-install",
      version: "1.7.0",
      runtimeVersion: null,
      platform: platform.currentInstallPlatform(),
      arch: platform.currentInstallArch(),
      installedAt: "2026-01-01T00:00:00.000Z",
      source: { kind: "registry", value: "1.7.0" },
      archiveSha256: "a".repeat(64),
      signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
      signatureKeyId: "test-key",
      sizeBytes: 1,
      executablePath: join(workHome, "host", "traycer-host"),
      executableSha256: null,
    };
    await writeHostInstallRecord("production", install);
    expect(paths.hostHomeDir("production").startsWith(workHome)).toBe(true);

    await buildHostRestartCommand({
      ifIdle: false,
      force: true,
      deferIfParked: true,
      expectedHost: null,
      lifecycleOrigin: "maintenance",
      protectedAutomaticRecovery: true,
    })(commandContext());

    expect(observed.calls).toEqual(["stopForRestart", "relaunchAfterRestart"]);
    expect(observed.grant).not.toBeNull();
    expect(JSON.parse(observed.grant ?? "null")).toMatchObject({
      admissionKind: "protected",
      protectedAdmission: {
        kind: "ordinary-recovery",
        installGeneration: encodeInstallGeneration(install),
        innerLockToken: expect.any(String),
      },
    });
    expect(observed.grantLockToken).toEqual(expect.any(String));
    expect(observed.canonicalLockToken).toBe(observed.grantLockToken);
    expect(observed.consumerResult).toBe("ran");

    // Exercise the grant-less crash-recovery branch against the real attempt
    // reader and protected recovery guard. A retained `complete` record is no
    // debt; a failed terminal record targeting these installed bytes is debt.
    const generation = encodeInstallGeneration(install);
    await writeAttemptRecordForEnvironment("production", {
      execution: "terminal",
      phase: "complete",
      completedAt: "2026-01-01T00:02:00.000Z",
      continuation: null,
      targetVersion: install.version,
      claim: {
        installedVersion: install.version,
        installGeneration: generation,
        stageFingerprint: null,
        allowDowngrade: false,
        acceptStoreFormatLoss: false,
      },
    });
    const { defaultRunHostStartDeps } = await import("../host-start");
    let childStarts = 0;
    const admitted = await defaultRunHostStartDeps.admitHostStartSpawn(
      { environment: "production", cwd: null },
      async () => {
        childStarts += 1;
        const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
        child.unref();
        return child;
      },
      () => undefined,
      { consumed: null, onGranted: () => undefined },
    );
    expect(admitted.kind).toBe("ran");
    expect(childStarts).toBe(1);

    await writeAttemptRecordForEnvironment("production", {
      execution: "terminal",
      phase: "failed",
      completedAt: "2026-01-01T00:03:00.000Z",
      continuation: null,
      targetVersion: install.version,
      claim: {
        installedVersion: "1.6.9",
        installGeneration: "older-generation",
        stageFingerprint: null,
        allowDowngrade: false,
        acceptStoreFormatLoss: false,
      },
      error: {
        code: "download-failed",
        message: "failure",
        phase: "downloading",
      },
    });
    await expect(
      defaultRunHostStartDeps.admitHostStartSpawn(
        { environment: "production", cwd: null },
        async () => {
          childStarts += 1;
          const child = spawn(process.execPath, ["-e", ""], {
            stdio: "ignore",
          });
          child.unref();
          return child;
        },
        () => undefined,
        { consumed: null, onGranted: () => undefined },
      ),
    ).rejects.toMatchObject({
      code: "E_HOST_UPDATE_ATTEMPT_ACTIVE",
      exitCode: 75,
    });
    expect(childStarts).toBe(1);
  });
});
