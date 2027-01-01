import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { HostInstallRecord } from "../../manifest/host-install";
import type { HostStagedRecord } from "../../manifest/host-staged";
import type { UpdateMutationCapability } from "@traycer-clients/shared/host-update";
import type { WithCliUpdateContenderOptions } from "../../host/update-contender";
import type { HostStartOrigin } from "../../host/lifecycle-origin";
import * as asideDirs from "../../installer/aside-dirs";
import type { ApplyHostOptions } from "../../installer/apply";

const fixture = vi.hoisted(() => ({
  home: "",
  busyError: null as Error | null,
  foreground: false,
}));
const mutationFixture = vi.hoisted(() => ({
  shutdown: null as ApplyHostOptions["shutdown"] | null,
}));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return {
    ...actual,
    homedir: () => fixture.home || actual.tmpdir(),
    platform: () => process.platform,
  };
});

vi.mock("../../registry/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../registry/client")>()),
  createRegistryYankLookup: () => ({ isVersionYanked: async () => false }),
}));

vi.mock("../../host/live-supervisor-run", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/live-supervisor-run")>();
  return {
    ...actual,
    readLiveSupervisorRun: async () =>
      fixture.foreground
        ? { supervisorPid: process.pid, admission: "foreground" as const }
        : null,
  };
});

vi.mock("../../host/busy-check", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../host/busy-check")>();
  return {
    ...actual,
    assertHostNotBusy: async () => {
      const busyError = fixture.busyError;
      if (busyError !== null) throw busyError;
    },
  };
});

vi.mock("../../host/update-service-unstartable", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../host/update-service-unstartable")
    >();
  return {
    ...actual,
    refuseUpdateOverUnstartableService: async () => null,
  };
});

vi.mock("../../host/store-format-floor", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/store-format-floor")>();
  return {
    ...actual,
    assertHostStoreFormatFloor: async () => undefined,
    gateStoreFormatFloor: async ({
      site,
    }: {
      site: "host install" | "host ensure";
    }) => actual.ungatedStoreFormatFloorEvidence(site, false),
  };
});

vi.mock("../../host/update-mutation", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/update-mutation")>();
  return {
    ...actual,
    applyHostWithAttempt: (
      capability: UpdateMutationCapability,
      contenderOptions: WithCliUpdateContenderOptions,
      origin: HostStartOrigin,
      options: Omit<
        ApplyHostOptions,
        "verifyMutationCapability" | "lifecycleOrigin"
      >,
    ) => {
      mutationFixture.shutdown = options.shutdown;
      return actual.applyHostWithAttempt(
        capability,
        contenderOptions,
        origin,
        options,
      );
    },
  };
});

import {
  readUpdateAttemptRecord,
  updateAttemptRecordPath,
} from "@traycer-clients/shared/host-update";
import { __setBeforeRecordRenameHookForTest } from "@traycer-clients/shared/host-update/store";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import {
  hostHomeDir,
  hostInstallDir,
  hostPidMetadataPath,
  hostStagedDir,
} from "../../store/paths";
import {
  HOST_STAGED_RECORD_SCHEMA_VERSION,
  readHostStagedRecord,
  writeHostStagedRecordAt,
} from "../../manifest/host-staged";
import {
  currentInstallArch,
  currentInstallPlatform,
} from "../../installer/install";
import {
  readHostInstallRecord,
  writeHostInstallRecord,
} from "../../manifest/host-install";
import { CLI_ERROR_CODES, cliError } from "../../runner/errors";
import type { CommandContext } from "../../runner/runner";
import { readProcessStartIdentity } from "@traycer-clients/shared/host-lock/process-identity";
import { withBoundedWaitProgress } from "../../runner/bounded-wait-progress";
import {
  prepareHostDownload,
  snapshotParkReplacement,
} from "../../host/update-delivered-close";
import { runCommand } from "../../service/process-runner";
import { requestStrictCooperativeShutdown } from "../../service/platforms/desktop-agent-shutdown";
import { buildHostInstallCommand } from "../host-install";
import { provisionHost } from "../../host/provision";
import { stageHostInstallSource } from "../../installer";
import { hostHeldVersionRecordPath } from "@traycer/protocol/config/installation";

