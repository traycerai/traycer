import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApplyHostOutcome } from "../../installer/apply";

await vi.hoisted(async () => {
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

// `host apply`'s success contract: exit 0 means the staged bytes COMMITTED,
// not that the host is running them. `activation` reports what happened to
// the service afterwards, without ever claiming health - see the naming note
// on `activationOf` in `../host-apply.ts`.

const mocks = vi.hoisted(() => ({
  outcome: null as ApplyHostOutcome | null,
  refusal: null as Error | null,
  desktopHandoffFailure: null as string | null,
  applyHostCalls: 0,
  readHostHeldVersionMock: vi.fn(),
  readHostInstallRecordMock: vi.fn(),
  isVersionYankedMock: vi.fn(),
  createRegistryYankLookupMock: vi.fn(),
  credentialProvisionMock: vi.fn(),
  lockEvents: [] as string[],
}));
const ORIGINAL_PLATFORM = Object.getOwnPropertyDescriptor(process, "platform");
const DESKTOP_STAGE_FINGERPRINT = "a".repeat(64);

vi.mock("../../host/install-auth", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/install-auth")>();
  return {
    ...actual,
    maybeProvisionCredential: (
      ...args: Parameters<typeof actual.maybeProvisionCredential>
    ) => {
      mocks.lockEvents.push("credential-probe");
      return mocks.credentialProvisionMock(...args);
    },
  };
});

vi.mock("../../installer/apply", () => ({
  applyHost: async (options: { readonly onWillDisruptHost: () => void }) => {
    mocks.applyHostCalls += 1;
    if (mocks.refusal !== null) throw mocks.refusal;
    options.onWillDisruptHost();
    if (mocks.outcome === null) throw new Error("test outcome not set");
    return mocks.outcome;
  },
}));

vi.mock("../../host/desktop-activation-handoff", () => ({
  submitDesktopActivationHandoff: async () => {
    if (mocks.desktopHandoffFailure !== null) {
      throw new Error(mocks.desktopHandoffFailure);
    }
    return { outcome: "unsupported" };
  },
}));

vi.mock("../../store/cli-lock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/cli-lock")>();
  return {
    ...actual,
    withCliLock: async <T>(
      _opts: unknown,
      fn: () => Promise<T>,
    ): Promise<T> => {
      mocks.lockEvents.push("lock-enter");
      try {
        return await fn();
      } finally {
        mocks.lockEvents.push("lock-exit");
      }
    },
  };
});

// Finding 3 (cold review): the `respectHold` gate reads the held/installed
// versions itself, under the CLI mutation lock - mocked directly here rather
// than through a real-fs fixture, since this suite is about the COMMAND's
// wiring of that check, not the readers' own tolerance (that's
// `held-host-version.test.ts`).
vi.mock("@traycer/protocol/config/installation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@traycer/protocol/config/installation")
    >();
  return {
    ...actual,
    readHostHeldVersion: (
      ...callArgs: Parameters<typeof mocks.readHostHeldVersionMock>
    ) => mocks.readHostHeldVersionMock(...callArgs),
  };
});

vi.mock("../../manifest/host-install", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../manifest/host-install")>();
  return {
    ...actual,
    readHostInstallRecord: (
      ...callArgs: Parameters<typeof mocks.readHostInstallRecordMock>
    ) => mocks.readHostInstallRecordMock(...callArgs),
  };
});

// Void-if-yanked check (CodeRabbit follow-up): the `respectHold` gate consults
// this lookup only once it has already matched the held instance, so the
// factory must be controllable here rather than reaching the real network -
// mirrors the pattern in `host/__tests__/provision.test.ts`.
vi.mock("../../registry/client", () => ({
  createRegistryYankLookup: (
    ...callArgs: Parameters<typeof mocks.createRegistryYankLookupMock>
  ) => {
    mocks.createRegistryYankLookupMock(...callArgs);
    return { isVersionYanked: mocks.isVersionYankedMock };
  },
}));

import {
  acquireUpdateAttemptLock,
  readHostUpdateLastAttempt,
} from "@traycer-clients/shared/host-update";
import { mkdir, rm } from "node:fs/promises";
import { buildHostApplyCommand } from "../host-apply";
import { CLI_ERROR_CODES, cliError } from "../../runner/errors";
import { hostHomeDir } from "../../store/paths";
import type { CommandContext } from "../../runner/runner";
import type { HostInstallRecord } from "../../manifest/host-install";

