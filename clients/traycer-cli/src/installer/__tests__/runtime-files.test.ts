import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { sqliteBindingPath, writeRuntimeFixture } from "./runtime-fixture";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  home: "",
  platform: "linux" as "linux" | "darwin" | "win32",
  arch: "x64" as "x64" | "arm64",
  events: [] as string[],
  busy: false,
  // Runs while the fake lifecycle stops the host.
  onVerify: null as (() => void) | null,
  onStop: null as (() => void) | null,
}));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return {
    ...actual,
    homedir: () => mocks.home || actual.tmpdir(),
    platform: () => mocks.platform,
    arch: () => mocks.arch,
  };
});

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  const hostHome = (): string => join(mocks.home, "host");
  return {
    ...actual,
    hostHomeDir: hostHome,
    hostInstallDir: () => join(hostHome(), "install"),
    hostInstallRecordPath: () => join(hostHome(), "install", "install.json"),
    hostStagingRoot: () => join(hostHome(), "install-staging"),
    hostStagedDir: () => join(hostHome(), "staged"),
    ensureHostHomeDir: async () => {
      mkdirSync(hostHome(), { recursive: true });
    },
  };
});

// The real probes would read this machine's service manager and processes.
vi.mock("../../service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../service")>()),
  serviceManagerMayRespawn: async () => false,
}));
vi.mock("../../host/pid-metadata", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../host/pid-metadata")>()),
  readHostPidMetadata: async () => null,
  publishedHostProcessGoneAsync: async () => false,
}));
vi.mock("../../host/busy-check", () => ({
  assertHostNotBusy: async () => {
    if (mocks.busy) throw new Error("busy");
  },
}));

vi.mock("../../service/install-lifecycle", () => ({
  createServiceInstallLifecycle: () => ({
    state: {
      priorState: "running",
      stoppedBeforeSwap: false,
      postSwapAction: "none",
      postSwapError: null,
      postSwapWarning: null,
    },
    lifecycle: fakeLifecycle(),
  }),
}));

function fakeLifecycle() {
  return {
    beforeSwap: async () => {
      mocks.events.push("stop");
      mocks.onStop?.();
    },
    beforeSwapCommit: async () => {},
    afterSwap: async () => {},
    restartAfterAbortedSwap: async () => {
      mocks.events.push("restart");
    },
    swapLockRecovery: null,
  };
}

import { applyHost } from "../apply";
import {
  commitInstallFromSource,
  currentInstallArch,
  currentInstallPlatform,
  NO_INSTALL_PHASE_HOOKS,
} from "../install";
import { reconcileHostStage } from "../stage-reconcile";
import { ungatedStoreFormatFloorEvidence } from "../../host/store-format-floor";
import {
  readHostInstallRecord,
  writeHostInstallRecord,
} from "../../manifest/host-install";
import {
  HOST_STAGED_RECORD_SCHEMA_VERSION,
  writeHostStagedRecordAt,
} from "../../manifest/host-staged";

const ENV = "production";
const PROGRAM_SHA = createHash("sha256").update("binary").digest("hex");

const DAMAGES = [
  "host-main.cjs",
  "node_modules",
  "node_modules/@appthreat/sqlite3",
  "node_modules/@appthreat/sqlite3/package.json",
  "node_modules/@appthreat/sqlite3/lib/sqlite3.js",
  "node_modules/@appthreat/sqlite3/lib/sqlite3-binding.js",
  "node_modules/node-gyp-build/index.js",
  "binding",
] as const;

function programName(): string {
  return mocks.platform === "win32" ? "traycer-host.exe" : "traycer-host";
}

function damage(dir: string, what: (typeof DAMAGES)[number]): void {
  rmSync(join(dir, what === "binding" ? sqliteBindingPath(mocks) : what), {
    recursive: true,
  });
}

const installDir = (): string => join(mocks.home, "host", "install");
const stagedDir = (): string => join(mocks.home, "host", "staged");

async function writeInstall(version: string): Promise<void> {
  writeRuntimeFixture(installDir(), mocks);
  await writeHostInstallRecord(ENV, {
    installId: null,
    version,
    runtimeVersion: null,
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
    installedAt: new Date().toISOString(),
    source: { kind: "registry", value: version },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: new Date().toISOString(),
    signatureKeyId: "test-key",
    sizeBytes: 1,
    executablePath: join(installDir(), programName()),
    executableSha256: PROGRAM_SHA,
  });
}

