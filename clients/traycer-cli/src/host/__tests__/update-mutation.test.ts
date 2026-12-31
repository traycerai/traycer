import { rmSync } from "node:fs";
import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os"; // home-use homedir read verify mocked home
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  acquireUpdateAttemptLock,
  commitAttemptMutation,
  readUpdateAttemptRecord,
  updateAttemptLockPath,
  updateAttemptRecordPath,
  withLifecycleTeardownContender,
  withUpdateContender,
  type UpdateMutationCapability,
} from "@traycer-clients/shared/host-update";

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

// HOME is redirected to a private temp dir BEFORE anything reads it: this
// file's own `store/paths` mock below only replaces `hostHomeDir` - it is
// NOT isolation on its own, because `createCliLogger` (through
// `store/paths.ts`'s `cliLogPath`) and the protocol path helpers still
// resolve `homedir()` for real. `node:os.homedir()` itself must be
// redirected first.
const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const { mkdtempSync: makeTempDir } = await import("node:fs");
  const { join: joinPath } = await import("node:path");
  if (osHome.current === "") {
    osHome.current = makeTempDir(
      joinPath(actual.tmpdir(), "traycer-update-mutation-test-home-"),
    );
  }
  return { ...actual, homedir: () => osHome.current };
});

const supervisorOpenGap = vi.hoisted(() => ({
  path: null as string | null,
  step: null as (() => Promise<void>) | null,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      try {
        return await actual.open(...args);
      } catch (error) {
        if (
          String(args[0]) === supervisorOpenGap.path &&
          (error as NodeJS.ErrnoException).code === "ENOENT"
        ) {
          const step = supervisorOpenGap.step;
          supervisorOpenGap.path = null;
          supervisorOpenGap.step = null;
          await step?.();
        }
        throw error;
      }
    },
  };
});

beforeAll(async () => {
  expect(osHome.current).not.toBe("");
  expect(homedir()).toBe(osHome.current); // home-use homedir read verify mocked home
  const paths =
    await vi.importActual<typeof import("../../store/paths")>(
      "../../store/paths",
    );
  expect(paths.hostHomeDir("production").startsWith(osHome.current)).toBe(true);
  expect(paths.cliLogPath("production").startsWith(osHome.current)).toBe(true);
});

afterAll(() => {
  rmSync(osHome.current, { recursive: true, force: true });
});

const homeRef = vi.hoisted(() => ({ current: "" }));
const commitMock = vi.hoisted(() => ({
  invoke: vi.fn(),
}));
const adoptionMock = vi.hoisted(() => ({
  publish: vi.fn(),
}));
vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return {
    ...actual,
    hostHomeDir: () => homeRef.current,
    hostPidMetadataPath: () => join(homeRef.current, "pid.json"),
  };
});
vi.mock("../../installer/apply", () => ({
  applyHost: vi.fn(),
}));
vi.mock("../../installer/install", () => ({
  commitHostInstallSource: (options: unknown) => commitMock.invoke(options),
}));
const busyMock = vi.hoisted(() => ({
  assertIdle: vi.fn(),
}));
vi.mock("../busy-check", () => ({
  assertHostIdleForStop: busyMock.assertIdle,
}));
vi.mock("../host-start-adoption", () => ({
  publishHostStartAdoption: adoptionMock.publish,
}));

import {
  installHostServiceWithAttempt,
  commitHostInstallSourceWithAttempt,
  refreshHostServiceDefinitionWithAttempt,
  stopHostForRestartWithAttempt,
  stopHostServiceWithAttempt,
  withParkPreservingServiceTeardown,
} from "../update-mutation";
import {
  writeParkedAttempt,
  writeSupervisorFixture,
} from "./fixtures/parked-attempt-and-supervisor";
import { supervisorRecordPath } from "@traycer/protocol/config/supervisor-record";
import type { ServiceDefinitionRefresh } from "../../service/service-definition";
import { withCliUpdateExecutionSegment } from "../update-contender";
import type { InstallServiceOptions, ServiceController } from "../../service";
import type {
  CommitHostInstallSourceOptions,
  StagedHostInstallSource,
} from "../../installer/install";
import { CLI_ERROR_CODES, cliError } from "../../runner/errors";
import { ungatedStoreFormatFloorEvidence } from "../store-format-floor";
import { atServiceSpawnEdge } from "../../service/spawn-edge";
import { verifyServiceMutationAuthority } from "../../service/mutation-authority";

