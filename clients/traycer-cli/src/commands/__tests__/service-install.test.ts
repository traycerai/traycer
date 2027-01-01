import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  afterEach,
  aroundEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

// `traycer host service install` (the deferred half of the documented
// `host install --no-service-register` split flow) owns the SAME sign-in
// pre-flight + post-start credential provisioning as `host install`, since
// this command is the one that actually starts the host in that split.
// This suite pins that wiring: `runSignInPreflight` runs BEFORE the CLI
// lock, `maybeProvisionCredential` runs with `postSwapAction: "install"`
// AFTER `controller.install(...)`, and the result payload/human line carry
// both outcomes - mirroring `host-install.test.ts`'s mocking conventions.
//
// `runSignInPreflight`/`maybeProvisionCredential` are mocked directly
// (rather than their transitive dependencies in `../auth/login-flow`,
// `../host/credential-provisioning`, `../internal/host-auth`) since this
// command imports them straight from `../host/install-auth` - the internal
// behaviour of those two functions has its own coverage in
// `install-auth.test.ts` / `credential-provisioning.test.ts`.
// `formatCredentialProvisionNote` is left genuine (pure string formatting,
// no I/O) so the human-line assertions exercise the real copy.

const commandTest = await vi.hoisted(async () => {
  const { createCommandTestScope } = await import("./command-test-scope");
  return createCommandTestScope();
});

const mocks = vi.hoisted(() =>
  commandTest.fixture(() => ({
    buildCommand: null as
      | typeof import("../service-install").buildServiceInstallCommand
      | null,
    callOrder: [] as string[],
    runSignInPreflightMock: vi.fn(),
    maybeProvisionCredentialMock: vi.fn(),
    createServiceControllerMock: vi.fn(),
    resolveServiceCliInvocationMock: vi.fn(),
    serviceLabelForMock: vi.fn(),
    serviceManifestPathMock: vi.fn(),
    windowsTaskNameMock: vi.fn(),
    attestInstallRuntimeMock: vi.fn(),
  })),
);

const osHome = vi.hoisted(() => commandTest.fixture(() => ({ current: "" })));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return {
    ...actual,
    hostHomeDir: (environment: "dev" | "production") =>
      join(osHome.current, "host", environment),
    ensureHostHomeDir: async (environment: "dev" | "production") => {
      mkdirSync(join(osHome.current, "host", environment), {
        recursive: true,
      });
    },
  };
});

vi.mock("../../host/install-auth", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/install-auth")>();
  return {
    ...actual,
    runSignInPreflight: (
      ...callArgs: Parameters<typeof mocks.runSignInPreflightMock>
    ) => {
      mocks.callOrder.push("preflight");
      return mocks.runSignInPreflightMock(...callArgs);
    },
    maybeProvisionCredential: (
      ...callArgs: Parameters<typeof mocks.maybeProvisionCredentialMock>
    ) => {
      mocks.callOrder.push("credential-provision");
      return mocks.maybeProvisionCredentialMock(...callArgs);
    },
  };
});

// `createServiceController`/`resolveServiceCliInvocation` must be mocked:
// the real controller builds a `createCliLogger` that does filesystem I/O
// against the operator's actual `~/.traycer` home, and the real invocation
// resolver reads the CLI manifest off disk. `formatServiceLifecycleWarning`
// is kept genuine (pure), same convention as `host-install.test.ts`.
vi.mock("../../service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../service")>();
  return {
    ...actual,
    createServiceController: (
      ...args: Parameters<typeof actual.createServiceController>
    ) => mocks.createServiceControllerMock(...args),
    resolveServiceCliInvocation: (
      ...args: Parameters<typeof actual.resolveServiceCliInvocation>
    ) => mocks.resolveServiceCliInvocationMock(...args),
    serviceLabelFor: (...args: Parameters<typeof actual.serviceLabelFor>) =>
      mocks.serviceLabelForMock(...args),
    serviceManifestPath: (
      ...args: Parameters<typeof actual.serviceManifestPath>
    ) => mocks.serviceManifestPathMock(...args),
    windowsTaskName: (...args: Parameters<typeof actual.windowsTaskName>) =>
      mocks.windowsTaskNameMock(...args),
  };
});

