import {
  currentInstallArch,
  currentInstallPlatform,
} from "../../installer/install";
import { writeRuntimeDependencies } from "../../installer/__tests__/runtime-fixture";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  HostPlatformAsset,
  HostVersionEntry,
  HostVersionsManifest,
  RegistryClient,
} from "../../registry";
import type { HostInstallRecord } from "../../manifest/host-install";
import type { CommandContext } from "../../runner/runner";

// `host install --release` over what a side-loaded install leaves behind,
// through the real command, the real early gate and the real commit tail.
// Faked at the edges only: the sandboxed home, the manifest the gate fetches,
// the registry client staging resolves through, and the service manager.

const sandbox = vi.hoisted(() => ({ root: "" }));
const windowsInstall = vi.hoisted(() => ({ enabled: false }));
const macInstall = vi.hoisted(() => ({ enabled: false }));
const serviceCalls = vi.hoisted(() => ({
  status: vi.fn(),
  stop: vi.fn(),
  install: vi.fn(),
  start: vi.fn(),
  relaunch: vi.fn(),
  statusState: "stopped" as
    | "stopped"
    | "not-installed"
    | "running"
    | "externally-managed",
}));
vi.mock("../../installer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../installer")>();
  return {
    ...actual,
    currentInstallPlatform: () =>
      windowsInstall.enabled
        ? "win32"
        : macInstall.enabled
          ? "darwin"
          : actual.currentInstallPlatform(),
  };
});

const registry = vi.hoisted(() => ({
  client: null as RegistryClient | null,
  fetchText: vi.fn<() => Promise<string>>(),
}));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => sandbox.root || actual.tmpdir() };
});

vi.mock("../../service/home-binding", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../service/home-binding")>();
  return {
    ...actual,
    OS_HOME_PROBE: {
      ...actual.OS_HOME_PROBE,
      accountHome: () => sandbox.root || actual.OS_HOME_PROBE.accountHome(),
    },
  };
});

function hostHome(): string {
  return join(sandbox.root, "host");
}

vi.mock("../../store/paths", async () => {
  const actual =
    await vi.importActual<typeof import("../../store/paths")>(
      "../../store/paths",
    );
  const { mkdirSync: mkdir } = await import("node:fs");
  const { join: joinPath } = await import("node:path");
  const home = (): string => joinPath(sandbox.root, "host");
  const installDir = (): string => joinPath(home(), "install");
  return {
    ...actual,
    hostHomeDir: home,
    hostInstallDir: installDir,
    hostInstallRecordPath: () => joinPath(installDir(), "install.json"),
    hostStagingRoot: () => joinPath(home(), "install-staging"),
    ensureHostHomeDir: async () => {
      mkdir(home(), { recursive: true });
    },
    ensureHostInstallDir: async () => {
      mkdir(installDir(), { recursive: true });
    },
    ensureHostStagingRoot: async () => {
      mkdir(joinPath(home(), "install-staging"), { recursive: true });
    },
    hostPidMetadataPath: () => joinPath(home(), "pid.json"),
  };
});

vi.mock("../../registry/fetch-resource", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../registry/fetch-resource")>();
  return { ...actual, fetchText: () => registry.fetchText() };
});

vi.mock("../../registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../registry")>();
  return {
    ...actual,
    createDefaultRegistryClient: async (): Promise<RegistryClient> => {
      if (registry.client === null) throw new Error("no fake registry client");
      return registry.client;
    },
  };
});

vi.mock("../../service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../service")>();
  return {
    ...actual,
    serviceManagerMayRespawn: async () => false,
    createServiceController: () => ({
      status: async () => {
        serviceCalls.status();
        return {
          state: serviceCalls.statusState,
          version: null,
          listenUrl: null,
          pid: null,
        };
      },
      relaunchRegistration: async () => ({ kind: "registered" }),
      stopForRestart: async () => {
        serviceCalls.stop();
        throw new Error("unexpected stop for activation");
      },
      stop: async (...args: unknown[]) => serviceCalls.stop(...args),
      install: async (...args: unknown[]) => serviceCalls.install(...args),
      start: async (...args: unknown[]) => serviceCalls.start(...args),
      relaunchAfterRestart: async (...args: unknown[]) =>
        serviceCalls.relaunch(...args),
      hostStartAdoptionLabel: async () => "test-host-start",
      retireCompetingRegistration: async () => ({ kind: "not-applicable" }),
    }),
  };
});

vi.mock("../../host/pid-metadata", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/pid-metadata")>();
  const readFixture = () =>
    actual.readHostPidMetadataEvidenceAt(
      join(hostHome(), "pid.json"),
      "production",
    );
  return {
    ...actual,
    readHostPidMetadataEvidence: readFixture,
    readHostPidMetadata: async () => {
      const evidence = await readFixture();
      return evidence.kind === "read" ? evidence.metadata : null;
    },
  };
});

vi.mock("../../host/host-start-adoption", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../host/host-start-adoption")>();
  return {
    ...actual,
    publishHostStartAdoption: async () => ({
      waitForSpawn: async () => undefined,
      cancel: async () => undefined,
    }),
  };
});

import {
  acquireUpdateAttemptLock,
  commitAttemptMutation,
  updateAttemptRecordPath,
  type HostUpdateAttemptClaimBaseline,
  type HostUpdateAttemptIdentity,
} from "@traycer-clients/shared/host-update";
import { readUpdateAttemptRecord as readAttemptDirect } from "@traycer-clients/shared/host-update/store";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import { EPIC_STATE_DIRNAME } from "../../host/chat-store-survey";
import {
  readHostInstallRecord,
  writeHostInstallRecord,
} from "../../manifest/host-install";
import { readHostPidMetadata } from "../../host/pid-metadata";
import { currentHostPlatformKey } from "../../registry";
import { CliError } from "../../runner/errors";
import {
  setWindowsDefinitionDepsForTests,
  setWindowsTaskHiddenProbeForTests,
  setWindowsTaskUserSidReaderForTests,
  buildScheduledTaskXml,
  windowsRedefinedTaskXml,
} from "../../service/platforms/windows";
import { wellKnownCliBinaryPath } from "../../store/well-known-cli";
import { cliInstallHomeDir } from "../../store/paths";
import { serviceLabelFor } from "../../service/label";
import { ensureHost } from "../../host/ensure";
import {
  resolveHostStartTarget,
  defaultResolveHostStartTargetDeps,
} from "../host-start";
import { buildHostUpdateCommand } from "../host-update";
import { buildHostInstallCommand } from "../host-install";