const roots: string[] = [];

async function freshHome(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "cli-update-mutation-test-"));
  roots.push(root);
  return join(root, "host-home");
}

const contenderOptions = {
  environment: "production" as const,
  reason: "mutation-capability-test",
  waitMs: 0,
  pollIntervalMs: 10,
  admission: "service-maintenance" as const,
};

const serviceOptions: InstallServiceOptions = {
  windowsBootRunLevel: null,
  label: {
    id: "ai.traycer.host",
    displayName: "Traycer Host",
    environment: "production",
    devSlot: null,
  },
  cli: { command: "traycer", args: [] },
  enableLinger: true,
};

const stagedSource: StagedHostInstallSource = {
  stagingDir: "/tmp/staging",
  archivePath: "/tmp/staging/archive.tar.gz",
  archiveIsTemporary: true,
  acquiredFromLocalSource: false,
  executablePath: "/tmp/staging/traycer-host",
  executableSha256: "c".repeat(64),
  version: "2.0.0",
  runtimeVersion: null,
  source: { kind: "registry", value: "2.0.0" },
  archiveSha256: "a".repeat(64),
  signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
  signatureKeyId: "test-key",
  sizeBytes: 1,
  targetRegistryEntry: null,
};

afterEach(async () => {
  homeRef.current = "";
  supervisorOpenGap.path = null;
  supervisorOpenGap.step = null;
  adoptionMock.publish.mockReset();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("CLI capability-consuming mutation facades", () => {
  it("publishes the Desktop-owned agent label at the controller's spawn edge, not before the call", async () => {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;
    const events: string[] = [];
    const lease = {
      waitForSpawn: vi.fn(async () => undefined),
      cancel: vi.fn(async () => undefined),
    };
    adoptionMock.publish.mockImplementation(
      async (_capability, _options, serviceLabel: string) => {
        events.push(`publish:${serviceLabel}`);
        return lease;
      },
    );
    // Models the real controller: entry into the call happens BEFORE the
    // spawn edge, which is the whole distinction this test exists to pin.
    // Publish-before-the-call (the old arrangement) and publish-at-the-edge
    // (the new one) both yield `label -> publish -> install` if the fake
    // only records entry and exit - the "controller-entered" marker is what
    // separates them: it can only land ahead of "publish" when the edge, not
    // the call itself, is what triggers the publication.
    const install = vi.fn(async () => {
      events.push("controller-entered");
      await atServiceSpawnEdge();
      events.push("install");
    });
    const hostStartAdoptionLabel = vi.fn(async () => {
      events.push("label");
      return "ai.traycer.host.agent";
    });

    const outcome = await withUpdateContender(
      {
        hostHomeDir,
        reason: contenderOptions.reason,
        waitMs: 0,
        pollIntervalMs: 10,
        admission: contenderOptions.admission,
      },
      async (capability) => {
        await installHostServiceWithAttempt(
          capability,
          contenderOptions,
          "desktop",
          { install, hostStartAdoptionLabel },
          serviceOptions,
        );
        return "installed";
      },
    );

    expect(outcome).toEqual({ kind: "ran", result: "installed" });
    expect(adoptionMock.publish).toHaveBeenCalledWith(
      expect.anything(),
      contenderOptions,
      "ai.traycer.host.agent",
      "desktop",
    );
    expect(events).toEqual([
      "label",
      "controller-entered",
      "publish:ai.traycer.host.agent",
      "install",
    ]);
    expect(lease.waitForSpawn).toHaveBeenCalledTimes(1);
    expect(lease.cancel).toHaveBeenCalledTimes(1);
  });

  it("a controller call that throws before reaching any spawn edge never publishes, waits, or cancels", async () => {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;
    const lease = {
      waitForSpawn: vi.fn(async () => undefined),
      cancel: vi.fn(async () => undefined),
    };
    adoptionMock.publish.mockResolvedValue(lease);
    const preEdgeError = new Error("ownership probe failed before any edge");
    const install = vi.fn(async () => {
      // No `atServiceSpawnEdge()` call at all - models a controller that
      // fails during its pre-edge work (an ownership probe, a Desktop
      // stand-down) and never reaches the point where a grant would matter.
      throw preEdgeError;
    });
    const hostStartAdoptionLabel = vi.fn(
      async (label: { id: string }) => label.id,
    );

    await expect(
      withUpdateContender(
        {
          hostHomeDir,
          reason: contenderOptions.reason,
          waitMs: 0,
          pollIntervalMs: 10,
          admission: contenderOptions.admission,
        },
        async (capability) =>
          installHostServiceWithAttempt(
            capability,
            contenderOptions,
            "desktop",
            { install, hostStartAdoptionLabel },
            serviceOptions,
          ),
      ),
    ).rejects.toBe(preEdgeError);

    expect(adoptionMock.publish).not.toHaveBeenCalled();
    expect(lease.waitForSpawn).not.toHaveBeenCalled();
    expect(lease.cancel).not.toHaveBeenCalled();
  });

  // Change 7 (fixup ticket): the adoption cleanup used to `await
  // adoption.cancel()` bare in `runWithHostStartAdoption`'s `finally` - a
  // rejecting cancel() would then replace whatever the actuator itself
  // threw or returned. It is now `.catch(() => undefined)`, so a lease
  // that fails to cancel must never mask the primary outcome.
  it("does not let a rejecting adoption cancel() mask the primary outcome", async () => {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;
    const lease = {
      waitForSpawn: vi.fn(async () => undefined),
      cancel: vi.fn(async () => {
        throw new Error("cancel transport failed");
      }),
    };
    adoptionMock.publish.mockResolvedValue(lease);
    const install = vi.fn(async () => {
      await atServiceSpawnEdge();
    });
    const hostStartAdoptionLabel = vi.fn(
      async (label: { id: string }) => label.id,
    );

    const outcome = await withUpdateContender(
      {
        hostHomeDir,
        reason: contenderOptions.reason,
        waitMs: 0,
        pollIntervalMs: 10,
        admission: contenderOptions.admission,
      },
      async (capability) => {
        await installHostServiceWithAttempt(
          capability,
          contenderOptions,
          "desktop",
          { install, hostStartAdoptionLabel },
          serviceOptions,
        );
        return "installed";
      },
    );

    expect(outcome).toEqual({ kind: "ran", result: "installed" });
    expect(lease.cancel).toHaveBeenCalledTimes(1);
  });

  it("waits for the adoption lease before rethrowing a committed-registration error", async () => {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;
    const lease = {
      waitForSpawn: vi.fn(async () => undefined),
      cancel: vi.fn(async () => undefined),
    };
    adoptionMock.publish.mockResolvedValue(lease);
    const committedError = cliError({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message: "registered, but the record could not be committed",
      details: {
        label: "ai.traycer.host",
        phase: "commit",
        registrationCommitted: true,
      },
      exitCode: 1,
    });
    const install = vi.fn(async () => {
      // The lease is only published once the actuator reaches its spawn
      // edge, so the edge has to be reached before the record-step failure
      // that follows it.
      await atServiceSpawnEdge();
      throw committedError;
    });
    const hostStartAdoptionLabel = vi.fn(
      async (label: { id: string }) => label.id,
    );

    await expect(
      withUpdateContender(
        {
          hostHomeDir,
          reason: contenderOptions.reason,
          waitMs: 0,
          pollIntervalMs: 10,
          admission: contenderOptions.admission,
        },
        async (capability) =>
          installHostServiceWithAttempt(
            capability,
            contenderOptions,
            "desktop",
            { install, hostStartAdoptionLabel },
            serviceOptions,
          ),
      ),
    ).rejects.toBe(committedError);

    expect(lease.waitForSpawn).toHaveBeenCalledTimes(1);
    expect(lease.cancel).toHaveBeenCalledTimes(1);
    // waitForSpawn must be awaited before cancel() runs.
    expect(lease.waitForSpawn.mock.invocationCallOrder[0]).toBeLessThan(
      lease.cancel.mock.invocationCallOrder[0] ?? Infinity,
    );
  });

  it("does not wait for the adoption lease on an ordinary actuator error", async () => {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;
    const lease = {
      waitForSpawn: vi.fn(async () => undefined),
      cancel: vi.fn(async () => undefined),
    };
    adoptionMock.publish.mockResolvedValue(lease);
    const osError = new Error("os-failed");
    const install = vi.fn(async () => {
      // The edge is reached (the lease is published) before the OS actuator
      // itself fails, ordinarily, with no registration commit involved.
      await atServiceSpawnEdge();
      throw osError;
    });
    const hostStartAdoptionLabel = vi.fn(
      async (label: { id: string }) => label.id,
    );

    await expect(
      withUpdateContender(
        {
          hostHomeDir,
          reason: contenderOptions.reason,
          waitMs: 0,
          pollIntervalMs: 10,
          admission: contenderOptions.admission,
        },
        async (capability) =>
          installHostServiceWithAttempt(
            capability,
            contenderOptions,
            "desktop",
            { install, hostStartAdoptionLabel },
            serviceOptions,
          ),
      ),
    ).rejects.toBe(osError);

    expect(lease.waitForSpawn).not.toHaveBeenCalled();
    expect(lease.cancel).toHaveBeenCalledTimes(1);
  });

  it("still propagates the original committed-registration error when the honoured wait itself rejects", async () => {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;
    const lease = {
      waitForSpawn: vi.fn(async () => {
        throw new Error("spawn wait transport failed");
      }),
      cancel: vi.fn(async () => undefined),
    };
    adoptionMock.publish.mockResolvedValue(lease);
    const committedError = cliError({
      code: CLI_ERROR_CODES.SERVICE_INSTALL_FAILED,
      message: "registered, but the lifecycle generation could not be written",
      details: {
        label: "ai.traycer.host",
        phase: "lifecycle",
        registrationCommitted: true,
      },
      exitCode: 1,
    });
    const install = vi.fn(async () => {
      await atServiceSpawnEdge();
      throw committedError;
    });
    const hostStartAdoptionLabel = vi.fn(
      async (label: { id: string }) => label.id,
    );

    await expect(
      withUpdateContender(
        {
          hostHomeDir,
          reason: contenderOptions.reason,
          waitMs: 0,
          pollIntervalMs: 10,
          admission: contenderOptions.admission,
        },
        async (capability) =>
          installHostServiceWithAttempt(
            capability,
            contenderOptions,
            "desktop",
            { install, hostStartAdoptionLabel },
            serviceOptions,
          ),
      ),
    ).rejects.toBe(committedError);

    expect(lease.waitForSpawn).toHaveBeenCalledTimes(1);
    expect(lease.cancel).toHaveBeenCalledTimes(1);
  });

  it("reject a forged capability before invoking the service actuator", async () => {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;
    const install = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const forged = { hostHomeDir } as UpdateMutationCapability;

    await expect(
      installHostServiceWithAttempt(
        forged,
        contenderOptions,
        "desktop",
        { install, hostStartAdoptionLabel: async (label) => label.id },
        serviceOptions,
      ),
    ).rejects.toMatchObject({ code: "E_CLI_LOCK_BUSY" });
    expect(install).not.toHaveBeenCalled();
  });

  it("rejects released and lost capabilities before invoking the service actuator", async () => {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;
    const install = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    let released: UpdateMutationCapability | null = null;
    const acquired = await withUpdateContender(
      {
        hostHomeDir,
        reason: contenderOptions.reason,
        waitMs: 0,
        pollIntervalMs: 10,
        admission: contenderOptions.admission,
      },
      async (capability) => {
        released = capability;
        return "ok";
      },
    );
    expect(acquired).toEqual({ kind: "ran", result: "ok" });
    if (released === null) throw new Error("missing released capability");
    await expect(
      installHostServiceWithAttempt(
        released,
        contenderOptions,
        "desktop",
        { install, hostStartAdoptionLabel: async (label) => label.id },
        serviceOptions,
      ),
    ).rejects.toMatchObject({ code: "E_CLI_LOCK_BUSY" });
    expect(install).not.toHaveBeenCalled();

    const lostOutcome = await withUpdateContender(
      {
        hostHomeDir,
        reason: contenderOptions.reason,
        waitMs: 0,
        pollIntervalMs: 10,
        admission: contenderOptions.admission,
      },
      async (capability) => {
        await unlink(updateAttemptLockPath(hostHomeDir));
        await expect(
          installHostServiceWithAttempt(
            capability,
            contenderOptions,
            "desktop",
            { install, hostStartAdoptionLabel: async (label) => label.id },
            serviceOptions,
          ),
        ).rejects.toMatchObject({ code: "E_CLI_LOCK_BUSY" });
        return "must-not-report-ran";
      },
    );
    expect(lostOutcome).toMatchObject({
      kind: "lock-not-live",
      verdict: { kind: "lost" },
    });
    expect(install).not.toHaveBeenCalled();
  });

  it("passes a live verifier into the install lifecycle and stops before its raw actuator after loss", async () => {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;
    let rawActuatorRan = false;
    commitMock.invoke.mockImplementation(
      async (options: CommitHostInstallSourceOptions) => {
        await unlink(updateAttemptLockPath(hostHomeDir));
        await options.verifyMutationCapability?.();
        rawActuatorRan = true;
        throw new Error("raw actuator should not be reached");
      },
    );

    const outcome = await withUpdateContender(
      {
        hostHomeDir,
        reason: contenderOptions.reason,
        waitMs: 0,
        pollIntervalMs: 10,
        admission: contenderOptions.admission,
      },
      async (capability) => {
        await expect(
          commitHostInstallSourceWithAttempt(
            capability,
            contenderOptions,
            "desktop",
            {
              freshWindowsSlot: false,
              environment: "production",
              staged: stagedSource,
              onProgress: () => undefined,
              lifecycle: null,
              onWillSwap: null,
              storeFormatFloor: ungatedStoreFormatFloorEvidence(
                "host update",
                false,
              ),
              onSwapCommitted: null,
            },
          ),
        ).rejects.toMatchObject({ code: "E_CLI_LOCK_BUSY" });
        return "must-not-report-ran";
      },
    );

    expect(rawActuatorRan).toBe(false);
    expect(outcome).toMatchObject({
      kind: "lock-not-live",
      verdict: { kind: "lost" },
    });
  });

  it("keeps an active attempt distinct from ordinary host-workload busy", async () => {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;
    await mkdir(hostHomeDir, { recursive: true });
    await writeFile(
      updateAttemptRecordPath(hostHomeDir),
      `${JSON.stringify({
        schemaVersion: 2,
        attemptId: "active-attempt-1",
        generation: 1,
        sequence: 1,
        trigger: "manual",
        targetVersion: "2.0.0",
        phase: "applying",
        execution: "active",
        continuation: null,
        progress: null,
        startedAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        completedAt: null,
        error: null,
      })}\n`,
    );

    await expect(
      withCliUpdateExecutionSegment(
        {
          environment: "production",
          reason: "active-attempt-mapping-test",
          waitMs: 0,
          pollIntervalMs: 10,
          admission: "service-maintenance",
        },
        async () => "must-not-run",
      ),
    ).rejects.toMatchObject({
      code: "E_HOST_UPDATE_ATTEMPT_ACTIVE",
      details: {
        attemptId: "active-attempt-1",
        phase: "applying",
      },
    });
  });

  // The stop facade's disruption boundary. `host update` keys "have I begun
  // to disturb the host?" on `onAuthorityVerified`, so where the facade fires
  // it is load-bearing: BEFORE the capability check and a refused stop would
  // be stamped as a failed update over a live writer's marker; AFTER the
  // actuator and a stop that threw mid-flight would be read as untouched.
  // Every `host update` pin mocks this facade at the module boundary, so
  // these two are the only pins that see its body.
  it("the stop facade does not report the disruption boundary when its capability check refuses", async () => {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;
    const stopForRestart = vi
      .fn<ServiceController["stopForRestart"]>()
      .mockResolvedValue({ forcedRecycle: false });
    const onAuthorityVerified = vi.fn<() => void>();
    const forged = { hostHomeDir } as UpdateMutationCapability;

    await expect(
      stopHostForRestartWithAttempt(
        forged,
        contenderOptions,
        { stopForRestart },
        serviceOptions.label,
        { stagedUpdate: false, force: false },
        onAuthorityVerified,
      ),
    ).rejects.toMatchObject({ code: "E_CLI_LOCK_BUSY" });
    expect(onAuthorityVerified).not.toHaveBeenCalled();
    expect(stopForRestart).not.toHaveBeenCalled();
  });

  it("the stop facade reports the disruption boundary once, after the capability check and before the actuator, even when the actuator then throws", async () => {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;
    const order: string[] = [];
    const stopForRestart = vi
      .fn<ServiceController["stopForRestart"]>()
      .mockImplementation(async () => {
        order.push("actuator");
        throw new Error("stop failed");
      });
    const onAuthorityVerified = vi.fn<() => void>(() => {
      order.push("boundary");
    });

    const outcome = await withUpdateContender(
      {
        hostHomeDir,
        reason: contenderOptions.reason,
        waitMs: 0,
        pollIntervalMs: 10,
        admission: contenderOptions.admission,
      },
      async (capability) => {
        await expect(
          stopHostForRestartWithAttempt(
            capability,
            contenderOptions,
            { stopForRestart },
            serviceOptions.label,
            { stagedUpdate: false, force: false },
            onAuthorityVerified,
          ),
        ).rejects.toThrow("stop failed");
        return "ran";
      },
    );

    expect(outcome).toEqual({ kind: "ran", result: "ran" });
    expect(order).toEqual(["boundary", "actuator"]);
    expect(onAuthorityVerified).toHaveBeenCalledTimes(1);
    expect(stopForRestart).toHaveBeenCalledTimes(1);
  });

  it("forwards strict cooperative shutdown mode to the stop actuator under the live capability", async () => {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;
    const stopForRestart = vi
      .fn<ServiceController["stopForRestart"]>()
      .mockResolvedValue({ forcedRecycle: false });

    const outcome = await withUpdateContender(
      {
        hostHomeDir,
        reason: contenderOptions.reason,
        waitMs: 0,
        pollIntervalMs: 10,
        admission: contenderOptions.admission,
      },
      (capability) =>
        stopHostForRestartWithAttempt(
          capability,
          contenderOptions,
          { stopForRestart },
          serviceOptions.label,
          {
            stagedUpdate: false,
            force: false,
            shutdownMode: "require-cooperative",
          },
          null,
        ),
    );

    expect(outcome.kind).toBe("ran");
    expect(stopForRestart).toHaveBeenCalledWith(serviceOptions.label, {
      force: false,
      shutdownMode: "require-cooperative",
      stagedUpdate: false,
    });
  });

  // `refreshHostServiceDefinitionWithAttempt`: the definition-only
  // refresh facade. Unlike `installHostServiceWithAttempt` there is no host
  // start adoption to publish or wait for - the mechanism under test is
  // simply "the refresher's `refresh` runs exactly once, under the
  // authority scope, with the label it was given".
  it("refreshHostServiceDefinitionWithAttempt: refresher.refresh is called exactly once, inside the mutation authority, with the given label", async () => {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;
    const refreshResult: ServiceDefinitionRefresh = { kind: "current" };
    const refresh = vi.fn(async () => refreshResult);

    const outcome = await withUpdateContender(
      {
        hostHomeDir,
        reason: contenderOptions.reason,
        waitMs: 0,
        pollIntervalMs: 10,
        admission: contenderOptions.admission,
      },
      (capability) =>
        refreshHostServiceDefinitionWithAttempt(
          capability,
          contenderOptions,
          { refresh },
          serviceOptions.label,
        ),
    );

    expect(outcome).toEqual({ kind: "ran", result: refreshResult });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith(serviceOptions.label);
  });

  // `refreshHostServiceDefinitionWithAttempt` runs its refresher
  // callback INSIDE `withServiceMutationAuthority`'s scope (`update-
  // mutation.ts:154`) - the pinned test at `:672-698` above only observes
  // that the refresher ran; this observes the SCOPE itself, from inside the
  // fake refresher, by calling `verifyServiceMutationAuthority` directly.
  it("refreshHostServiceDefinitionWithAttempt runs its refresher inside the mutation authority scope: verifyServiceMutationAuthority resolves while live, rejects once the capability is lost", async () => {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;
    const observed: { readonly liveResult: unknown; lostRejected: boolean } = {
      liveResult: undefined,
      lostRejected: false,
    };
    const refresh = vi.fn(async (): Promise<ServiceDefinitionRefresh> => {
      await verifyServiceMutationAuthority();
      // The capability is still live here - proven by the call above not
      // throwing. Now take it away, the same way the file's other rows
      // steal a live capability (`unlink(updateAttemptLockPath(...))`),
      // and prove the SAME check now rejects from inside this same scope.
      await unlink(updateAttemptLockPath(hostHomeDir));
      try {
        await verifyServiceMutationAuthority();
      } catch {
        observed.lostRejected = true;
      }
      return { kind: "current" };
    });

    const outcome = await withUpdateContender(
      {
        hostHomeDir,
        reason: contenderOptions.reason,
        waitMs: 0,
        pollIntervalMs: 10,
        admission: contenderOptions.admission,
      },
      (capability) =>
        refreshHostServiceDefinitionWithAttempt(
          capability,
          contenderOptions,
          { refresh },
          serviceOptions.label,
        ),
    );

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(observed.lostRejected).toBe(true);
    // `withServiceMutationAuthority`'s own catch-block re-probe (also now
    // lost) rejects the whole attempt with the authority error, which
    // `withUpdateContender` reports as a non-"ran" outcome.
    expect(outcome.kind).not.toBe("ran");
  });

  it("refreshHostServiceDefinitionWithAttempt: a forged capability is rejected before the refresher ever runs", async () => {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;
    const refresh = vi.fn(async (): Promise<ServiceDefinitionRefresh> => ({
      kind: "current",
    }));
    const forged = { hostHomeDir } as UpdateMutationCapability;

    await expect(
      refreshHostServiceDefinitionWithAttempt(
        forged,
        contenderOptions,
        { refresh },
        serviceOptions.label,
      ),
    ).rejects.toMatchObject({ code: "E_CLI_LOCK_BUSY" });
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refreshHostServiceDefinitionWithAttempt: propagates the refresher's own rejection unchanged", async () => {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;
    const refreshFailure = new Error("could not rewrite the unit file");
    const refresh = vi.fn(async (): Promise<ServiceDefinitionRefresh> => {
      throw refreshFailure;
    });

    await expect(
      withUpdateContender(
        {
          hostHomeDir,
          reason: contenderOptions.reason,
          waitMs: 0,
          pollIntervalMs: 10,
          admission: contenderOptions.admission,
        },
        (capability) =>
          refreshHostServiceDefinitionWithAttempt(
            capability,
            contenderOptions,
            { refresh },
            serviceOptions.label,
          ),
      ),
    ).rejects.toBe(refreshFailure);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe("stopHostServiceWithAttempt busy gate", () => {
  const platforms = ["macOS", "Linux", "Windows"] as const;

  async function runInsideContender(
    run: (capability: UpdateMutationCapability) => Promise<unknown>,
  ): Promise<void> {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;
    await withUpdateContender(
      {
        hostHomeDir,
        reason: contenderOptions.reason,
        waitMs: 0,
        pollIntervalMs: 10,
        admission: contenderOptions.admission,
      },
      run,
    );
  }

  function controllerNamedFor(
    platform: (typeof platforms)[number],
    order: string[],
  ): Pick<ServiceController, "stop"> {
    return {
      stop: async () => {
        order.push(`${platform}:stop`);
      },
    };
  }

  it.each(platforms)(
    "%s: if-idle probes then stops, in that order, with the label's environment",
    async (platform) => {
      const order: string[] = [];
      busyMock.assertIdle.mockReset();
      busyMock.assertIdle.mockImplementation(async () => {
        order.push("probe");
      });
      const controller = controllerNamedFor(platform, order);
      await runInsideContender((capability) =>
        stopHostServiceWithAttempt(
          capability,
          contenderOptions,
          controller,
          serviceOptions.label,
          { stagedUpdate: false, force: false },
          "if-idle",
        ),
      );
      expect(order).toEqual(["probe", `${platform}:stop`]);
      expect(busyMock.assertIdle).toHaveBeenCalledWith(
        serviceOptions.label.environment,
      );
    },
  );

  it.each(platforms)(
    "%s: a busy host rejects E_HOST_BUSY and the controller is never stopped",
    async (platform) => {
      const order: string[] = [];
      busyMock.assertIdle.mockReset();
      busyMock.assertIdle.mockRejectedValue(
        cliError({
          code: CLI_ERROR_CODES.HOST_BUSY,
          message: "busy",
          details: null,
          exitCode: 1,
        }),
      );
      const controller = controllerNamedFor(platform, order);
      await runInsideContender(async (capability) => {
        await expect(
          stopHostServiceWithAttempt(
            capability,
            contenderOptions,
            controller,
            serviceOptions.label,
            { stagedUpdate: false, force: false },
            "if-idle",
          ),
        ).rejects.toMatchObject({ code: CLI_ERROR_CODES.HOST_BUSY });
      });
      expect(order).toEqual([]);
    },
  );

  it.each(platforms)("%s: unconditional never probes", async (platform) => {
    const order: string[] = [];
    busyMock.assertIdle.mockReset();
    const controller = controllerNamedFor(platform, order);
    await runInsideContender((capability) =>
      stopHostServiceWithAttempt(
        capability,
        contenderOptions,
        controller,
        serviceOptions.label,
        { stagedUpdate: false, force: false },
        "unconditional",
      ),
    );
    expect(order).toEqual([`${platform}:stop`]);
    expect(busyMock.assertIdle).not.toHaveBeenCalled();
  });

  it("the capability check comes before the probe", async () => {
    const hostHomeDir = await freshHome();
    homeRef.current = hostHomeDir;
    busyMock.assertIdle.mockReset();
    const forged = { hostHomeDir } as UpdateMutationCapability;
    await expect(
      stopHostServiceWithAttempt(
        forged,
        contenderOptions,
        { stop: async () => undefined },
        serviceOptions.label,
        { stagedUpdate: false, force: false },
        "if-idle",
      ),
    ).rejects.toBeDefined();
    expect(busyMock.assertIdle).not.toHaveBeenCalled();
  });
});

describe("withParkPreservingServiceTeardown supervisor open gap", () => {
  // Windows has no open gap: without O_NOFOLLOW the reader looks first and
  // answers absent before it opens.
  it.skipIf(process.platform === "win32")(
    "refuses before teardown or park advancement when a supervisor record lands after ENOENT",
    async () => {
      const hostHomeDir = await freshHome();
      homeRef.current = hostHomeDir;
      await writeParkedAttempt(hostHomeDir);
      const parkedBefore = await readUpdateAttemptRecord(hostHomeDir);
      const teardown = vi.fn(async () => undefined);
      supervisorOpenGap.path = supervisorRecordPath(hostHomeDir);
      supervisorOpenGap.step = () => writeSupervisorFixture("production");

      await expect(
        withLifecycleTeardownContender(
          {
            hostHomeDir,
            reason: contenderOptions.reason,
            waitMs: 0,
            pollIntervalMs: 10,
            readInstalledIdentity: async () => null,
          },
          (capability) =>
            withParkPreservingServiceTeardown(
              capability,
              contenderOptions,
              serviceOptions.label,
              "disable",
              null,
              "unconditional",
              false,
              teardown,
            ),
        ),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      });

      expect(supervisorOpenGap.path).toBeNull();
      expect(teardown).not.toHaveBeenCalled();
      await expect(readUpdateAttemptRecord(hostHomeDir)).resolves.toEqual(
        parkedBefore,
      );
    },
  );
});