function record(version: string, installId: string): HostInstallRecord {
  return {
    installId,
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

function fakeCtx(): CommandContext {
  return {
    runtime: {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive: true,
      environment: "production",
      logger: {
        debug: () => undefined,
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
      },
    },
    output: {
      progress: () => undefined,
      human: () => undefined,
      humanRequired: () => undefined,
      emitResult: () => undefined,
      emitError: () => undefined,
    },
    progress: () => undefined,
  };
}

function runApply(
  outcome: ApplyHostOutcome,
  overrides: {
    readonly respectHold?: boolean;
    readonly lifecycleOrigin?: "desktop" | "terminal";
    readonly attemptAdoption?: string | null;
    readonly noService?: boolean;
    readonly desktopStagedTarget?: string;
    readonly expectedStageFingerprint?: string | null;
  },
): Promise<{
  readonly data: unknown;
  readonly human: string | null;
  readonly exitCode: number;
}> {
  mocks.outcome = outcome;
  return buildHostApplyCommand({
    force: false,
    noService: overrides.noService ?? false,
    expectedStageFingerprint: overrides.expectedStageFingerprint ?? null,
    ...(overrides.desktopStagedTarget === undefined
      ? {}
      : { desktopStagedTarget: overrides.desktopStagedTarget }),
    respectHold: overrides.respectHold ?? false,
    attemptAdoption: overrides.attemptAdoption ?? null,
    lifecycleOrigin: overrides.lifecycleOrigin ?? "terminal",
    acceptStoreFormatLoss: false,
  })(fakeCtx());
}

beforeEach(async () => {
  await rm(join(hostHomeDir("production"), "update-last-attempt.json"), {
    force: true,
  });
  mocks.refusal = null;
  mocks.desktopHandoffFailure = null;
  mocks.applyHostCalls = 0;
  mocks.readHostHeldVersionMock.mockReset().mockResolvedValue(null);
  mocks.readHostInstallRecordMock.mockReset().mockResolvedValue(null);
  mocks.createRegistryYankLookupMock.mockReset();
  // Not-yanked by default so every test outside the "respectHold - yank"
  // describe block below (which overrides this per case) reaches its
  // outcome without a real network fetch.
  mocks.isVersionYankedMock.mockReset().mockResolvedValue(false);
  mocks.lockEvents = [];
  mocks.credentialProvisionMock.mockReset().mockResolvedValue({
    kind: "active",
    minted: true,
  });
});

afterEach(() => {
  if (ORIGINAL_PLATFORM === undefined) {
    Reflect.deleteProperty(process, "platform");
  } else {
    Object.defineProperty(process, "platform", ORIGINAL_PLATFORM);
  }
});

describe("host apply - activation", () => {
  // "requested", not "converged": `runningActivated` only means the post-swap
  // start returned, and `launchctl kickstart` returns as soon as launchd
  // ACCEPTS the request - an unspawnable job answers success. Calling this
  // `converged: true` published a health claim nothing here ever checked.
  it("is 'requested' when the post-swap start was accepted - never a health claim", async () => {
    const result = await runApply(
      {
        outcome: "applied",
        record: record("1.3.0", "install-test"),
        previous: record("1.2.0", "install-test"),
        runningActivated: true,
        installGeneration: "gen-1",
        serviceLifecycle: {
          priorServiceState: "running",
          stoppedBeforeSwap: true,
          postSwapAction: "restart",
        },
        postSwapError: null,
        postSwapWarning: null,
      },
      {},
    );

    expect(result.data).toMatchObject({
      outcome: "applied",
      activation: "requested",
      credentialProvision: { kind: "active" },
    });
    expect(result.data).toHaveProperty("credentialProvision", {
      kind: "active",
    });
    expect(result.human).toContain("host authorized");
    expect(mocks.credentialProvisionMock).toHaveBeenCalledWith(
      expect.anything(),
      "start",
      null,
    );
    expect(mocks.lockEvents).toContain("lock-exit");
    expect(mocks.lockEvents.indexOf("lock-exit")).toBeLessThan(
      mocks.lockEvents.indexOf("credential-probe"),
    );
    expect(result.exitCode).toBe(0);
  });

  it("does not probe a borrowed apply while its parent owns the lifecycle attempt", async () => {
    const result = await runApply(
      {
        outcome: "applied",
        record: record("1.3.0", "install-test"),
        previous: record("1.2.0", "install-test"),
        runningActivated: true,
        installGeneration: "gen-1",
        serviceLifecycle: {
          priorServiceState: "stopped",
          stoppedBeforeSwap: true,
          postSwapAction: "restart",
        },
        postSwapError: null,
        postSwapWarning: null,
      },
      { attemptAdoption: "parent-attempt" },
    );

    expect(result.data).toMatchObject({
      activation: "requested",
      credentialProvision: null,
    });
    expect(mocks.credentialProvisionMock).not.toHaveBeenCalled();
  });

  // The whole reason this command stays exit 0: a post-swap service failure is
  // a committed apply that did not converge, and Desktop reads exactly this
  // envelope. The field - and the human line - have to say so unmistakably,
  // because the exit code cannot.
  it("is 'failed', at exit 0, when the swap committed but the service did not come back", async () => {
    const result = await runApply(
      {
        outcome: "applied",
        record: record("1.3.0", "install-test"),
        previous: record("1.2.0", "install-test"),
        runningActivated: false,
        installGeneration: "gen-1",
        serviceLifecycle: {
          priorServiceState: "running",
          stoppedBeforeSwap: true,
          postSwapAction: "restart",
        },
        postSwapError: "launchctl kickstart failed",
        postSwapWarning: null,
      },
      {},
    );

    expect(result.data).toMatchObject({
      outcome: "applied",
      activation: "failed",
    });
    expect(result.exitCode).toBe(0);
    // Reports the ACTIVATION, never liveness. "the host is NOT running" was
    // the prose making the claim `activation` had just stopped making - and it
    // can be flatly wrong, since a host nobody managed to stop keeps serving
    // the old bytes.
    expect(result.human ?? "").toContain("start/restart request failed");
    expect(result.human ?? "").toContain("liveness was not checked");
    expect(result.human ?? "").toContain("traycer host status");
    expect(result.human ?? "").toContain("traycer host doctor");
    expect(result.human ?? "").not.toContain("NOT running");
  });

  // Committed, but nothing was started: `--no-service`, or the Desktop-managed
  // macOS path whose `afterSwap` deliberately sets `postSwapAction: "none"` and
  // leaves activation to Desktop's next SMAppService register cycle. Distinct
  // from "failed" - nothing went wrong, the start simply belongs to someone
  // else - and an operator who cannot tell them apart will go looking for a
  // fault that does not exist.
  it("is 'not-attempted' when the swap committed but no start was run", async () => {
    const result = await runApply(
      {
        outcome: "applied",
        record: record("1.3.0", "install-test"),
        previous: record("1.2.0", "install-test"),
        runningActivated: false,
        installGeneration: "gen-1",
        serviceLifecycle: {
          priorServiceState: "externally-managed",
          stoppedBeforeSwap: false,
          postSwapAction: "none",
        },
        postSwapError: null,
        postSwapWarning: null,
      },
      {},
    );

    expect(result.data).toMatchObject({
      outcome: "applied",
      activation: "not-attempted",
      credentialProvision: null,
    });
    expect(mocks.credentialProvisionMock).not.toHaveBeenCalled();
    expect(result.exitCode).toBe(0);
    // Same rule: no start ran, which says nothing about what is serving. A
    // bytes-only swap under a host nobody stopped leaves that host alive.
    expect(result.human ?? "").toContain("no start was run");
    expect(result.human ?? "").toContain("traycer host status");
    expect(result.human ?? "").not.toContain("NOT running");
  });

  it("keeps the committed bytes-only apply mirror when the Desktop handoff fails", async () => {
    const applied = record("1.3.0", "install-test");
    mocks.desktopHandoffFailure = "fixture handoff stop authority failure";
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "darwin",
    });
    const result = await runApply(
      {
        outcome: "applied",
        record: applied,
        previous: record("1.2.0", "install-test"),
        runningActivated: false,
        installGeneration: "gen-1",
        serviceLifecycle: {
          priorServiceState: "externally-managed",
          stoppedBeforeSwap: false,
          postSwapAction: "none",
        },
        postSwapError: null,
        postSwapWarning: null,
      },
      {
        noService: true,
        respectHold: true,
        lifecycleOrigin: "desktop",
        desktopStagedTarget: applied.version,
        expectedStageFingerprint: DESKTOP_STAGE_FINGERPRINT,
      },
    );

    expect(result.data).toMatchObject({
      outcome: "applied",
      activation: "not-attempted",
      desktopActivationHandoff: "failed",
      desktopActivationHandoffError: "fixture handoff stop authority failure",
    });
    expect(
      await readHostUpdateLastAttempt(hostHomeDir("production")),
    ).toMatchObject({
      command: "host apply",
      initiator: "desktop",
      outcome: "applied",
      targetVersion: applied.version,
    });
    expect(mocks.credentialProvisionMock).not.toHaveBeenCalled();
  });

  // A no-op commits nothing and never probes the running host, so `failed`
  // here would report a healthy, already-running install as broken on
  // evidence the command does not have.
  it("is null for a no-op, which never probes the running host", async () => {
    const result = await runApply(
      {
        outcome: "no-op",
        installedVersion: "1.3.0",
      },
      {},
    );

    expect(result.data).toMatchObject({ outcome: "no-op", activation: null });
    expect(mocks.credentialProvisionMock).not.toHaveBeenCalled();
    expect(result.exitCode).toBe(0);
  });

  it("is null for a stage-fingerprint mismatch, which commits nothing", async () => {
    const result = await runApply(
      {
        outcome: "stage-fingerprint-mismatch",
        installedVersion: "1.3.0",
        expectedStageFingerprint: "expected",
        actualStageFingerprint: "actual",
      },
      {},
    );

    expect(result.data).toMatchObject({
      outcome: "stage-fingerprint-mismatch",
      activation: null,
    });
    expect(mocks.credentialProvisionMock).not.toHaveBeenCalled();
  });
});