const ENV = "production";
const INSTALLED_LABEL =
  "local-traycer-host-macos-arm64.tar.gz-2026-11-01T07-54-28-844Z";
const INSTALLED_SHA = "1".repeat(64);
const TARGET_SHA = "2".repeat(64);

interface InstalledFixture {
  readonly runtimeVersion: string | null;
  readonly sidecar: Record<string, unknown> | null;
  readonly archiveSha256: string;
}

async function writeInstall(
  fixture: InstalledFixture,
  version: string,
  source: HostInstallRecord["source"],
  signatureKeyId: string,
): Promise<void> {
  const runtimeDir = join(hostHome(), "install", "host-runtime");
  mkdirSync(runtimeDir, { recursive: true });
  writeFileSync(join(runtimeDir, "traycer-host"), "installed bytes");
  if (fixture.sidecar !== null) {
    writeFileSync(
      join(runtimeDir, "version.json"),
      JSON.stringify(fixture.sidecar),
    );
  }
  const record: HostInstallRecord = {
    installId: randomUUID(),
    version,
    runtimeVersion: fixture.runtimeVersion,
    platform: "darwin",
    arch: "arm64",
    installedAt: "2026-11-01T07:54:30.662Z",
    source,
    archiveSha256: fixture.archiveSha256,
    signatureVerifiedAt: "2026-11-01T07:54:28.844Z",
    signatureKeyId,
    sizeBytes: 1,
    executablePath: join(runtimeDir, "traycer-host"),
    executableSha256: null,
  };
  await writeHostInstallRecord(ENV, record);
}

/**
 * The record and tree `host install --from` leaves on disk. A record with no
 * `runtimeVersion` beside a versioned sidecar is what an older CLI left.
 */
async function writeSideLoadedInstall(
  fixture: InstalledFixture,
): Promise<void> {
  await writeInstall(
    fixture,
    INSTALLED_LABEL,
    { kind: "local-file", value: "dl/traycer-host.tar.gz" },
    "local-file:unsigned",
  );
}

async function writeRegistryInstall(
  version: string,
  storeFormats: { readonly chatDb: number },
): Promise<void> {
  await writeInstall(
    {
      runtimeVersion: version,
      sidecar: { version, storeFormats },
      archiveSha256: INSTALLED_SHA,
    },
    version,
    { kind: "registry", value: version },
    "fake-key-id",
  );
}

async function writeStampedChatDb(
  epicId: string,
  schemaVersion: number,
): Promise<void> {
  const dir = join(hostHome(), EPIC_STATE_DIRNAME, epicId, "chat");
  mkdirSync(dir, { recursive: true });
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(dir, "chat.db"));
  try {
    db.exec(
      "CREATE TABLE chat_db_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    );
    db.prepare("INSERT INTO chat_db_meta (key, value) VALUES (?, ?)").run(
      "schema_version",
      String(schemaVersion),
    );
  } finally {
    db.close();
  }
}

function writeUnreadableChatDb(epicId: string): void {
  const dir = join(hostHome(), EPIC_STATE_DIRNAME, epicId, "chat");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "chat.db"), "not a sqlite file");
}

interface TargetFixture {
  readonly version: string;
  readonly storeFormats: { readonly chatDb: number } | null;
  readonly archiveSha256: string;
  readonly sidecar: Record<string, unknown> | null;
}

/** A real archive, so staging extracts it and reads its sidecar. */
function writeTargetArchive(target: TargetFixture): string {
  const treeDir = join(sandbox.root, "archive-tree", randomUUID());
  const runtimeDir = join(treeDir, "host-runtime");
  mkdirSync(runtimeDir, { recursive: true });
  const executable =
    process.platform === "win32" ? "traycer-host.exe" : "traycer-host";
  writeRuntimeDependencies(runtimeDir, {
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
  });
  writeFileSync(join(runtimeDir, executable), "target bytes", { mode: 0o755 });
  if (target.sidecar !== null) {
    writeFileSync(
      join(runtimeDir, "version.json"),
      JSON.stringify(target.sidecar),
    );
  }
  const archiveDir = join(sandbox.root, "archives", randomUUID());
  mkdirSync(archiveDir, { recursive: true });
  const archivePath = join(archiveDir, "traycer-host.tar.gz");
  execFileSync("tar", ["-czf", archivePath, "-C", treeDir, "host-runtime"]);
  return archivePath;
}

const downloadStarts = vi.fn();

function publish(target: TargetFixture): void {
  const asset: HostPlatformAsset = {
    available: true,
    unavailableReason: null,
    url: `https://example.com/${target.version}/traycer-host.tar.gz`,
    sizeBytes: 1,
    sha256: target.archiveSha256,
    signatureUrl: `https://example.com/${target.version}/traycer-host.minisig`,
    signatureAlgorithm: "minisign",
    publicKeyId: "fake-key-id",
  };
  const entry: HostVersionEntry = {
    version: target.version,
    releasedAt: "2026-11-01T06:35:57.677Z",
    releaseNotesUrl: "https://example.com/notes",
    yanked: false,
    deprecationReason: null,
    requiredCliVersion: null,
    minimumEpoch: null,
    storeFormats: target.storeFormats,
    platforms: { [currentHostPlatformKey()]: asset },
  };
  const manifest: HostVersionsManifest = {
    schemaVersion: 1,
    generatedAt: "2026-11-01T06:36:16.580Z",
    latest: target.version,
    versions: [entry],
  };
  registry.fetchText.mockResolvedValue(JSON.stringify(manifest));
  registry.client = {
    fetchManifest: async () => manifest,
    resolveAsset: async () => ({ entry, asset }),
    downloadAndVerify: async () => {
      downloadStarts();
      return {
        archivePath: writeTargetArchive(target),
        archiveSha256: target.archiveSha256,
        signatureKeyId: "fake-key-id",
        signatureVerifiedAt: "2026-11-01T08:00:00.000Z",
      };
    },
  };
}

/** Simulate the early gate's manifest read timing out. */
function manifestReadTimesOut(): void {
  registry.fetchText.mockRejectedValue(new Error("watchdog expired"));
}

const logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