// Reads the real install manifest off disk otherwise - same filesystem
// hazard as the mocks above. Records into `callOrder`: the attestation's
// placement is load-bearing (see the ordering test below).
vi.mock("../../host/attested-install-runtime", () => ({
  attestInstallRuntime: (
    ...callArgs: Parameters<typeof mocks.attestInstallRuntimeMock>
  ) => {
    mocks.callOrder.push("attest");
    return mocks.attestInstallRuntimeMock(...callArgs);
  },
}));

// Command wiring does not spawn a real service child. Resolve the adoption
// acknowledgement immediately while still exercising label publication at
// the contender-aware service edge.
vi.mock("../../host/host-start-adoption", () => ({
  publishHostStartAdoption: async () => ({
    waitForSpawn: async () => {},
    cancel: async () => {},
  }),
}));

vi.mock("../../store/cli-lock", () => ({
  withCliLock: async (
    _opts: unknown,
    fn: (handle: {
      path: string;
      metadata: Record<string, unknown>;
      release: () => Promise<void>;
    }) => Promise<unknown>,
  ) => {
    mocks.callOrder.push("lock-enter");
    const result = await fn({
      path: "/tmp/.lock",
      metadata: {},
      release: async () => {},
    });
    mocks.callOrder.push("lock-exit");
    return result;
  },
}));

import type { ServiceInstallArgs } from "../service-install";
import { writeInstalledHostFixture } from "./service-install-host-fixture";
import type { CommandContext } from "../../runner/runner";
import type { HostCredentialProvisionOutcome } from "../../host/credential-provisioning";
import type { HostInstallAuthPreflight } from "../../host/install-auth";

function baseArgs(overrides: Partial<ServiceInstallArgs>): ServiceInstallArgs {
  return {
    enableLinger: true,
    startAtBoot: false,
    runAsAdministrator: false,
    allowSelfInvocation: false,
    takeover: false,
    // No parent segment: every existing case is a solo invocation, which is
    // exactly the acquire-or-refuse path these tests already assert.
    attemptAdoption: null,
    lifecycleOrigin: "terminal",
    expectedHost: null,
    ...overrides,
  };
}