// Finding 3 (cold review): the authoritative `respectHold` check made HERE,
// under the CLI mutation lock, rather than trusting the desktop's earlier
// preflight - a terminal downgrade that set the hold while a launch apply
// was staging is serialized behind this same lock, so the read below always
// reflects the freshest committed state. installId-bound: the gate matches
// on the install INSTANCE, not the version string, so a reinstall of the
// same version (a fresh `installId`) is never mistaken for the held one.
describe("host apply - respectHold", () => {
  it("respectHold:true + installed.installId===held.installId short-circuits to a no-op without ever calling applyHost", async () => {
    mocks.readHostHeldVersionMock.mockResolvedValue({
      version: "1.2.0",
      installId: "install-held",
    });
    mocks.readHostInstallRecordMock.mockResolvedValue(
      record("1.2.0", "install-held"),
    );

    const result = await runApply(
      { outcome: "no-op", installedVersion: "1.2.0" },
      { respectHold: true },
    );

    expect(result.data).toMatchObject({
      outcome: "no-op",
      installedVersion: "1.2.0",
    });
    expect(mocks.applyHostCalls).toBe(0);
    expect(mocks.credentialProvisionMock).not.toHaveBeenCalled();
    expect(mocks.isVersionYankedMock).toHaveBeenCalledWith("1.2.0");
  });

  it("respectHold:true + installed.installId===held.installId but the held version has since been yanked applies normally", async () => {
    mocks.readHostHeldVersionMock.mockResolvedValue({
      version: "1.2.0",
      installId: "install-held",
    });
    mocks.readHostInstallRecordMock.mockResolvedValue(
      record("1.2.0", "install-held"),
    );
    mocks.isVersionYankedMock.mockResolvedValue(true);

    const result = await runApply(
      {
        outcome: "applied",
        record: record("1.3.0", "install-test"),
        previous: record("1.2.0", "install-test"),
        runningActivated: true,
        installGeneration: "gen-1",
        serviceLifecycle: {
          priorServiceState: "running",
          stoppedBeforeSwap: true,
          postSwapAction: "restart",
        },
        postSwapError: null,
        postSwapWarning: null,
      },
      { respectHold: true },
    );

    expect(result.data).toMatchObject({ outcome: "applied" });
    expect(mocks.applyHostCalls).toBe(1);
    expect(mocks.isVersionYankedMock).toHaveBeenCalledWith("1.2.0");
  });

  it("respectHold:true + same version but a DIFFERENT installId (a reinstall of the held version) applies normally", async () => {
    mocks.readHostHeldVersionMock.mockResolvedValue({
      version: "1.2.0",
      installId: "install-held",
    });
    mocks.readHostInstallRecordMock.mockResolvedValue(
      record("1.2.0", "install-fresh"),
    );

    const result = await runApply(
      {
        outcome: "applied",
        record: record("1.3.0", "install-test"),
        previous: record("1.2.0", "install-test"),
        runningActivated: true,
        installGeneration: "gen-1",
        serviceLifecycle: {
          priorServiceState: "running",
          stoppedBeforeSwap: true,
          postSwapAction: "restart",
        },
        postSwapError: null,
        postSwapWarning: null,
      },
      { respectHold: true },
    );

    expect(result.data).toMatchObject({ outcome: "applied" });
    expect(mocks.applyHostCalls).toBe(1);
  });

  it("respectHold:true + installed!==held (different version and installId) applies normally", async () => {
    mocks.readHostHeldVersionMock.mockResolvedValue({
      version: "1.0.0",
      installId: "install-old",
    });
    mocks.readHostInstallRecordMock.mockResolvedValue(
      record("1.2.0", "install-current"),
    );

    const result = await runApply(
      {
        outcome: "applied",
        record: record("1.3.0", "install-test"),
        previous: record("1.2.0", "install-test"),
        runningActivated: true,
        installGeneration: "gen-1",
        serviceLifecycle: {
          priorServiceState: "running",
          stoppedBeforeSwap: true,
          postSwapAction: "restart",
        },
        postSwapError: null,
        postSwapWarning: null,
      },
      { respectHold: true },
    );

    expect(result.data).toMatchObject({ outcome: "applied" });
    expect(mocks.applyHostCalls).toBe(1);
  });

  it("respectHold:true + nothing held applies normally (never reads the install record)", async () => {
    mocks.readHostHeldVersionMock.mockResolvedValue(null);

    const result = await runApply(
      {
        outcome: "applied",
        record: record("1.3.0", "install-test"),
        previous: record("1.2.0", "install-test"),
        runningActivated: true,
        installGeneration: "gen-1",
        serviceLifecycle: {
          priorServiceState: "running",
          stoppedBeforeSwap: true,
          postSwapAction: "restart",
        },
        postSwapError: null,
        postSwapWarning: null,
      },
      { respectHold: true },
    );

    expect(result.data).toMatchObject({ outcome: "applied" });
    expect(mocks.applyHostCalls).toBe(1);
    expect(mocks.readHostInstallRecordMock).not.toHaveBeenCalled();
  });

  it("respectHold:false applies normally even though the installed version is held (explicit apply always wins)", async () => {
    mocks.readHostHeldVersionMock.mockResolvedValue({
      version: "1.2.0",
      installId: "install-held",
    });
    mocks.readHostInstallRecordMock.mockResolvedValue(
      record("1.2.0", "install-held"),
    );

    const result = await runApply(
      {
        outcome: "applied",
        record: record("1.3.0", "install-test"),
        previous: record("1.2.0", "install-test"),
        runningActivated: true,
        installGeneration: "gen-1",
        serviceLifecycle: {
          priorServiceState: "running",
          stoppedBeforeSwap: true,
          postSwapAction: "restart",
        },
        postSwapError: null,
        postSwapWarning: null,
      },
      { respectHold: false },
    );

    expect(result.data).toMatchObject({ outcome: "applied" });
    expect(mocks.applyHostCalls).toBe(1);
    // `respectHold: false` never consults the hold at all - not even to read it.
    expect(mocks.readHostHeldVersionMock).not.toHaveBeenCalled();
    // Nor the yank lookup, which only matters once a hold is being consulted.
    expect(mocks.createRegistryYankLookupMock).not.toHaveBeenCalled();
  });

  // Final hold model: an apply never writes the hold record at all - it is
  // always a FORWARD move (the stage is only ever newer than the install),
  // which the write-once/no-delete design treats as inert purely via the
  // consulting gate (`held !== installed`) once the install moves forward.
  // There is nothing to clear, so `respectHold` above is this command's
  // ONLY hold interaction; no test here asserts a write/clear side effect.
});