vi.mock("../../service/home-binding", async (original) => ({
  ...(await original<typeof import("../../service/home-binding")>()),
  serviceManagerRunsThisHome: () => true,
}));
vi.mock("../../service/platforms/desktop-agent-shutdown", async (original) => ({
  ...(await original<
    typeof import("../../service/platforms/desktop-agent-shutdown")
  >()),
  requestStrictCooperativeShutdown: vi.fn(),
}));
vi.mock("../../service/process-runner", async (original) => ({
  ...(await original<typeof import("../../service/process-runner")>()),
  runCommand: vi.fn(async () => ({
    stdout: "",
    stderr: "Could not find service",
    exitCode: 113,
  })),
}));
vi.mock("../../host/host-start-adoption", async (original) => ({
  ...(await original<typeof import("../../host/host-start-adoption")>()),
  publishHostStartAdoption: async () => ({
    waitForSpawn: async () => undefined,
    cancel: async () => undefined,
    withdraw: async () => undefined,
  }),
}));
vi.mock("../../installer", async (original) => ({
  ...(await original<typeof import("../../installer")>()),
  stageHostInstallSource: vi.fn(async () => ({
    ...stagedRecord(),
    stagingDir: hostStagedDir(ENVIRONMENT),
    archivePath: join(fixture.home, "archive"),
    archiveIsTemporary: false,
    acquiredFromLocalSource: false,
    targetRegistryEntry: null,
    executablePath: join(hostStagedDir(ENVIRONMENT), "traycer-host"),
  })),
}));
import { buildHostActivationDeferCommand } from "../host-activation-handoff";
import { buildHostApplyCommand } from "../host-apply";

const ENVIRONMENT = "production";
const INSTALLED_VERSION = "1.7.0";
const TARGET_VERSION = "1.8.0";
const STAGE_FINGERPRINT = "selected-stage-1.8.0";

function installRecord(): HostInstallRecord {
  return {
    installId: "install-1.7.0",
    version: INSTALLED_VERSION,
    runtimeVersion: null,
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
    installedAt: "2026-01-01T00:00:00.000Z",
    source: { kind: "registry", value: INSTALLED_VERSION },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    signatureKeyId: "test-key",
    sizeBytes: 1,
    executablePath: join(hostInstallDir(ENVIRONMENT), "traycer-host"),
    executableSha256: null,
  };
}

function stagedRecord(): HostStagedRecord {
  return {
    schemaVersion: HOST_STAGED_RECORD_SCHEMA_VERSION,
    stageId: STAGE_FINGERPRINT,
    version: TARGET_VERSION,
    runtimeVersion: null,
    archiveSha256: "b".repeat(64),
    sizeBytes: 1,
    source: { kind: "registry", value: TARGET_VERSION },
    signatureKeyId: "test-key",
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    executablePath: "traycer-host",
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
    executableSha256: null,
  };
}

