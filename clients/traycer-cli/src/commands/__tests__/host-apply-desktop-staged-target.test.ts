import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
import type { ApplyHostOptions } from "../../installer/apply";

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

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
  };
});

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

import { readUpdateAttemptRecord } from "@traycer-clients/shared/host-update";
import { __setBeforeRecordRenameHookForTest } from "@traycer-clients/shared/host-update/store";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import { hostHomeDir, hostInstallDir, hostStagedDir } from "../../store/paths";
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
  mutationFixture.shutdown = null;
  await seedSelectedStage();
});

afterEach(async () => {
  __setBeforeRecordRenameHookForTest(null);
  const home = fixture.home;
  fixture.home = "";
  fixture.busyError = null;
  fixture.foreground = false;
  await rm(home, { recursive: true, force: true });
});

describe("Desktop's selected staged apply", () => {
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

    it("keeps the automatic resume while busy, then applies when idle without an available handoff", async () => {
      const home = hostHomeDir(ENVIRONMENT);
      const parked = await readUpdateAttemptRecord(home);
      await expect(packagedApply(false)).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
        details: { phase: "waiting-for-work" },
      });
      expect(await readUpdateAttemptRecord(home)).toEqual(parked);
      expect(await readHostStagedRecord(ENVIRONMENT)).toEqual(stagedRecord());

      fixture.busyError = null;
      const result = await packagedApply(false);
      expect(result.data).toMatchObject({
        outcome: "applied",
        record: { version: TARGET_VERSION },
        runningActivated: false,
        desktopActivationHandoff: "not-activated",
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

    it("leaves the same pause for its owner on an implicit launch even when idle", async () => {
      fixture.busyError = null;
      const home = hostHomeDir(ENVIRONMENT);
      const parked = await readUpdateAttemptRecord(home);
      await expect(packagedApply(true)).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
      });
      expect(await readUpdateAttemptRecord(home)).toEqual(parked);
      expect(await readHostStagedRecord(ENVIRONMENT)).toEqual(stagedRecord());
    });
  });

  it("leaves a manual claimed resume-apply park when the final busy gate refuses", async () => {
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
        trigger: "manual",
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
        trigger: "manual",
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