describe("host apply - the last-attempt record", () => {
  const home = (): string => hostHomeDir("production");
  const last = () => readHostUpdateLastAttempt(home());
  const applied = (
    runningActivated: boolean,
    postSwapError: string | null,
  ): ApplyHostOutcome => ({
    outcome: "applied",
    record: record("1.3.0", "install-test"),
    previous: record("1.2.0", "install-test"),
    runningActivated,
    installGeneration: "gen-1",
    serviceLifecycle: null,
    postSwapError,
    postSwapWarning: null,
  });

  it("the app's apply with its start accepted is applied: nothing has seen the host yet", async () => {
    await runApply(applied(true, null), { lifecycleOrigin: "desktop" });
    expect(await last()).toEqual({
      command: "host apply",
      initiator: "desktop",
      outcome: "applied",
      targetVersion: "1.3.0",
      attemptId: null,
      code: null,
      message: null,
      recordedAt: expect.any(String),
    });
  });

  it("a person's apply is theirs", async () => {
    await runApply(applied(false, null), {});
    expect(await last()).toMatchObject({
      initiator: "manual",
      outcome: "applied",
    });
  });

  it("a start that failed after the swap is failed", async () => {
    await runApply(applied(false, "the service would not start"), {});
    expect(await last()).toMatchObject({
      outcome: "failed",
      targetVersion: "1.3.0",
      message: "the service would not start",
    });
  });

  it("a no-op names the installed version", async () => {
    await runApply({ outcome: "no-op", installedVersion: "1.2.0" }, {});
    expect(await last()).toMatchObject({
      outcome: "no-op",
      targetVersion: "1.2.0",
    });
  });

  it("a stage that changed is refused, in words", async () => {
    await runApply(
      {
        outcome: "stage-fingerprint-mismatch",
        installedVersion: "1.2.0",
        expectedStageFingerprint: "a",
        actualStageFingerprint: "b",
      },
      {},
    );
    const attempt = await last();
    expect(attempt).toMatchObject({
      outcome: "refused",
      code: "stage-fingerprint-mismatch",
    });
    expect(attempt?.message).not.toBe("stage-fingerprint-mismatch");
  });

  it("an apply that lost the lock is refused", async () => {
    await mkdir(home(), { recursive: true });
    const held = await acquireUpdateAttemptLock({
      hostHomeDir: home(),
      reason: "host-update",
      waitMs: 0,
      pollIntervalMs: 25,
    });
    if (held.kind !== "acquired") throw new Error("the lock was not free");
    try {
      await expect(runApply(applied(true, null), {})).rejects.toMatchObject({
        code: CLI_ERROR_CODES.CLI_LOCK_BUSY,
      });
    } finally {
      await held.handle.release();
    }
    expect(await last()).toMatchObject({
      outcome: "refused",
      code: CLI_ERROR_CODES.CLI_LOCK_BUSY,
    });
    expect(mocks.applyHostCalls).toBe(0);
  });

  it("a busy host is waiting, not failed", async () => {
    mocks.refusal = cliError({
      code: CLI_ERROR_CODES.HOST_BUSY,
      message: "the host is busy",
      details: null,
      exitCode: 1,
    });
    await expect(runApply(applied(true, null), {})).rejects.toBe(mocks.refusal);
    expect(await last()).toMatchObject({
      outcome: "parked",
      code: CLI_ERROR_CODES.HOST_BUSY,
    });
  });

  it("a refusal under the lock that changed nothing did not run", async () => {
    mocks.refusal = cliError({
      code: CLI_ERROR_CODES.HOST_NOT_INSTALLED,
      message: "no host installed",
      details: null,
      exitCode: 1,
    });
    await expect(runApply(applied(true, null), {})).rejects.toBe(mocks.refusal);
    expect(await last()).toMatchObject({ outcome: "refused" });
  });

  it("records the desktop-staged target version when apply refuses with E_HOST_UPDATE_UNCHECKED", async () => {
    mocks.refusal = cliError({
      code: CLI_ERROR_CODES.HOST_UPDATE_UNCHECKED,
      message:
        "The update wasn't installed: its signature could not be checked now. Try again later.",
      details: null,
      exitCode: 1,
    });
    await expect(
      buildHostApplyCommand({
        force: false,
        noService: false,
        expectedStageFingerprint: "fp-700",
        desktopStagedTarget: "2.0.0-staging.700.gec40a57",
        respectHold: true,
        attemptAdoption: null,
        lifecycleOrigin: "desktop",
        acceptStoreFormatLoss: false,
      })(fakeCtx()),
    ).rejects.toBe(mocks.refusal);
    expect(await last()).toMatchObject({
      command: "host apply",
      initiator: "desktop",
      outcome: "refused",
      targetVersion: "2.0.0-staging.700.gec40a57",
      code: CLI_ERROR_CODES.HOST_UPDATE_UNCHECKED,
    });
  });

  it("an apply that throws once it has touched the host is failed", async () => {
    mocks.outcome = null;
    await expect(
      buildHostApplyCommand({
        force: false,
        noService: false,
        expectedStageFingerprint: null,
        respectHold: false,
        attemptAdoption: null,
        lifecycleOrigin: "desktop",
        acceptStoreFormatLoss: false,
      })(fakeCtx()),
    ).rejects.toThrow("test outcome not set");
    expect(await last()).toMatchObject({
      initiator: "desktop",
      outcome: "failed",
      targetVersion: null,
      message: "test outcome not set",
    });
  });
});