function commit(sourceDir: string, runtimeDir: string) {
  return commitInstallFromSource({
    freshWindowsSlot: false,
    environment: ENV,
    sourceDir,
    executablePath: join(runtimeDir, programName()),
    executableSha256: PROGRAM_SHA,
    version: "2.0.0",
    runtimeVersion: null,
    acquiredFromLocalSource: true,
    source: { kind: "local-file", value: sourceDir },
    archiveSha256: null,
    signatureVerifiedAt: new Date().toISOString(),
    signatureKeyId: "local-file:unsigned",
    sizeBytes: 0,
    onProgress: () => {},
    lifecycle: fakeLifecycle(),
    onWillSwap: null,
    onSwapCommitted: null,
    onCommitted: () => {},
    verifyMutationCapability: async () => {
      mocks.onVerify?.();
    },
    targetRegistryEntry: null,
    storeFormatFloor: ungatedStoreFormatFloorEvidence("host install", false),
  });
}

async function stageAndApply(
  breakStage: (dir: string) => void,
): Promise<unknown> {
  writeRuntimeFixture(stagedDir(), mocks);
  await writeHostStagedRecordAt(stagedDir(), {
    schemaVersion: HOST_STAGED_RECORD_SCHEMA_VERSION,
    stageId: "stage",
    version: "2.0.0",
    runtimeVersion: null,
    archiveSha256: "b".repeat(64),
    sizeBytes: 1,
    source: { kind: "registry", value: "2.0.0" },
    signatureKeyId: "test-key",
    signatureVerifiedAt: new Date().toISOString(),
    executablePath: programName(),
    executableSha256: PROGRAM_SHA,
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
  });
  breakStage(stagedDir());
  return applyHost({
    environment: ENV,
    command: "host apply",
    force: false,
    noService: false,
    onProgress: () => {},
    expectedStageFingerprint: null,
    expectedStagedVersion: null,
    onWillCommitStaged: null,
    onWillDisruptHost: null,
    hooks: NO_INSTALL_PHASE_HOOKS,
    acceptStoreFormatLoss: false,
    lifecycleOrigin: "terminal",
    verifyMutationCapability: async () => {},
  });
}

beforeEach(() => {
  mocks.home = mkdtempSync(join(tmpdir(), "traycer-runtime-files-"));
  mocks.platform = "linux";
  mocks.arch = "x64";
  mocks.events = [];
  mocks.busy = false;
  mocks.onStop = null;
  mocks.onVerify = null;
});

afterEach(() => {
  rmSync(mocks.home, { recursive: true, force: true });
});