function context(): CommandContext {
  return {
    runtime: {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive: true,
      environment: ENVIRONMENT,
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

async function seedSelectedStage(): Promise<void> {
  const installed = installRecord();
  const stage = stagedRecord();
  await mkdir(hostInstallDir(ENVIRONMENT), { recursive: true });
  await writeFile(installed.executablePath, "installed host");
  await writeHostInstallRecord(ENVIRONMENT, installed);
  await mkdir(hostStagedDir(ENVIRONMENT), { recursive: true });
  await writeFile(
    join(hostStagedDir(ENVIRONMENT), "traycer-host"),
    "staged host",
  );
  await writeHostStagedRecordAt(hostStagedDir(ENVIRONMENT), stage);
}

function command(desktopStagedTarget: string | undefined) {
  return buildHostApplyCommand({
    force: false,
    noService: false,
    expectedStageFingerprint: STAGE_FINGERPRINT,
    ...(desktopStagedTarget === undefined ? {} : { desktopStagedTarget }),
    acceptStoreFormatLoss: false,
    respectHold: desktopStagedTarget !== undefined,
    attemptAdoption: null,
    lifecycleOrigin: desktopStagedTarget === undefined ? "terminal" : "desktop",
  });
}

beforeEach(async () => {
  fixture.home = await mkdtemp(join(tmpdir(), "traycer-host-apply-desktop-"));
  fixture.busyError = cliError({
    code: CLI_ERROR_CODES.HOST_BUSY,
    message: "the final host activity check found work",
    details: null,
    exitCode: 1,
  });
  vi.mocked(stageHostInstallSource).mockClear();
  mutationFixture.shutdown = null;
  await seedSelectedStage();
});

afterEach(async () => {
  __setBeforeRecordRenameHookForTest(null);
  const home = fixture.home;
  fixture.home = "";
  fixture.busyError = null;
  fixture.foreground = false;
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

describe("Desktop's selected staged apply", () => {
  describe("Mac replacement under the update lock", () => {
    const platform = process.platform;
    const oldPid = 4242;
    let child = 0;
    let supervisor = oldPid;
    let draining: Array<number | "unknown">;
    let failStart: boolean;
    let afterStop: () => Promise<void>;
    let events: string[];
    let observeChild: () => Promise<number>;
    let stop: "stopped" | "busy" | "hung" | "unreachable";

    async function publish(version: string): Promise<void> {
      await writeFile(
        hostPidMetadataPath(ENVIRONMENT),
        JSON.stringify({
          pid: process.pid,
          hostId: "host-test",
          version,
          websocketUrl: "ws://127.0.0.1:58036/rpc",
          startedAt: "2026-01-01T00:00:00.000Z",
          processStartIdentity:
            version === "1.1.8" ? null : readProcessStartIdentity(process.pid),
        }),
      );
    }

    beforeAll(() => {
      Object.defineProperty(process, "platform", { value: "darwin" });
    });
    afterAll(() => {
      Object.defineProperty(process, "platform", { value: platform });
    });

    beforeEach(() => {
      child = 0;
      supervisor = oldPid;
      draining = [];
      failStart = false;
      observeChild = async () => child;
      afterStop = async () => {
        supervisor = 0;
      };
      stop = "stopped";
      fixture.busyError = null;
      events = [];
      vi.mocked(runCommand).mockImplementation(async (program, args) => {
        let stdout = "";
        if (program === "ps") {
          const pid = await observeChild();
          if (pid !== 0)
            stdout = `${pid} ${supervisor} ${installRecord().executablePath}`;
        } else if (program === "launchctl" && args[0] === "print") {
          if (!args[1]?.endsWith(".agent"))
            return { stdout, stderr: "Could not find service", exitCode: 113 };
          const answer = draining.shift() ?? supervisor;
          if (answer === "unknown")
            return { stdout, stderr: "launchctl timed out", exitCode: -1 };
          supervisor = answer;
          stdout =
            "managed_by = com.apple.xpc.ServiceManagement\nstate = " +
            (supervisor ? "running" : "waiting") +
            "\n";
          if (supervisor) stdout += `pid = ${supervisor}\n`;
        } else if (program === "launchctl" && args[0] === "kickstart") {
          if (failStart) throw new Error("launchctl unavailable");
          if (supervisor === oldPid) return { stdout, stderr: "", exitCode: 0 };
          events.push(
            `start ${await readFile(installRecord().executablePath, "utf8")}`,
          );
        } else
          throw new Error(
            `Unexpected service operation: ${program} ${args.join(" ")}`,
          );
        return { stdout, stderr: "", exitCode: 0 };
      });
      vi.mocked(requestStrictCooperativeShutdown).mockImplementation(
        async (_environment, intent, addressed, _beforeCommit, expected) => {
          expect(expected?.pid).toBe(process.pid);
          addressed?.();
          events.push(
            `${intent} ${await readFile(installRecord().executablePath, "utf8")}`,
          );
          if (stop === "busy") return { kind: "busy" };
          if (stop === "hung") return { kind: "hung", pid: process.pid };
          if (stop === "unreachable")
            return { kind: "unreachable", cause: "lost answer" };
          await rm(hostPidMetadataPath(ENVIRONMENT));
          await afterStop();
          return { kind: "stopped" };
        },
      );
    });

    afterEach(() => {
      vi.mocked(runCommand).mockReset();
      vi.mocked(requestStrictCooperativeShutdown).mockReset();
      vi.restoreAllMocks();
    });

    async function replace(verb: "apply" | "install" | "ensure") {
      if (verb === "apply") {
        return buildHostApplyCommand({
          force: false,
          noService: true,
          expectedStageFingerprint: STAGE_FINGERPRINT,
          desktopStagedTarget: TARGET_VERSION,
          acceptStoreFormatLoss: false,
          respectHold: false,
          attemptAdoption: null,
          lifecycleOrigin: "desktop",
        })(context());
      } else if (verb === "install") {
        return buildHostInstallCommand({
          team: null,
          versionRequest: TARGET_VERSION,
          fromPath: null,
          bundledPath: null,
          enableLinger: true,
          allowSelfInvocation: false,
          noServiceRegister: true,
          ifIdle: false,
          force: false,
          acceptStoreFormatLoss: false,
          attemptAdoption: null,
          lifecycleOrigin: "desktop",
        })(context());
      } else {
        await provisionHost({
          runtime: context().runtime,
          resolveInstallSource: async () => ({
            kind: "registry",
            versionRequest: TARGET_VERSION,
          }),
          satisfaction: { kind: "exact", version: TARGET_VERSION },
          recordVersionOverride: null,
          enableLinger: true,
          allowSelfInvocation: true,
          registerService: false,
          lockReason: "host-ensure",
          onProgress: null,
          force: false,
          acceptStoreFormatLoss: false,
          yankLookup: { isVersionYanked: async () => false },
          holdExplicitDowngrade: false,
          adoption: undefined,
          lifecycleOrigin: "desktop",
          beforeMutate: null,
          beforeLifecycleMutation: null,
          supervisorRelaunchWait: null,
        });
      }
    }

    for (const verb of ["apply", "install", "ensure"] as const) {
      it(`${verb} stops the idle host before replacement and starts its successor`, async () => {
        await publish(INSTALLED_VERSION);
        await replace(verb);
        expect(events).toEqual(["restart installed host", "start staged host"]);
      });
      it(`${verb} allows repair once a crashing child disappears`, async () => {
        child = 30;
        await withBoundedWaitProgress(
          () => {
            events.push("waiting");
            child = 0;
          },
          () => replace(verb),
        );
        expect(events).toEqual(["waiting"]);
        expect(await readFile(installRecord().executablePath, "utf8")).toBe(
          "staged host",
        );
      });
      it(`${verb} refuses an unanswered activity check before staging or stopping`, async () => {
        await publish(INSTALLED_VERSION);
        fixture.busyError = cliError({
          code: CLI_ERROR_CODES.HOST_BUSY,
          message: "silent",
          details: null,
          exitCode: 1,
        });
        await expect(replace(verb)).rejects.toMatchObject({
          code: CLI_ERROR_CODES.HOST_BUSY,
        });
        expect(events).toEqual([]);
        expect(await readFile(installRecord().executablePath, "utf8")).toBe(
          "installed host",
        );
        expect(stageHostInstallSource).not.toHaveBeenCalled();
      });
    }

    it("gives a successor its own wait and rechecks activity when it publishes", async () => {
      child = 30;
      let waits = 0;
      await withBoundedWaitProgress(
        () => {
          waits++;
          if (waits === 1) child++;
          else
            observeChild = async () => {
              await publish(INSTALLED_VERSION);
              return 0;
            };
        },
        () => replace("apply"),
      );
      expect(waits).toBe(2);
      expect(events).toEqual(["restart installed host", "start staged host"]);
    });

    it("repairs an unpublished host only after its five-minute allowance", async () => {
      child = 30;
      const now = performance.now();
      const clock = vi.spyOn(performance, "now").mockReturnValue(now);
      const result = await withBoundedWaitProgress(
        () => {
          events.push("waiting");
          clock.mockReturnValue(now + 300_000);
        },
        () => replace("apply"),
      );
      expect(events).toEqual(["waiting"]);
      if (result === undefined) throw new Error("expected an apply result");
      expect(result.data).toMatchObject({
        outcome: "applied",
        desktopActivationHandoff: "start-installed",
      });
      expect(await readFile(installRecord().executablePath, "utf8")).toBe(
        "staged host",
      );
    });

    it.each([
      { exit: 0, next: 0 },
      { exit: 77, next: 5555 },
    ])(
      "waits for the old supervisor to leave on exit $exit",
      async ({ next }) => {
        await publish(INSTALLED_VERSION);
        afterStop = async () => {
          draining = [oldPid, oldPid, oldPid, next];
        };
        await replace("apply");
        expect(events).toEqual(["restart installed host", "start staged host"]);
        expect(supervisor).toBe(next);
      },
    );

    it("defers before stopping if the supervisor cannot be identified", async () => {
      await publish(INSTALLED_VERSION);
      draining = [oldPid, oldPid, "unknown"];
      await expect(replace("apply")).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_BUSY,
      });
      expect(events).toEqual([]);
      expect(await readHostStagedRecord(ENVIRONMENT)).toEqual(stagedRecord());
    });

    it.each([true, false])(
      "starts the stopped login item even when print misses the entire deadline (rollback %s)",
      async (rollback) => {
        await publish(INSTALLED_VERSION);
        afterStop = async () => {
          supervisor = 0;
          draining = Array.from({ length: 32 }, () => "unknown" as const);
          let now = performance.now();
          vi.spyOn(performance, "now").mockImplementation(
            () => (now += 10_500),
          );
          if (rollback)
            await rm(hostStagedDir(ENVIRONMENT), { recursive: true });
        };
        if (rollback)
          await expect(replace("apply")).rejects.toMatchObject({
            code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
          });
        else await replace("apply");
        expect(events).toEqual([
          "restart installed host",
          rollback ? "start installed host" : "start staged host",
        ]);
      },
    );

    it("hands a failed kickstart back to Desktop for a checked start", async () => {
      await publish(INSTALLED_VERSION);
      failStart = true;
      const result = await replace("apply");
      expect(result?.data).toMatchObject({
        desktopActivationHandoff: "start-installed",
      });
    });

    it("starts the new install even when listing old asides fails after the swap", async () => {
      await publish(INSTALLED_VERSION);
      const list = asideDirs.listAsideDirsNewestFirst;
      const failure = Object.assign(new Error("cannot list old installs"), {
        code: "EIO",
      });
      afterStop = async () => {
        supervisor = 0;
        vi.spyOn(asideDirs, "listAsideDirsNewestFirst").mockImplementation(
          async (target, infix) => {
            if (
              infix === "old-" &&
              (await readFile(installRecord().executablePath, "utf8").catch(
                () => "",
              )) === "staged host"
            )
              throw failure;
            return list(target, infix);
          },
        );
      };
      await expect(replace("apply")).rejects.toThrow();
      expect(events).toEqual(["restart installed host", "start staged host"]);
    });

    it.each(["ownership", "drain"])(
      "waits through an unclear %s probe before restarting after a failed swap",
      async (probe) => {
        await publish(INSTALLED_VERSION);
        afterStop = async () => {
          draining = [
            oldPid,
            ...(probe === "ownership" ? [] : [oldPid]),
            "unknown",
            oldPid,
            0,
          ];
          await rm(hostStagedDir(ENVIRONMENT), { recursive: true });
        };
        await expect(replace("apply")).rejects.toMatchObject({
          code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
        });
        expect(events).toEqual([
          "restart installed host",
          "start installed host",
        ]);
      },
    );

    it.each(["busy", "hung", "unreachable"] as const)(
      "keeps both trees if the final restart claim reports %s",
      async (answer) => {
        await publish(INSTALLED_VERSION);
        stop = answer;
        await expect(replace("apply")).rejects.toMatchObject({
          code: CLI_ERROR_CODES.HOST_BUSY,
        });
        expect(events).toEqual(["restart installed host"]);
        expect(await readFile(installRecord().executablePath, "utf8")).toBe(
          "installed host",
        );
        expect(await readHostStagedRecord(ENVIRONMENT)).toEqual(stagedRecord());
        expect(
          await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT)),
        ).toMatchObject({
          value: { phase: "waiting-for-work", trigger: "manual" },
        });
        expect(await prepareHostDownload(ENVIRONMENT)).toBeNull();
      },
    );
  });

  describe("packaged macOS Update now", () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform");

    beforeAll(() => {
      Object.defineProperty(process, "platform", { value: "darwin" });
    });

    beforeEach(async () => {
      await expect(command(TARGET_VERSION)(context())).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_BUSY,
      });
    });

    afterAll(() => {
      if (platform !== undefined)
        Object.defineProperty(process, "platform", platform);
    });

    function packagedApply(respectHold: boolean) {
      return buildHostApplyCommand({
        force: false,
        noService: true,
        expectedStageFingerprint: STAGE_FINGERPRINT,
        desktopStagedTarget: TARGET_VERSION,
        acceptStoreFormatLoss: false,
        respectHold,
        attemptAdoption: null,
        lifecycleOrigin: "desktop",
      })(context());
    }

    async function publishHost(version: string): Promise<void> {
      await writeFile(
        hostPidMetadataPath(ENVIRONMENT),
        JSON.stringify({
          pid: process.pid,
          hostId: "host-test",
          version,
          websocketUrl: "ws://127.0.0.1:58036/rpc",
          startedAt: "2026-01-01T00:00:00.000Z",
        }),
      );
    }

    it("finishes a confirmed wait when the old process has gone", async () => {
      const home = hostHomeDir(ENVIRONMENT);
      await publishHost("1.1.8");
      await expect(packagedApply(false)).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_BUSY,
      });
      fixture.busyError = null;
      await rm(hostPidMetadataPath(ENVIRONMENT));
      const result = await packagedApply(false);
      expect(result.data).toMatchObject({
        outcome: "applied",
        record: { version: TARGET_VERSION },
        runningActivated: false,
        desktopActivationHandoff: "start-installed",
      });
      expect(await readFile(installRecord().executablePath, "utf8")).toBe(
        "staged host",
      );
      expect(await readUpdateAttemptRecord(home)).toMatchObject({
        kind: "valid",
        value: { execution: "terminal", phase: "superseded" },
      });
    });

    it("preserves the matching park when a foreground supervisor appears before the locked apply", async () => {
      fixture.busyError = null;
      const home = hostHomeDir(ENVIRONMENT);
      const parked = await readUpdateAttemptRecord(home);
      const installed = await readHostInstallRecord(ENVIRONMENT);
      const stage = await readHostStagedRecord(ENVIRONMENT);
      fixture.foreground = true;

      await expect(packagedApply(false)).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_NOT_SERVICE_RUN,
        details: { supervisorPid: process.pid, hostPid: null },
      });
      expect(await readHostInstallRecord(ENVIRONMENT)).toEqual(installed);
      expect(await readHostStagedRecord(ENVIRONMENT)).toEqual(stage);
      expect(await readUpdateAttemptRecord(home)).toEqual(parked);
      expect(await readFile(installRecord().executablePath, "utf8")).toBe(
        "installed host",
      );
      expect(
        await readFile(
          join(hostStagedDir(ENVIRONMENT), "traycer-host"),
          "utf8",
        ),
      ).toBe("staged host");
    });

    it("preserves a pause for a different installation of the same version", async () => {
      fixture.busyError = null;
      const home = hostHomeDir(ENVIRONMENT);
      const parked = await readUpdateAttemptRecord(home);
      const replacement = { ...installRecord(), installId: "replacement" };
      await writeHostInstallRecord(ENVIRONMENT, replacement);
      await expect(packagedApply(false)).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
      });
      expect(await readHostInstallRecord(ENVIRONMENT)).toMatchObject(
        replacement,
      );
      expect(await readHostStagedRecord(ENVIRONMENT)).toEqual(stagedRecord());
      expect(await readUpdateAttemptRecord(home)).toEqual(parked);
    });

    it("admits a newer download over the automatic wait", async () => {
      const park = await prepareHostDownload(ENVIRONMENT);
      if (park === null) throw new Error("expected a replaceable wait");
      await expect(
        snapshotParkReplacement(
          {
            environment: ENVIRONMENT,
            reason: "host-download",
            admission: "stage-maintenance",
            waitMs: 0,
            pollIntervalMs: 100,
          },
          park,
          "2.0.0",
        ),
      ).resolves.toMatchObject({ kind: "replacement" });
    });

    it("finishes an automatic waiting update at app start when no host runs", async () => {
      fixture.busyError = null;
      const home = hostHomeDir(ENVIRONMENT);
      const parked = await readUpdateAttemptRecord(home);
      expect(parked).toMatchObject({
        kind: "valid",
        value: { phase: "waiting-for-work", trigger: "automatic" },
      });
      const result = await packagedApply(true);
      expect(result.data).toMatchObject({
        outcome: "applied",
        desktopActivationHandoff: "start-installed",
      });
      expect(await readFile(installRecord().executablePath, "utf8")).toBe(
        "staged host",
      );
      expect(await readUpdateAttemptRecord(home)).toMatchObject({
        kind: "valid",
        value: { phase: "superseded", execution: "terminal" },
      });
    });

    it("finishes a waiting update at launch on an idle 1.1.8 host without stopping it", async () => {
      await publishHost("1.1.8");
      fixture.busyError = null;
      const result = await packagedApply(true);
      expect(result.data).toMatchObject({
        outcome: "applied",
        runningActivated: false,
        desktopActivationHandoff: "not-activated",
        serviceLifecycle: {
          stoppedBeforeSwap: false,
          postSwapAction: "none",
          macSwapAction: "leave-running",
        },
      });
      expect(await readFile(installRecord().executablePath, "utf8")).toBe(
        "staged host",
      );
      expect(
        await readFile(hostPidMetadataPath(ENVIRONMENT), "utf8"),
      ).toContain("1.1.8");
    });

    it.each(["1.1.9", "1.1.10", "1.7.0"])(
      "preserves a %s host whose start identity is missing even if it answers idle",
      async (version) => {
        fixture.busyError = null;
        await publishHost(version);
        await expect(packagedApply(false)).rejects.toMatchObject({
          code: CLI_ERROR_CODES.HOST_BUSY,
        });
        expect(await readFile(installRecord().executablePath, "utf8")).toBe(
          "installed host",
        );
      },
    );

    it("turns a busy automatic wait into a manual wait and keeps its selected target", async () => {
      const home = hostHomeDir(ENVIRONMENT);
      await publishHost("1.2.0");
      const automatic = await prepareHostDownload(ENVIRONMENT);
      if (!automatic?.claim)
        throw new Error("expected a replaceable automatic wait");
      expect(await readUpdateAttemptRecord(home)).toMatchObject({
        kind: "valid",
        value: { targetVersion: TARGET_VERSION, trigger: "automatic" },
      });
      await expect(packagedApply(false)).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_BUSY,
      });
      expect(await readUpdateAttemptRecord(home)).toMatchObject({
        kind: "valid",
        value: {
          targetVersion: TARGET_VERSION,
          trigger: "manual",
          phase: "waiting-for-work",
          execution: "parked",
        },
      });
      // Both a newer download and a policy save can have seen the old wait
      // before the person confirmed the update.
      await expect(
        snapshotParkReplacement(
          {
            environment: ENVIRONMENT,
            reason: "host-download",
            admission: "stage-maintenance",
            waitMs: 0,
            pollIntervalMs: 100,
          },
          automatic,
          "2.0.0",
        ),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
      });
      await expect(
        buildHostActivationDeferCommand(
          automatic,
          automatic.claim.installGeneration,
          "automatic-apply",
        )(context()),
      ).resolves.toMatchObject({ data: { outcome: "moved" } });
      expect(await readUpdateAttemptRecord(home)).toMatchObject({
        kind: "valid",
        value: { phase: "waiting-for-work", trigger: "manual" },
      });
      expect(await readHostStagedRecord(ENVIRONMENT)).toEqual(stagedRecord());
      expect(await readFile(installRecord().executablePath, "utf8")).toBe(
        "installed host",
      );
    });

    it("lets a manual waiting start proceed through the matching 1.2 hold without changing its stage claim", async () => {
      await unlink(updateAttemptRecordPath(hostHomeDir(ENVIRONMENT)));
      const installed = {
        ...installRecord(),
        version: "1.2.0",
        installId: "held-1.2.0",
        source: { kind: "registry" as const, value: "1.2.0" },
      };
      await writeHostInstallRecord(ENVIRONMENT, installed);
      await writeFile(installed.executablePath, "installed host");
      const heldPath = hostHeldVersionRecordPath(ENVIRONMENT);
      await mkdir(join(heldPath, ".."), { recursive: true });
      await writeFile(
        heldPath,
        JSON.stringify({
          version: installed.version,
          installId: installed.installId,
        }),
      );
      const generation = encodeInstallGeneration(installed);
      await publishHost("1.2.0");
      await expect(packagedApply(false)).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_BUSY,
      });
      expect(
        await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT)),
      ).toMatchObject({
        kind: "valid",
        value: { trigger: "manual", targetVersion: TARGET_VERSION },
      });
      fixture.busyError = null;
      await rm(hostPidMetadataPath(ENVIRONMENT));
      const result = await packagedApply(true);
      expect(result.data).toMatchObject({
        outcome: "applied",
        desktopActivationHandoff: "start-installed",
      });
      expect(await readHostInstallRecord(ENVIRONMENT)).toMatchObject({
        version: TARGET_VERSION,
      });
      expect(await readHostStagedRecord(ENVIRONMENT)).toBeNull();
      expect(
        await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT)),
      ).toMatchObject({
        kind: "valid",
        value: {
          phase: "superseded",
          claim: {
            installGeneration: generation,
            stageFingerprint: STAGE_FINGERPRINT,
          },
        },
      });
    });

    it("leaves an automatic waiting update for a running 1.3.0-or-newer host", async () => {
      fixture.busyError = null;
      await publishHost("1.7.0");
      const home = hostHomeDir(ENVIRONMENT);
      const parked = await readUpdateAttemptRecord(home);

      await expect(packagedApply(true)).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
      });

      expect(await readUpdateAttemptRecord(home)).toEqual(parked);
      expect(await readHostStagedRecord(ENVIRONMENT)).toEqual(stagedRecord());
      expect(await readFile(installRecord().executablePath, "utf8")).toBe(
        "installed host",
      );
    });
  });

  it("leaves an automatic resume-apply park at launch when the final busy gate refuses", async () => {
    const installed = installRecord();
    await expect(command(TARGET_VERSION)(context())).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_BUSY,
    });

    expect(mutationFixture.shutdown).toEqual({
      shutdownMode: "require-cooperative",
    });

    expect(
      await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT)),
    ).toMatchObject({
      kind: "valid",
      value: {
        trigger: "automatic",
        targetVersion: TARGET_VERSION,
        phase: "waiting-for-work",
        execution: "parked",
        continuation: "resume-apply",
        claim: {
          installedVersion: INSTALLED_VERSION,
          installGeneration: encodeInstallGeneration(installed),
          stageFingerprint: STAGE_FINGERPRINT,
          allowDowngrade: false,
          acceptStoreFormatLoss: false,
        },
      },
    });
  });

  it("keeps the public manual apply path free of a durable attempt", async () => {
    await expect(command(undefined)(context())).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_BUSY,
    });

    expect(await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT))).toEqual({
      kind: "absent",
    });
  });

  it("leaves no attempt when park publication fails and can park the same stage later", async () => {
    let publicationCount = 0;
    __setBeforeRecordRenameHookForTest(async () => {
      publicationCount += 1;
      throw new Error("injected record publication failure");
    });

    try {
      await expect(command(TARGET_VERSION)(context())).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_INSTALL_RECORD_INVALID,
      });
    } finally {
      __setBeforeRecordRenameHookForTest(null);
    }

    expect(publicationCount).toBe(1);
    expect(await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT))).toEqual({
      kind: "absent",
    });
    expect(await readHostStagedRecord(ENVIRONMENT)).toEqual(stagedRecord());
    expect(
      await readFile(join(hostStagedDir(ENVIRONMENT), "traycer-host"), "utf8"),
    ).toBe("staged host");

    const installed = installRecord();
    await expect(command(TARGET_VERSION)(context())).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_BUSY,
    });
    expect(
      await readUpdateAttemptRecord(hostHomeDir(ENVIRONMENT)),
    ).toMatchObject({
      kind: "valid",
      value: {
        trigger: "automatic",
        targetVersion: TARGET_VERSION,
        phase: "waiting-for-work",
        execution: "parked",
        continuation: "resume-apply",
        claim: {
          installedVersion: INSTALLED_VERSION,
          installGeneration: encodeInstallGeneration(installed),
          stageFingerprint: STAGE_FINGERPRINT,
        },
      },
    });
  });
});