function fakeCtx(): CommandContext {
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

function signedInPreflight(): HostInstallAuthPreflight {
  return { state: "signed-in", reason: null };
}

function unauthenticatedPreflight(): HostInstallAuthPreflight {
  return { state: "unauthenticated", reason: "noninteractive-cannot-prompt" };
}

function buildServiceInstallCommand(
  ...args: Parameters<
    typeof import("../service-install").buildServiceInstallCommand
  >
) {
  const build = mocks.buildCommand;
  if (build === null)
    throw new Error("Service install test was not initialized");
  return build(...args);
}

aroundEach(commandTest.run);

describe("buildServiceInstallCommand", () => {
  beforeEach(async () => {
    osHome.current = mkdtempSync(
      join(tmpdir(), "traycer-service-install-test-"),
    );

    // The data root binds at module load: re-import under the redirected home,
    // then write the install record + executable the command requires.
    vi.resetModules();
    mocks.buildCommand = (
      await import("../service-install")
    ).buildServiceInstallCommand;
    writeInstalledHostFixture(
      (await import("../../store/paths")).hostInstallRecordPath("production"),
    );
    mocks.createServiceControllerMock.mockReturnValue({
      install: vi.fn().mockResolvedValue(undefined),
      takeoverDesktopRegistration: vi.fn(),
      hostStartAdoptionLabel: vi.fn(async (label) => label.id),
    });
    mocks.resolveServiceCliInvocationMock.mockResolvedValue({
      command: "/usr/local/bin/traycer",
      args: [],
    });
    mocks.serviceLabelForMock.mockReturnValue({
      id: "ai.traycer.host",
      displayName: "Traycer Host",
      environment: "production",
      devSlot: null,
    });
    mocks.serviceManifestPathMock.mockReturnValue("/tmp/ai.traycer.host.plist");
    mocks.windowsTaskNameMock.mockReturnValue("ai.traycer.host");
    mocks.attestInstallRuntimeMock.mockResolvedValue({
      installGeneration: null,
      runtimeVersion: null,
      runtimeWasNull: false,
    });
    mocks.runSignInPreflightMock.mockResolvedValue(signedInPreflight());
    mocks.maybeProvisionCredentialMock.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.resetAllMocks();
    mocks.callOrder = [];
    rmSync(osHome.current, { recursive: true, force: true });
  });

  it.each(["managed", "unreadable", "absent"] as const)(
    "registers and starts the service with a %s sign-in marker",
    async (mode) => {
      const [{ config }, paths, auth, credentials, provisioning] =
        await Promise.all([
          import("../../config"),
          import("../../store/paths"),
          vi.importActual<typeof import("../../host/install-auth")>(
            "../../host/install-auth",
          ),
          import("../../store/credentials"),
          import("../../host/credential-provisioning"),
        ]);
      const hostDir = paths.hostHomeDir(config.environment);
      mkdirSync(hostDir, { recursive: true });
      const marker = join(hostDir, "cli-auth-mode");
      if (mode === "managed") writeFileSync(marker, "managed\n");
      if (mode === "unreadable") mkdirSync(marker);
      const personalPath = paths.cliCredentialsPath(config.environment);
      mkdirSync(dirname(personalPath), { recursive: true });
      writeFileSync(
        personalPath,
        JSON.stringify({
          token: "fixture-access",
          refreshToken: "fixture-refresh",
          savedAt: "2026-01-01T00:00:00.000Z",
          user: {
            id: "fixture-person",
            name: "Fixture",
            email: "fixture@example.test",
          },
        }),
      );
      const read = vi.spyOn(credentials, "readCredentials");
      const probe = vi
        .spyOn(provisioning, "provisionInstalledHostCredential")
        .mockResolvedValue({ kind: "active", minted: true });
      const install = vi.fn(async () => undefined);
      mocks.createServiceControllerMock.mockReturnValue({
        install,
        hostStartAdoptionLabel: vi.fn(async (label) => label.id),
      });
      mocks.runSignInPreflightMock.mockImplementation(auth.runSignInPreflight);
      mocks.maybeProvisionCredentialMock.mockImplementation(
        auth.maybeProvisionCredential,
      );
      try {
        const result = await buildServiceInstallCommand(baseArgs({}))(
          fakeCtx(),
        );
        expect(result.exitCode).toBe(0);
        expect(install).toHaveBeenCalledTimes(1);
        const registered =
          "service 'ai.traycer.host' registered (environment=production)";
        if (mode === "absent") {
          expect(read).toHaveBeenCalledTimes(2);
          expect(probe).toHaveBeenCalledTimes(1);
          expect(result.human).toBe(`${registered}; host authorized`);
        } else {
          expect(read).not.toHaveBeenCalled();
          expect(probe).not.toHaveBeenCalled();
          expect(result.human).toBe(
            mode === "unreadable"
              ? registered
              : `${registered}\nTraycer is not running on this machine. Run \`traycer host ensure\`.`,
          );
        }
      } finally {
        probe.mockRestore();
        read.mockRestore();
      }
    },
  );

  it("runs the sign-in pre-flight before the lock is acquired, attests inside it, and provisions only after it releases", async () => {
    // Every position here is deliberate. The pre-flight can block on a human
    // (device-flow sign-in) and the probe can wait up to 30s for the host -
    // neither touches lock-guarded state, so neither may extend the shared
    // cli-lock's critical section (mirrors `host install`). The attestation
    // is the opposite: it must read the install record INSIDE the lock, or a
    // concurrent bytes-only install committing after release gets its record
    // attested as this cycle's - and Desktop then stamps the new record with
    // the runtime version of a host still running the old bytes.
    mocks.runSignInPreflightMock.mockResolvedValue(signedInPreflight());
    mocks.maybeProvisionCredentialMock.mockResolvedValue({
      kind: "active",
      minted: false,
    });
    mocks.attestInstallRuntimeMock.mockResolvedValue({
      installGeneration: "gen-7",
      runtimeVersion: "1.2.3",
      runtimeWasNull: false,
    });

    const command = buildServiceInstallCommand(baseArgs({}));
    const result = await command(fakeCtx());

    expect(mocks.callOrder).toEqual([
      "preflight",
      "lock-enter",
      "attest",
      "lock-exit",
      "credential-provision",
    ]);
    // The lock-scoped attestation is what the payload carries - Desktop's
    // stamp-runtime CAS consumes exactly these fields.
    expect(result.data).toMatchObject({
      installGeneration: "gen-7",
      runtimeVersion: "1.2.3",
      runtimeWasNull: false,
    });
  });

  it("a signed-out, non-interactive run still completes registration; credentialProvision is null and the human line names the unprovisioned host", async () => {
    mocks.runSignInPreflightMock.mockResolvedValue(unauthenticatedPreflight());
    // `maybeProvisionCredential` itself decides not to attempt a mint when
    // the pre-flight was unauthenticated - this suite only pins that
    // service-install SURFACES whatever it returns, not that internal
    // decision (covered in `install-auth.test.ts`).
    mocks.maybeProvisionCredentialMock.mockResolvedValue(null);

    const command = buildServiceInstallCommand(baseArgs({}));
    const result = await command(fakeCtx());

    expect(mocks.maybeProvisionCredentialMock).toHaveBeenCalledTimes(1);
    expect(result.data).toMatchObject({
      authPreflight: unauthenticatedPreflight(),
      credentialProvision: null,
    });
    expect(result.human ?? "").toContain(
      "not signed in - the host is unprovisioned",
    );
    expect(result.exitCode).toBe(0);
  });

  it("a signed-in run calls the provisioning probe with postSwapAction 'install' and surfaces the outcome", async () => {
    const outcome: HostCredentialProvisionOutcome = {
      kind: "active",
      minted: true,
    };
    mocks.runSignInPreflightMock.mockResolvedValue(signedInPreflight());
    mocks.maybeProvisionCredentialMock.mockResolvedValue(outcome);

    const command = buildServiceInstallCommand(baseArgs({}));
    const result = await command(fakeCtx());

    expect(mocks.maybeProvisionCredentialMock).toHaveBeenCalledWith(
      expect.anything(),
      "install",
      signedInPreflight(),
    );
    expect(result.data).toMatchObject({
      authPreflight: signedInPreflight(),
      credentialProvision: outcome,
    });
    expect(result.human ?? "").toMatch(/host authorized$/);
  });

  it("passes exactly 'install' as the postSwapAction on every run - service install always starts the host", async () => {
    mocks.runSignInPreflightMock.mockResolvedValue(signedInPreflight());
    mocks.maybeProvisionCredentialMock.mockResolvedValue({
      kind: "not-adopted",
    });

    const command = buildServiceInstallCommand(baseArgs({}));
    const result = await command(fakeCtx());

    const call = mocks.maybeProvisionCredentialMock.mock.calls[0];
    expect(call[1]).toBe("install");
    expect(result.data).toMatchObject({
      credentialProvision: { kind: "not-adopted" },
    });
    expect(result.human).toContain(
      "host authorization not confirmed (the host did not confirm it in time)",
    );
  });

  it("keeps the loaded job when recovery starts after resolving the takeover target", async () => {
    const { hostHomeDir } = await import("../../store/paths");
    const takeover = vi.fn().mockResolvedValue({
      kind: "cli-host-stopped",
      cooperativeStop: "stopped",
    });
    const install = vi.fn();
    mocks.createServiceControllerMock.mockReturnValue({
      install,
      takeoverDesktopRegistration: takeover,
      hostStartAdoptionLabel: vi.fn(async (label) => label.id),
    });
    mocks.runSignInPreflightMock.mockResolvedValue(signedInPreflight());
    mocks.maybeProvisionCredentialMock.mockResolvedValue(null);
    const command = buildServiceInstallCommand(baseArgs({ takeover: true }));
    await expect(
      command({
        ...fakeCtx(),
        progress: (info) => {
          if (info.stage === "register")
            writeFileSync(
              join(hostHomeDir("production"), "team-recovery.json"),
              "{",
            );
        },
      }),
    ).rejects.toMatchObject({ code: "E_HOST_STORE_FORMAT_FLOOR" });
    expect(takeover).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  });

  it("--takeover surfaces a cli-host-stopped outcome (no Desktop agent, but a live CLI-label host stood down before the reload) in both the human line and the JSON payload", async () => {
    // `standDownLiveCliLabelHost` (macos.ts) resolves this kind when
    // `probeDesktopAgentOwnership` finds no Desktop SMAppService agent but
    // the CLI label itself was loaded with a live pid - the KeepAlive-
    // respawn race the guard exists to close. `controller.takeoverDesktopRegistration`
    // is exercised through `takeoverDesktopRegistrationWithAttempt`
    // (`../host/update-mutation`), which is real in this suite; only the
    // controller itself is a mock, same as every other test in this file.
    const takeoverDesktopRegistrationMock = vi.fn().mockResolvedValue({
      kind: "cli-host-stopped",
      cooperativeStop: "stopped",
    });
    mocks.createServiceControllerMock.mockReturnValue({
      install: vi.fn().mockResolvedValue(undefined),
      takeoverDesktopRegistration: takeoverDesktopRegistrationMock,
      hostStartAdoptionLabel: vi.fn(async (label) => label.id),
    });
    mocks.runSignInPreflightMock.mockResolvedValue(signedInPreflight());
    mocks.maybeProvisionCredentialMock.mockResolvedValue(null);

    const command = buildServiceInstallCommand(baseArgs({ takeover: true }));
    const result = await command(fakeCtx());

    expect(takeoverDesktopRegistrationMock).toHaveBeenCalledTimes(1);
    expect(result.human ?? "").toContain(
      "the host already running under this label stood down cooperatively before the reload",
    );
    expect(result.data).toMatchObject({
      takeover: { kind: "cli-host-stopped", cooperativeStop: "stopped" },
    });
  });

  it("--takeover surfaces a cli-host-stopped/no-host outcome (no Desktop agent, and the CLI-label job was loaded with no running host) in both the human line and the JSON payload", async () => {
    // `standDownLiveCliLabelHost` (macos.ts) resolves this kind when the
    // CLI label is loaded as `cli-or-other` with `pid === null` - a clean
    // prior exit or the throttle window before a respawn - so it is
    // unloaded outright rather than asked to stand down.
    const takeoverDesktopRegistrationMock = vi.fn().mockResolvedValue({
      kind: "cli-host-stopped",
      cooperativeStop: "no-host",
    });
    mocks.createServiceControllerMock.mockReturnValue({
      install: vi.fn().mockResolvedValue(undefined),
      takeoverDesktopRegistration: takeoverDesktopRegistrationMock,
      hostStartAdoptionLabel: vi.fn(async (label) => label.id),
    });
    mocks.runSignInPreflightMock.mockResolvedValue(signedInPreflight());
    mocks.maybeProvisionCredentialMock.mockResolvedValue(null);

    const command = buildServiceInstallCommand(baseArgs({ takeover: true }));
    const result = await command(fakeCtx());

    expect(takeoverDesktopRegistrationMock).toHaveBeenCalledTimes(1);
    expect(result.human ?? "").toContain(
      "the job already loaded under this label had no host running and was unloaded before the reload",
    );
    expect(result.data).toMatchObject({
      takeover: { kind: "cli-host-stopped", cooperativeStop: "no-host" },
    });
  });

  it("refuses a down-only takeover when a host publishes after admission", async () => {
    const { hostPidMetadataPath } = await import("../../store/paths");
    const { assertStopTarget } = await import("../../service/stop-target");
    const install = vi.fn();
    const takeoverDesktopRegistration = vi.fn(async () => {
      const pidFile = hostPidMetadataPath("production");
      mkdirSync(dirname(pidFile), { recursive: true });
      writeFileSync(
        pidFile,
        JSON.stringify({
          pid: process.pid,
          hostId: "local",
          version: "1.0.0",
          websocketUrl: "ws://127.0.0.1:54321/rpc",
          startedAt: new Date().toISOString(),
        }),
      );
      await assertStopTarget();
      return { kind: "no-desktop-registration" };
    });
    mocks.createServiceControllerMock.mockReturnValue({
      takeoverDesktopRegistration,
      install,
      hostStartAdoptionLabel: vi.fn(async (label) => label.id),
    });
    const command = buildServiceInstallCommand(
      baseArgs({ takeover: true, expectedHost: "down" }),
    );
    await expect(command(fakeCtx())).rejects.toMatchObject({
      code: "E_HOST_RESTART_TARGET_CHANGED",
    });
    expect(takeoverDesktopRegistration).toHaveBeenCalledOnce();
    expect(install).not.toHaveBeenCalled();
  });
});