function context(): CommandContext {
  return {
    runtime: {
      json: false,
      quiet: true,
      noProgress: true,
      noBootstrap: false,
      nonInteractive: true,
      environment: ENV,
      logger,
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

async function installRelease(version: string): Promise<void> {
  await install(version, null);
}

async function install(
  version: string,
  fromPath: string | null,
): Promise<void> {
  await installCommand(version, fromPath, "terminal")(context());
}

function installCommand(
  version: string,
  fromPath: string | null,
  profile: "terminal" | "desktop-mac" | "desktop-service",
) {
  const desktop = profile !== "terminal";
  return buildHostInstallCommand({
    team: null,
    versionRequest: version,
    fromPath,
    bundledPath: null,
    enableLinger: false,
    allowSelfInvocation: false,
    noServiceRegister: profile !== "desktop-service",
    ifIdle: profile === "desktop-service",
    force: false,
    acceptStoreFormatLoss: false,
    attemptAdoption: null,
    lifecycleOrigin: desktop ? "desktop" : "terminal",
  });
}

async function refusalOf(version: string): Promise<CliError> {
  const refusal: unknown = await installRelease(version).then(
    () => null,
    (err: unknown) => err,
  );
  if (!(refusal instanceof CliError)) {
    throw new Error(`expected a refusal, got ${String(refusal)}`);
  }
  expect(refusal.code).toBe("E_HOST_STORE_FORMAT_FLOOR");
  return refusal;
}

async function expectInstalledFromRegistry(version: string): Promise<void> {
  await expect(readHostInstallRecord(ENV)).resolves.toMatchObject({
    version,
    source: { kind: "registry", value: version },
  });
}

const RC2 = "1.5.2-rc.2";
const STAMP_OFF_LADDER = "staging.1783550586518.bb8c937d9";
const RC2_SIDECAR = { version: RC2, storeFormats: { chatDb: 22 } };
const SETTINGS_PIN = "2.0.0";
const SETTINGS_PIN_SIDECAR = {
  version: SETTINGS_PIN,
  storeFormats: { chatDb: 22 },
};
const INSTALLED_FOR_PIN = "2.1.0";
const WAITING_STAGE_VERSION = "2.2.0";
const WAITING_STAGE_FINGERPRINT = "parked-stage-2.2.0";

interface SeededPark {
  readonly identity: HostUpdateAttemptIdentity;
  readonly targetVersion: string;
  readonly continuation: "resume-apply" | "activate";
  readonly claim: HostUpdateAttemptClaimBaseline;
}

function settingsPinTarget(): TargetFixture {
  return {
    version: SETTINGS_PIN,
    storeFormats: { chatDb: 22 },
    archiveSha256: TARGET_SHA,
    sidecar: SETTINGS_PIN_SIDECAR,
  };
}

async function seedPark(
  phase: "waiting-for-work" | "waiting-to-activate",
): Promise<SeededPark> {
  const installed = await readHostInstallRecord(ENV);
  if (installed === null) throw new Error("pin fixture install is missing");
  const continuation =
    phase === "waiting-for-work" ? "resume-apply" : "activate";
  const targetVersion =
    phase === "waiting-for-work" ? WAITING_STAGE_VERSION : installed.version;
  const claim: HostUpdateAttemptClaimBaseline = {
    installedVersion: installed.version,
    installGeneration: encodeInstallGeneration(installed),
    stageFingerprint:
      phase === "waiting-for-work" ? WAITING_STAGE_FINGERPRINT : null,
    allowDowngrade: false,
    acceptStoreFormatLoss: false,
  };
  const acquired = await acquireUpdateAttemptLock({
    hostHomeDir: hostHome(),
    reason: "seed-settings-pin-park",
    waitMs: 0,
    pollIntervalMs: 10,
  });
  if (acquired.kind !== "acquired") {
    throw new Error(`could not seed settings pin park: ${acquired.kind}`);
  }
  try {
    const created = await commitAttemptMutation({
      handle: acquired.handle,
      intent: {
        kind: "create",
        request: {
          targetVersion,
          trigger: "manual",
          action: "start",
          expected: null,
          newAttemptId: randomUUID(),
          initialPhase: phase === "waiting-for-work" ? "preparing" : "applying",
          initialContinuation: null,
          claim,
          nowIso: "2026-11-01T08:00:00.000Z",
        },
      },
    });
    if (created.kind !== "committed") {
      throw new Error(`could not create settings pin attempt: ${created.kind}`);
    }
    const parked = await commitAttemptMutation({
      handle: acquired.handle,
      intent: {
        kind: "advance",
        held: created.identity,
        advance: {
          phase,
          continuation,
          progress: null,
          error: null,
          claimRefresh: null,
          verification: null,
          nowIso: "2026-11-01T08:00:01.000Z",
        },
      },
    });
    if (parked.kind !== "committed") {
      throw new Error(`could not park settings pin attempt: ${parked.kind}`);
    }
    return { identity: parked.identity, targetVersion, continuation, claim };
  } finally {
    await acquired.handle.release();
  }
}

async function seedActiveAttempt(): Promise<void> {
  const installed = await readHostInstallRecord(ENV);
  if (installed === null) throw new Error("pin fixture install is missing");
  const claim: HostUpdateAttemptClaimBaseline = {
    installedVersion: installed.version,
    installGeneration: encodeInstallGeneration(installed),
    stageFingerprint: WAITING_STAGE_FINGERPRINT,
    allowDowngrade: false,
    acceptStoreFormatLoss: false,
  };
  const acquired = await acquireUpdateAttemptLock({
    hostHomeDir: hostHome(),
    reason: "seed-active-settings-pin-attempt",
    waitMs: 0,
    pollIntervalMs: 10,
  });
  if (acquired.kind !== "acquired") {
    throw new Error(`could not seed active attempt: ${acquired.kind}`);
  }
  try {
    const created = await commitAttemptMutation({
      handle: acquired.handle,
      intent: {
        kind: "create",
        request: {
          targetVersion: WAITING_STAGE_VERSION,
          trigger: "manual",
          action: "start",
          expected: null,
          newAttemptId: randomUUID(),
          initialPhase: "applying",
          initialContinuation: null,
          claim,
          nowIso: "2026-11-01T08:00:00.000Z",
        },
      },
    });
    if (created.kind !== "committed") {
      throw new Error(`could not create active attempt: ${created.kind}`);
    }
  } finally {
    await acquired.handle.release();
  }
}

function compatibleTarget(): TargetFixture {
  return {
    ...settingsPinTarget(),
    version: INSTALLED_FOR_PIN,
    sidecar: {
      ...SETTINGS_PIN_SIDECAR,
      version: INSTALLED_FOR_PIN,
      teamCustody: 1,
    },
    archiveSha256: INSTALLED_SHA,
  };
}

function prepareServiceCli(): void {
  const cli = wellKnownCliBinaryPath(ENV);
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(cli, "registered CLI", { mode: 0o755 });
}

const provisionProgress = vi.fn();
const ensure = (versionRequest: string, force: boolean) =>
  ensureHost({
    runtime: context().runtime,
    versionRequest,
    fromPath: null,
    enableLinger: false,
    allowSelfInvocation: false,
    noServiceRegister: false,
    force,
    acceptStoreFormatLoss: true,
    yankLookup: { isVersionYanked: async () => false },
    keepInstalled: false,
    onProgress: provisionProgress,
    beforeMutate: null,
    beforeLifecycleMutation: null,
    adoption: undefined,
    lifecycleOrigin: "terminal",
  });

describe("team recovery across installation and activation", () => {
  it.each(["not-installed", "stopped"] as const)(
    "refuses retained host repair before OS registration or start (%s)",
    async (status) => {
      publish(settingsPinTarget());
      await installRelease(SETTINGS_PIN);
      writeFileSync(
        join(hostHome(), "team-recovery.json"),
        JSON.stringify({ state: { kind: "pending" } }),
      );
      serviceCalls.statusState = status;
      prepareServiceCli();
      provisionProgress.mockClear();
      await expect(ensure(SETTINGS_PIN, false)).rejects.toMatchObject({
        code: "E_HOST_STORE_FORMAT_FLOOR",
      });
      expect(provisionProgress).not.toHaveBeenCalledWith(
        expect.objectContaining({
          message: "repairing host service definition and retrying start",
        }),
      );
      expect(serviceCalls.start).not.toHaveBeenCalled();
      expect(serviceCalls.install).not.toHaveBeenCalled();
    },
  );

  async function holdWithLegacyBackup(): Promise<string> {
    publish(settingsPinTarget());
    await installRelease(SETTINGS_PIN);
    const aside = join(hostHome(), "install.old-123");
    renameSync(join(hostHome(), "install"), aside);
    writeFileSync(
      join(hostHome(), "team-recovery.json"),
      JSON.stringify({ state: { kind: "pending" } }),
    );
    return aside;
  }

  it("keeps the torn record and held backup until the user sets the damaged install aside", async () => {
    const aside = await holdWithLegacyBackup();
    const install = join(hostHome(), "install");
    mkdirSync(install);
    const torn = '{"installId":';
    writeFileSync(join(install, "install.json"), torn);
    const archive = writeTargetArchive(compatibleTarget());
    const repair = () =>
      installCommand("latest", archive, "terminal")(context());
    await expect(repair()).rejects.toMatchObject({
      code: "E_HOST_INSTALL_RECORD_INVALID",
    });
    expect(readFileSync(join(install, "install.json"), "utf8")).toBe(torn);
    expect(existsSync(join(aside, "install.json"))).toBe(true);
    renameSync(install, join(hostHome(), "damaged-install"));
    await repair();
    expect((await readHostInstallRecord(ENV))?.runtimeVersion).toBe(
      INSTALLED_FOR_PIN,
    );
    expect(existsSync(aside)).toBe(false);
  });

  it("keeps the skipped backup through three refused installs after restoring a compatible predecessor", async () => {
    publish(compatibleTarget());
    await installRelease(INSTALLED_FOR_PIN);
    const saved = join(hostHome(), "saved");
    renameSync(join(hostHome(), "install"), saved);
    const aside = await holdWithLegacyBackup();
    renameSync(saved, join(hostHome(), "install.old-100"));
    const record = join(aside, "install.json");
    const original = readFileSync(record);
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(installRelease(SETTINGS_PIN)).rejects.toMatchObject({
        code: "E_HOST_STORE_FORMAT_FLOOR",
      });
      await expectInstalledFromRegistry(INSTALLED_FOR_PIN);
      expect(readFileSync(record)).toEqual(original);
    }
    publish(compatibleTarget());
    await installRelease(INSTALLED_FOR_PIN);
    await expectInstalledFromRegistry(INSTALLED_FOR_PIN);
    expect(existsSync(aside)).toBe(false);
  });

  it("repairs from a compatible archive past a held legacy backup", async () => {
    const aside = await holdWithLegacyBackup();
    await expect(installRelease(SETTINGS_PIN)).rejects.toMatchObject({
      code: "E_HOST_STORE_FORMAT_FLOOR",
    });
    expect(existsSync(join(aside, "install.json"))).toBe(true);
    publish(compatibleTarget());
    await installRelease(INSTALLED_FOR_PIN);
    await expectInstalledFromRegistry(INSTALLED_FOR_PIN);
    expect(existsSync(aside)).toBe(false);
  });

  it("refuses an older release through ensure and provision after a failed first boot", async () => {
    const journal = join(hostHome(), "team-recovery.json");
    const pending = JSON.stringify({ state: { kind: "pending" } });
    publish(compatibleTarget());
    prepareServiceCli();
    serviceCalls.install.mockImplementationOnce(() => {
      writeFileSync(journal, pending);
      throw new Error("first boot failed");
    });
    await expect(ensure(INSTALLED_FOR_PIN, true)).resolves.toMatchObject({
      action: "installed",
      running: false,
      postSwapError: "first boot failed",
    });
    const installed = await readHostInstallRecord(ENV);
    if (!installed) throw new Error("missing first install");
    const sidecar = join(dirname(installed.executablePath), "version.json");
    const manifest = readFileSync(sidecar);
    publish(settingsPinTarget());
    await expect(ensure(SETTINGS_PIN, true)).rejects.toMatchObject({
      code: "E_HOST_STORE_FORMAT_FLOOR",
      details: { verdict: "team-custody" },
    });
    expect(await readHostInstallRecord(ENV)).toEqual(installed);
    expect(readFileSync(sidecar)).toEqual(manifest);
    expect(readFileSync(journal, "utf8")).toBe(pending);
    expect(serviceCalls.install).toHaveBeenCalledOnce();
  });

  it("rechecks a journal that becomes pending after placement and before activation", async () => {
    await writeRegistryInstall(INSTALLED_FOR_PIN, { chatDb: 22 });
    const journal = join(hostHome(), "team-recovery.json");
    copyFileSync(
      new URL(
        "../../host/__tests__/fixtures/team-recovery.json",
        import.meta.url,
      ),
      journal,
    );
    publish(settingsPinTarget());
    await installRelease(SETTINGS_PIN);
    await expectInstalledFromRegistry(SETTINGS_PIN);
    const installed = await readHostInstallRecord(ENV);
    if (!installed) throw new Error("missing placed install");
    // A bytes-only install leaves the previous process serving this home.
    writeFileSync(
      join(hostHome(), "pid.json"),
      JSON.stringify({
        pid: process.pid,
        hostId: "test-host",
        version: INSTALLED_FOR_PIN,
        websocketUrl: "ws://127.0.0.1:1/rpc",
        startedAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    const pending = JSON.stringify({ state: { kind: "pending" } });
    writeFileSync(journal, pending);
    const activate = buildHostUpdateCommand({
      versionRequest: SETTINGS_PIN,
      allowDowngrade: true,
      force: true,
      acceptStoreFormatLoss: true,
      intent: null,
      expectAttempt: null,
      expectGeneration: null,
      expectSequence: null,
      ackNonce: null,
    });

    await expect(activate(context())).rejects.toMatchObject({
      code: "E_HOST_STORE_FORMAT_FLOOR",
      details: { verdict: "team-custody" },
    });
    expect(serviceCalls.stop).not.toHaveBeenCalled();
    expect(serviceCalls.relaunch).not.toHaveBeenCalled();
    expect(downloadStarts).toHaveBeenCalledOnce();
    expect(await readHostInstallRecord(ENV)).toEqual(installed);
    expect(readFileSync(installed.executablePath, "utf8")).toBe("target bytes");
    expect(readFileSync(journal, "utf8")).toBe(pending);
  });
});

describe("Desktop Settings compatibility pin over an update attempt", () => {
  it.each([
    "explicit",
    "latest",
    "local",
    "desktop-mac",
    "desktop-service",
  ] as const)(
    "protects a pending team recovery before %s replaces the install",
    async (route) => {
      await writeRegistryInstall(INSTALLED_FOR_PIN, { chatDb: 22 });
      publish(settingsPinTarget());
      const installed = await readHostInstallRecord(ENV);
      if (!installed) throw new Error("missing install");
      const bytes = readFileSync(installed.executablePath);
      writeFileSync(
        join(hostHome(), "team-recovery.json"),
        JSON.stringify({ state: { kind: "pending" } }),
      );
      macInstall.enabled = route === "desktop-mac";
      serviceCalls.statusState = "running";
      const command = installCommand(
        route === "latest" || route === "local" ? "latest" : SETTINGS_PIN,
        route === "local" ? writeTargetArchive(settingsPinTarget()) : null,
        route === "desktop-mac" || route === "desktop-service"
          ? route
          : "terminal",
      );
      await expect(command(context())).rejects.toMatchObject({
        code: "E_HOST_STORE_FORMAT_FLOOR",
      });
      expect(serviceCalls.stop).not.toHaveBeenCalled();
      expect(await readHostInstallRecord(ENV)).toEqual(installed);
      expect(readFileSync(installed.executablePath)).toEqual(bytes);
    },
  );

  it.each(["stop", "swap"] as const)(
    "keeps the compatible predecessor when recovery starts at %s",
    async (edge) => {
      publish(compatibleTarget());
      await installRelease(INSTALLED_FOR_PIN);
      publish(settingsPinTarget());
      serviceCalls.statusState = "running";
      const hold = () =>
        writeFileSync(
          join(hostHome(), "team-recovery.json"),
          JSON.stringify({ state: { kind: "departing" } }),
        );
      if (edge === "stop") serviceCalls.stop.mockImplementationOnce(hold);
      const progress: CommandContext["progress"] = (info) => {
        if (edge === "swap" && info.stage === "swap") hold();
      };
      await expect(
        installCommand(
          SETTINGS_PIN,
          null,
          edge === "stop" ? "desktop-service" : "terminal",
        )({ ...context(), progress }),
      ).rejects.toMatchObject({
        code: "E_HOST_STORE_FORMAT_FLOOR",
        details: { verdict: "team-custody" },
      });
      const target = await resolveHostStartTarget(
        { environment: ENV, cwd: null },
        defaultResolveHostStartTargetDeps,
      );
      expect(target.record.version).toBe(INSTALLED_FOR_PIN);
      expect(serviceCalls.stop).toHaveBeenCalledTimes(edge === "stop" ? 1 : 0);
      expect(serviceCalls.relaunch).toHaveBeenCalledTimes(
        edge === "stop" ? 1 : 0,
      );
    },
  );

  it("allows an older runtime with team recovery while the journal is damaged", async () => {
    await writeRegistryInstall(INSTALLED_FOR_PIN, { chatDb: 22 });
    publish({
      ...settingsPinTarget(),
      sidecar: { ...SETTINGS_PIN_SIDECAR, teamCustody: 1 },
    });
    writeFileSync(join(hostHome(), "team-recovery.json"), "{");
    await installCommand(SETTINGS_PIN, null, "terminal")(context());
    await expectInstalledFromRegistry(SETTINGS_PIN);
  });

  it("refuses an active attempt and preserves the installed bytes and record", async () => {
    await writeRegistryInstall(INSTALLED_FOR_PIN, { chatDb: 22 });
    publish(settingsPinTarget());
    await seedActiveAttempt();
    const installed = await readHostInstallRecord(ENV);
    if (installed === null) throw new Error("pin fixture install is missing");
    const installRecordPath = join(hostHome(), "install", "install.json");
    const attemptPath = updateAttemptRecordPath(hostHome());
    const installedBytes = readFileSync(installed.executablePath);
    const installRecordBytes = readFileSync(installRecordPath, "utf8");
    const attemptBytes = readFileSync(attemptPath, "utf8");

    await expect(
      installCommand(SETTINGS_PIN, null, "desktop-mac")(context()),
    ).rejects.toMatchObject({ code: "E_HOST_UPDATE_ATTEMPT_ACTIVE" });

    expect(downloadStarts).not.toHaveBeenCalled();
    expect(readFileSync(installed.executablePath)).toEqual(installedBytes);
    expect(readFileSync(installRecordPath, "utf8")).toBe(installRecordBytes);
    expect(readFileSync(attemptPath, "utf8")).toBe(attemptBytes);
  });

  it.skipIf(process.platform === "win32")(
    "refuses an install over a parked activation and keeps the park and install intact",
    async () => {
      await writeRegistryInstall(INSTALLED_FOR_PIN, { chatDb: 22 });
      publish(settingsPinTarget());
      const park = await seedPark("waiting-to-activate");
      macInstall.enabled = true;
      const installed = await readHostInstallRecord(ENV);
      if (installed === null) throw new Error("pin fixture install is missing");
      const installRecordPath = join(hostHome(), "install", "install.json");
      const attemptPath = updateAttemptRecordPath(hostHome());
      const installedBytes = readFileSync(installed.executablePath);
      const installRecordBytes = readFileSync(installRecordPath, "utf8");
      const attemptBytes = readFileSync(attemptPath, "utf8");
      serviceCalls.stop.mockClear();
      serviceCalls.start.mockClear();
      await expect(
        installCommand(SETTINGS_PIN, null, "desktop-mac")(context()),
      ).rejects.toMatchObject({ code: "E_HOST_UPDATE_ATTEMPT_ACTIVE" });

      expect(readFileSync(installed.executablePath)).toEqual(installedBytes);
      expect(readFileSync(installRecordPath, "utf8")).toBe(installRecordBytes);
      expect(readFileSync(attemptPath, "utf8")).toBe(attemptBytes);
      expect(await readAttemptDirect(hostHome())).toMatchObject({
        kind: "valid",
        value: {
          attemptId: park.identity.attemptId,
          phase: "waiting-to-activate",
          execution: "parked",
          continuation: "activate",
        },
      });
      expect(serviceCalls.stop).not.toHaveBeenCalled();
      expect(serviceCalls.install).not.toHaveBeenCalled();
      expect(serviceCalls.start).not.toHaveBeenCalled();
      expect(serviceCalls.relaunch).not.toHaveBeenCalled();
    },
  );
});

beforeEach(() => {
  sandbox.root = mkdtempSync(join(tmpdir(), "store-floor-provenance-"));
  macInstall.enabled = false;
  serviceCalls.statusState = "stopped";
  serviceCalls.status.mockReset();
  serviceCalls.stop.mockReset();
  serviceCalls.install.mockReset();
  serviceCalls.start.mockReset();
  serviceCalls.relaunch.mockReset();
  registry.client = null;
  registry.fetchText.mockReset();
  downloadStarts.mockReset();
  logger.info.mockClear();
});

afterEach(() => {
  rmSync(sandbox.root, { recursive: true, force: true });
});

describe("Windows bytes-only fresh install", () => {
  const query = vi.fn();
  const caller = "S-1-5-21-111-222-333-1001";

  beforeEach(() => {
    windowsInstall.enabled = true;
    query.mockReset().mockResolvedValue({ kind: "absent" });
    setWindowsTaskUserSidReaderForTests(() => caller);
    setWindowsTaskHiddenProbeForTests(async () => false);
    const cli = async () => {
      throw new Error("unexpected launch resolution");
    };
    setWindowsDefinitionDepsForTests({
      queryTaskXml: query,
      predictCli: cli,
      resolveCli: cli,
    });
  });

  afterEach(() => {
    windowsInstall.enabled = false;
    setWindowsDefinitionDepsForTests(null);
    setWindowsTaskHiddenProbeForTests(null);
    setWindowsTaskUserSidReaderForTests(null);
  });

  function archive(): string {
    return writeTargetArchive({
      version: RC2,
      storeFormats: { chatDb: 22 },
      archiveSha256: TARGET_SHA,
      sidecar: RC2_SIDECAR,
    });
  }

  async function registerCanonicalTask(): Promise<void> {
    const label = serviceLabelFor(ENV);
    const cli = {
      command: join(cliInstallHomeDir(ENV), "bin", "traycer.exe"),
      args: [],
    };
    mkdirSync(dirname(cli.command), { recursive: true });
    writeFileSync(cli.command, "fixture cli", { mode: 0o755 });
    const xml = buildScheduledTaskXml(
      { label, cli, windowsBootRunLevel: null },
      caller,
      true,
    );
    query.mockResolvedValue({
      kind: "xml",
      xml: windowsRedefinedTaskXml(xml, {
        command: cli.command,
        argumentsLine: '"host" "start"',
      }),
    });
  }

  it("promotes the local archive in a fresh slot without a service mutation", async () => {
    await install("latest", archive());

    const installed = await readHostInstallRecord(ENV);
    expect(installed).toMatchObject({
      runtimeVersion: RC2,
      source: { kind: "local-file" },
    });
    expect(readFileSync(installed?.executablePath ?? "", "utf8")).toBe(
      "target bytes",
    );
    expect(query).toHaveBeenCalled();
  });

  it("refuses a task that becomes unreadable at the swap and discards the prepared install", async () => {
    const progress: CommandContext["progress"] = (info) => {
      if (info.stage === "swap") {
        query.mockResolvedValue({ kind: "failed", reason: "unreadable" });
      }
    };
    await expect(
      installCommand(
        "latest",
        archive(),
        "terminal",
      )({ ...context(), progress }),
    ).rejects.toMatchObject({
      code: "E_INVALID_ARGUMENT",
      details: { evidence: "scheduled-task" },
    });
    await expect(readHostInstallRecord(ENV)).resolves.toBeNull();
    expect(existsSync(join(hostHome(), "install"))).toBe(false);
    expect(readdirSync(join(hostHome(), "install-staging"))).toEqual([]);
  });

  it.each([
    ["install-record", "install/install.json"],
    ["install-directory", "install/host.exe"],
    ["pid-record", "pid.json"],
    ["holder-record", "holder.json"],
  ])("refuses when the slot contains a %s", async (evidence, file) => {
    const path = join(hostHome(), file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "fixture");
    await expect(install("latest", archive())).rejects.toMatchObject({
      code: "E_INVALID_ARGUMENT",
      details: { evidence },
    });
    expect(readFileSync(path, "utf8")).toBe("fixture");
    expect(query).not.toHaveBeenCalled();
  });

  it("leaves an interrupted swap's recovery copy in place", async () => {
    await install("latest", archive());
    const target = join(hostHome(), "install");
    const aside = `${target}.old-123`;
    const record = readFileSync(join(target, "install.json"), "utf8");
    renameSync(target, aside);

    await expect(install("latest", archive())).rejects.toMatchObject({
      code: "E_INVALID_ARGUMENT",
      details: { evidence: "install-aside" },
    });
    expect(readFileSync(join(aside, "install.json"), "utf8")).toBe(record);
    await expect(readHostInstallRecord(ENV)).resolves.toBeNull();
  });

  it.each([
    {
      kind: "xml",
      xml: `<Principals><Principal><UserId>${caller}</UserId></Principal></Principals>`,
    },
    { kind: "failed", reason: "unreadable" },
  ])("refuses a scheduled task with a $kind ownership read", async (answer) => {
    query.mockResolvedValue(answer);
    await expect(install("latest", archive())).rejects.toMatchObject({
      code: "E_INVALID_ARGUMENT",
      details: { evidence: "scheduled-task" },
    });
    await expect(readHostInstallRecord(ENV)).resolves.toBeNull();
  });

  it("rejects a canonical same-account task before creating the host home or staging root", async () => {
    await registerCanonicalTask();
    expect(existsSync(hostHome())).toBe(false);

    await expect(install("latest", archive())).rejects.toMatchObject({
      code: "E_INVALID_ARGUMENT",
      details: { evidence: "scheduled-task" },
    });

    expect(query).toHaveBeenCalledTimes(1);
    expect(downloadStarts).not.toHaveBeenCalled();
    expect(existsSync(hostHome())).toBe(false);
    expect(existsSync(join(hostHome(), "install-staging"))).toBe(false);
  });
});

describe("host install --release over a side-loaded install", () => {
  it("judges the installed side by its runtime version, not its label, so the same release needs no manifest read", async () => {
    await writeSideLoadedInstall({
      runtimeVersion: RC2,
      sidecar: RC2_SIDECAR,
      archiveSha256: INSTALLED_SHA,
    });
    await writeStampedChatDb("epic-at-22", 22);
    publish({
      version: RC2,
      storeFormats: { chatDb: 22 },
      archiveSha256: TARGET_SHA,
      sidecar: RC2_SIDECAR,
    });

    await installRelease(RC2);

    expect(registry.fetchText).not.toHaveBeenCalled();
    await expectInstalledFromRegistry(RC2);
  });

  it("places a side-loaded build with no sidecar through its runtime version, past an unreadable store", async () => {
    // Table-covered, so its runtime version alone places both sides at 9. Its
    // label places nothing, and the walk would refuse on the unreadable store.
    const version = "1.3.0-rc.4";
    await writeSideLoadedInstall({
      runtimeVersion: version,
      sidecar: null,
      archiveSha256: INSTALLED_SHA,
    });
    writeUnreadableChatDb("epic-unreadable");
    publish({
      version,
      storeFormats: null,
      archiveSha256: TARGET_SHA,
      sidecar: { version },
    });

    await installRelease(version);

    await expectInstalledFromRegistry(version);
  });

  it("proceeds when the manifest read gives up, judging the target at the commit tail", async () => {
    // A timeout cannot establish that the target publishes no formats.
    await writeSideLoadedInstall({
      runtimeVersion: null,
      sidecar: RC2_SIDECAR,
      archiveSha256: INSTALLED_SHA,
    });
    await writeStampedChatDb("epic-at-22", 22);
    publish({
      version: RC2,
      storeFormats: { chatDb: 22 },
      archiveSha256: TARGET_SHA,
      sidecar: RC2_SIDECAR,
    });
    manifestReadTimesOut();

    await installRelease(RC2);

    expect(downloadStarts).toHaveBeenCalledTimes(1);
    await expectInstalledFromRegistry(RC2);
  });

  it("answers from the staged registry entry when the gate's read gave up and the archive declares nothing", async () => {
    await writeSideLoadedInstall({
      runtimeVersion: null,
      sidecar: RC2_SIDECAR,
      archiveSha256: INSTALLED_SHA,
    });
    await writeStampedChatDb("epic-at-22", 22);
    publish({
      version: RC2,
      storeFormats: { chatDb: 22 },
      archiveSha256: TARGET_SHA,
      sidecar: { version: RC2 },
    });
    manifestReadTimesOut();

    await installRelease(RC2);

    await expectInstalledFromRegistry(RC2);
  });

  it("still refuses a real downgrade when the manifest read gives up, once the staged entry names the format", async () => {
    await writeSideLoadedInstall({
      runtimeVersion: RC2,
      sidecar: RC2_SIDECAR,
      archiveSha256: INSTALLED_SHA,
    });
    await writeStampedChatDb("epic-at-22", 22);
    publish({
      version: "1.5.1",
      storeFormats: { chatDb: 20 },
      archiveSha256: TARGET_SHA,
      sidecar: { version: "1.5.1" },
    });
    manifestReadTimesOut();

    const refusal = await refusalOf("1.5.1");

    expect(downloadStarts).toHaveBeenCalledTimes(1);
    expect(refusal.message).toContain("it reads agent data store format 20");
    await expect(readHostInstallRecord(ENV)).resolves.toMatchObject({
      version: INSTALLED_LABEL,
    });
  });

  it.each([
    [
      "off the ladder, over a registry install",
      STAMP_OFF_LADDER,
      { storeFormats: { chatDb: 20 } },
      async () => writeRegistryInstall("1.5.2", { chatDb: 22 }),
    ],
    [
      "above a registry install",
      "1.5.9",
      { storeFormats: { chatDb: 20 } },
      async () => writeRegistryInstall("1.5.2", { chatDb: 22 }),
    ],
    [
      "off the ladder and undeclaring, over a side-load",
      STAMP_OFF_LADDER,
      {},
      async () =>
        writeSideLoadedInstall({
          runtimeVersion: RC2,
          sidecar: RC2_SIDECAR,
          archiveSha256: INSTALLED_SHA,
        }),
    ],
  ])(
    "judges a deferred target by its catalog version when the archive's stamp is %s",
    async (_shape, stamp, declaration, install) => {
      await install();
      await writeStampedChatDb("epic-at-22", 22);
      publish({
        version: "1.5.1",
        storeFormats: { chatDb: 20 },
        archiveSha256: TARGET_SHA,
        sidecar: { version: stamp, ...declaration },
      });
      manifestReadTimesOut();

      const refusal = await refusalOf("1.5.1");

      expect(downloadStarts).toHaveBeenCalledTimes(1);
      expect(refusal.message).toContain("it reads agent data store format 20");
    },
  );

  it.each([
    [
      "undeclaring",
      {},
      "cannot tell which agent data store format 1.4.0 reads",
    ],
    [
      "declaring an older format",
      { storeFormats: { chatDb: 8 } },
      "it reads agent data store format 8",
    ],
  ])(
    "gives an archive stamped below its catalog version a vote when it is %s",
    async (_shape, declaration, reason) => {
      await writeRegistryInstall("1.3.0-rc.4", { chatDb: 9 });
      await writeStampedChatDb("epic-at-9", 9);
      publish({
        version: "1.4.0",
        storeFormats: null,
        archiveSha256: TARGET_SHA,
        sidecar: { version: "1.2.0", ...declaration },
      });

      const refusal = await refusalOf("1.4.0");

      expect(refusal.message).toContain(reason);
    },
  );

  it("judges a registry entry by its catalog version when the archive's stamp matches the install", async () => {
    await writeRegistryInstall("1.3.0-rc.4", { chatDb: 9 });
    await writeStampedChatDb("epic-at-9", 9);
    publish({
      version: "1.4.0",
      storeFormats: null,
      archiveSha256: TARGET_SHA,
      sidecar: { version: "1.3.0-rc.4" },
    });

    const refusal = await refusalOf("1.4.0");

    expect(refusal.message).toContain(
      "cannot tell which agent data store format 1.4.0 reads",
    );
  });

  it("keeps the version shortcut for a forward registry move whose archive carries no stamp", async () => {
    await writeRegistryInstall("1.5.2", { chatDb: 22 });
    await writeStampedChatDb("epic-at-22", 22);
    publish({
      version: "1.5.9",
      storeFormats: null,
      archiveSha256: TARGET_SHA,
      sidecar: null,
    });

    await installRelease("1.5.9");

    await expectInstalledFromRegistry("1.5.9");
  });

  it("lets a byte-identical archive through whatever the stores say", async () => {
    // Nothing else can clear this: no runtime version, no sidecar, and a store
    // that cannot be read.
    await writeSideLoadedInstall({
      runtimeVersion: null,
      sidecar: null,
      archiveSha256: INSTALLED_SHA,
    });
    writeUnreadableChatDb("epic-unreadable");
    publish({
      version: RC2,
      storeFormats: { chatDb: 22 },
      archiveSha256: INSTALLED_SHA,
      sidecar: { version: RC2 },
    });

    await installRelease(RC2);

    await expectInstalledFromRegistry(RC2);
    expect(logger.info).toHaveBeenCalledWith(
      "Host store-format floor cleared: the target is the installed archive",
      expect.objectContaining({ targetVersion: RC2 }),
    );
  });

  it("refuses a target that reads older than the stores, before any transfer, and says the chats are lost", async () => {
    await writeSideLoadedInstall({
      runtimeVersion: RC2,
      sidecar: RC2_SIDECAR,
      archiveSha256: INSTALLED_SHA,
    });
    await writeStampedChatDb("epic-at-22", 22);
    publish({
      version: "1.5.1",
      storeFormats: { chatDb: 20 },
      archiveSha256: TARGET_SHA,
      sidecar: null,
    });

    const refusal = await refusalOf("1.5.1");

    expect(downloadStarts).not.toHaveBeenCalled();
    expect(refusal.message).toBe(
      `host install: refusing to install host 1.5.1 over the installed ${RC2} (from a local archive) - it reads agent data store format 20, and 1 task on this machine carries a newer one (epic-at-22 at format 22). Those agents would be unreadable to it, and a host that meets a store it cannot open crash-loops rather than reporting it. Install a host that can read them instead, or rerun with --accept-store-format-loss to install it anyway and lose access to those agents.`,
    );
  });

  it("names the target, and promises no loss, when neither its entry nor its archive places it", async () => {
    await writeSideLoadedInstall({
      runtimeVersion: null,
      sidecar: RC2_SIDECAR,
      archiveSha256: INSTALLED_SHA,
    });
    await writeStampedChatDb("epic-at-22", 22);
    publish({
      version: RC2,
      storeFormats: null,
      archiveSha256: TARGET_SHA,
      sidecar: { version: RC2 },
    });

    const refusal = await refusalOf(RC2);

    expect(refusal.message).toBe(
      `host install: refusing to install host ${RC2} over the installed ${INSTALLED_LABEL} (from a local archive) - this CLI cannot tell which agent data store format ${RC2} reads (its registry entry publishes none, its archive declares no usable format, and it is newer than the versions this CLI has a built-in answer for), so it cannot be shown that those agents survive the swap. Install a host that can read them instead, or rerun with --accept-store-format-loss to install it anyway, which may lose access to those agents.`,
    );
  });

  it("names the installed side when nothing places it and a store cannot be read", async () => {
    await writeSideLoadedInstall({
      runtimeVersion: null,
      sidecar: null,
      archiveSha256: INSTALLED_SHA,
    });
    writeUnreadableChatDb("epic-unreadable");
    publish({
      version: RC2,
      storeFormats: { chatDb: 22 },
      archiveSha256: TARGET_SHA,
      sidecar: RC2_SIDECAR,
    });

    const refusal = await refusalOf(RC2);

    expect(refusal.details).toMatchObject({
      installedRecordVersion: INSTALLED_LABEL,
      installedRuntimeVersion: null,
      installedSource: "local-file",
      targetEntryRead: true,
    });
    expect(refusal.message).toBe(
      `host install: refusing to install host ${RC2} over the installed ${INSTALLED_LABEL} (from a local archive) - 1 task on this machine could not be read (epic-unreadable: chat.db could not be read), so it cannot be shown that those agents survive the swap. The installed side gave no answer either: its record says ${INSTALLED_LABEL}, no runtime version, from a local archive, and its files declare no usable store format. Install a host that can read them instead, or rerun with --accept-store-format-loss to install it anyway, which may lose access to those agents.`,
    );
  });

  it("says what the record does name when its runtime version places nothing", async () => {
    await writeSideLoadedInstall({
      runtimeVersion: RC2,
      sidecar: null,
      archiveSha256: INSTALLED_SHA,
    });
    writeUnreadableChatDb("epic-unreadable");
    publish({
      version: RC2,
      storeFormats: { chatDb: 22 },
      archiveSha256: TARGET_SHA,
      sidecar: RC2_SIDECAR,
    });

    const refusal = await refusalOf(RC2);

    expect(refusal.message).toContain(
      `its record says ${INSTALLED_LABEL}, runtime version ${RC2}, from a local archive`,
    );
  });
});