describe("a host runtime with a file missing", () => {
  it.each(DAMAGES)(
    "is not committed and stops nothing without %s",
    async (what) => {
      await writeInstall("1.0.0");
      const source = join(mocks.home, "source");
      writeRuntimeFixture(source, mocks);
      damage(source, what);

      await expect(commit(source, source)).rejects.toThrow();

      expect(mocks.events).toEqual([]);
      expect((await readHostInstallRecord(ENV))?.version).toBe("1.0.0");
    },
  );

  it.each(DAMAGES)(
    "is not swapped in when %s goes missing during the stop",
    async (what) => {
      await writeInstall("1.0.0");
      const source = join(mocks.home, "source");
      writeRuntimeFixture(source, mocks);
      mocks.onStop = () => damage(source, what);

      await expect(commit(source, source)).rejects.toThrow();

      expect(mocks.events).toEqual(["stop", "restart"]);
      expect((await readHostInstallRecord(ENV))?.version).toBe("1.0.0");
    },
  );

  it.each(DAMAGES)("is not applied without %s", async (what) => {
    await writeInstall("1.0.0");

    await expect(stageAndApply((dir) => damage(dir, what))).rejects.toThrow();

    expect(mocks.events).toEqual([]);
    expect((await readHostInstallRecord(ENV))?.version).toBe("1.0.0");
  });

  it("applies when the staged runtime is complete", async () => {
    await writeInstall("1.0.0");

    await expect(stageAndApply(() => {})).resolves.toMatchObject({
      outcome: "applied",
    });
  });

  it("accepts an older split layout without the SQLite package", async () => {
    const source = join(mocks.home, "source");
    mkdirSync(join(source, "node_modules"), { recursive: true });
    writeFileSync(join(source, programName()), "binary");
    writeFileSync(join(source, "host-main.cjs"), "");
    await expect(commit(source, source)).resolves.toMatchObject({
      record: { version: "2.0.0" },
    });
  });

  it("rolls back if the Windows stage loses files after the old folder moves", async () => {
    mocks.platform = "win32";
    await writeInstall("1.0.0");
    const source = join(mocks.home, "source");
    writeRuntimeFixture(source, mocks);
    mocks.onVerify = () => {
      if (!existsSync(installDir())) {
        mocks.onVerify = null;
        damage(source, "node_modules");
        rmSync(join(source, "host-automation.cjs"));
        damage(source, "host-main.cjs");
      }
    };
    await expect(commit(source, source)).rejects.toThrow("host-main.cjs");
    expect((await readHostInstallRecord(ENV))?.version).toBe("1.0.0");
    expect(mocks.events).toEqual(["stop", "restart"]);
  });

  it("checks the Mac bridge only on the layout that ships it", async () => {
    mocks.platform = "darwin";
    const source = join(mocks.home, "source");
    const dir = join(source, "host-runtime");
    writeRuntimeFixture(dir, mocks);
    writeFileSync(join(dir, "traycer-cxx.dylib.LEGAL.txt"), "licence");
    await expect(commit(source, dir)).rejects.toThrow("traycer-cxx.dylib");
    expect(mocks.events).toEqual([]);
    writeFileSync(join(dir, "traycer-cxx.dylib"), "bridge");
    await expect(commit(source, dir)).resolves.toMatchObject({
      record: { version: "2.0.0" },
    });
  });

  it("skips a newer but incomplete aside during interrupted swap recovery", async () => {
    await writeInstall("1.0.0");
    renameSync(installDir(), `${installDir()}.old-1000`);
    await writeInstall("2.0.0");
    damage(installDir(), "node_modules");
    renameSync(installDir(), `${installDir()}.old-2000`);
    await reconcileHostStage(ENV);
    expect((await readHostInstallRecord(ENV))?.version).toBe("1.0.0");
  });

  it("leaves both folders alone while a live host still has work", async () => {
    await writeInstall("1.0.0");
    const aside = `${installDir()}.old-1000`;
    renameSync(installDir(), aside);
    await writeInstall("2.0.0");
    damage(installDir(), "binding");
    mocks.busy = true;
    await expect(reconcileHostStage(ENV)).rejects.toThrow("busy");
    expect((await readHostInstallRecord(ENV))?.version).toBe("2.0.0");
    expect(existsSync(join(aside, sqliteBindingPath(mocks)))).toBe(true);
  });

  it("gives way to a complete earlier install", async () => {
    await writeInstall("1.0.0");
    const aside = `${installDir()}.old-1000`;
    renameSync(installDir(), aside);
    await writeInstall("2.0.0");
    damage(installDir(), "binding");

    await reconcileHostStage(ENV);

    expect((await readHostInstallRecord(ENV))?.version).toBe("1.0.0");
    expect(existsSync(join(installDir(), sqliteBindingPath(mocks)))).toBe(true);
  });
});

describe.each([
  { platform: "linux", arch: "x64", nested: "" },
  { platform: "win32", arch: "x64", nested: "" },
  // A Mac release from before the bridge shipped, wrapped as Unix tarballs are.
  { platform: "darwin", arch: "arm64", nested: "host-runtime" },
] as const)("the $platform runtime layout", ({ platform, arch, nested }) => {
  beforeEach(() => {
    mocks.platform = platform;
    mocks.arch = arch;
  });

  it("commits when complete", async () => {
    const source = join(mocks.home, "source");
    writeRuntimeFixture(join(source, nested), mocks);

    await expect(commit(source, join(source, nested))).resolves.toMatchObject({
      record: { version: "2.0.0" },
    });
  });

  it("is refused without its SQLite binding", async () => {
    const source = join(mocks.home, "source");
    writeRuntimeFixture(join(source, nested), mocks);
    damage(join(source, nested), "binding");

    await expect(commit(source, join(source, nested))).rejects.toThrow();

    expect(mocks.events).toEqual([]);
    expect(existsSync(installDir())).toBe(false);
  });
});
