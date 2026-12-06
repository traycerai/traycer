import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { platform as osPlatform } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataRootResolution } from "@traycer/protocol/config/data-root";
import { config } from "../../config";
import type { Environment } from "../../runner/environment";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import type {
  HostPlatformAsset,
  HostVersionEntry,
  HostVersionsManifest,
  RegistryClient,
} from "../../registry";
import { currentHostPlatformKey } from "../../registry";
import {
  writeHostInstallRecord,
  type HostInstallRecord,
} from "../../manifest/host-install";
import { downloadAndStageHost } from "../../installer/download-stage";
import {
  currentInstallArch,
  currentInstallPlatform,
} from "../../installer/platform";
import { buildProgram } from "../../index";

// A positional `host download <version>` that withdraws a yanked stage must
// keep that fact off the terminal JSON value. `--no-progress` writes the
// purge event not at all. JSON mode with progress writes it once, on the
// same stdout channel as the result. Human mode writes one discrete line
// to stderr.

type Slot = Environment;

const ENV: Slot = config.environment;
const WITHDRAWN = "1.2.0";
const REQUESTED = "1.5.0";
const ARCHIVE_SHA = "ab".repeat(32);

const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

const dataRootMock = vi.hoisted(() => ({ movedRoot: null as string | null }));
vi.mock("@traycer/protocol/config/data-root", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@traycer/protocol/config/data-root")>();
  const { homedir } = await import("node:os");
  return {
    ...actual,
    currentDataRootResolution: (): DataRootResolution => {
      const bootstrapDir = actual.dataBootstrapDir(homedir());
      const movedRoot = dataRootMock.movedRoot;
      if (movedRoot === null) {
        return {
          kind: "default",
          root: actual.defaultDataRoot(homedir()),
          bootstrapDir,
        };
      }
      return {
        kind: "configured",
        root: movedRoot,
        bootstrapDir,
        record: {
          version: 1,
          generation: 1,
          root: movedRoot,
          migrationId: null,
        },
      };
    },
  };
});

const sentryMocks = vi.hoisted(() => ({
  captureException: vi.fn<(err: unknown) => void>(),
  addBreadcrumb: vi.fn<(crumb: unknown) => void>(),
  close: vi.fn<(timeout: number) => Promise<boolean>>(() =>
    Promise.resolve(true),
  ),
}));
vi.mock("@sentry/node", () => ({
  captureException: (err: unknown) => sentryMocks.captureException(err),
  addBreadcrumb: (crumb: unknown) => sentryMocks.addBreadcrumb(crumb),
  close: (timeout: number) => sentryMocks.close(timeout),
}));

vi.mock("../../logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../logger")>();
  return {
    ...actual,
    createCliLogger: () => actual.noopLogger,
  };
});

const registryMock = vi.hoisted(() => ({
  client: null as RegistryClient | null,
}));
vi.mock("../../registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../registry")>();
  return {
    ...actual,
    createDefaultRegistryClient: async (): Promise<RegistryClient> => {
      const client = registryMock.client;
      if (client === null) {
        throw new Error("no fake registry client installed for this test");
      }
      return client;
    },
  };
});

let sandboxRoot = "";

function hostHomeFor(environment: Slot): string {
  return join(sandboxRoot, "host", environment);
}
function installDirFor(environment: Slot): string {
  return join(hostHomeFor(environment), "install");
}
function stagingRootFor(environment: Slot): string {
  return join(hostHomeFor(environment), "install-staging");
}
function stagedDirFor(environment: Slot): string {
  return join(hostHomeFor(environment), "staged");
}
function cliHomeFor(): string {
  return join(sandboxRoot, "cli");
}

vi.mock("../../store/paths", async () => {
  const actual =
    await vi.importActual<typeof import("../../store/paths")>(
      "../../store/paths",
    );
  return {
    ...actual,
    hostHomeDir: (environment: Slot) => hostHomeFor(environment),
    hostInstallDir: (environment: Slot) => installDirFor(environment),
    hostInstallRecordPath: (environment: Slot) =>
      join(installDirFor(environment), "install.json"),
    hostStagingRoot: (environment: Slot) => stagingRootFor(environment),
    hostStagedDir: (environment: Slot) => stagedDirFor(environment),
    ensureHostHomeDir: async (environment: Slot) => {
      mkdirSync(hostHomeFor(environment), { recursive: true });
    },
    ensureHostInstallDir: async (environment: Slot) => {
      mkdirSync(installDirFor(environment), { recursive: true });
    },
    ensureHostStagingRoot: async (environment: Slot) => {
      mkdirSync(stagingRootFor(environment), { recursive: true });
    },
    ensureHostHomeDirForStaged: async (environment: Slot) => {
      mkdirSync(hostHomeFor(environment), { recursive: true });
    },
    cliLockPath: () => join(cliHomeFor(), ".lock"),
    ensureCliInstallHomeDir: async () => {
      mkdirSync(cliHomeFor(), { recursive: true });
    },
  };
});

function executableBasename(): string {
  return osPlatform() === "win32" ? "traycer-host.exe" : "traycer-host";
}

interface FakeVersionSpec {
  readonly version: string;
  readonly yanked: boolean;
}

function fakeRegistryClient(
  versions: readonly FakeVersionSpec[],
  latest: string,
): RegistryClient {
  const platformKey = currentHostPlatformKey();
  const entries: HostVersionEntry[] = versions.map((version) => {
    const asset: HostPlatformAsset = {
      available: true,
      unavailableReason: null,
      url: `https://example.com/${version.version}/${executableBasename()}`,
      sizeBytes: Buffer.byteLength("fake host binary"),
      sha256: ARCHIVE_SHA,
      signatureUrl: `https://example.com/${version.version}.minisig`,
      signatureAlgorithm: "minisign",
      publicKeyId: "fake-key-id",
    };
    return {
      version: version.version,
      releasedAt: new Date().toISOString(),
      releaseNotesUrl: "",
      yanked: version.yanked,
      deprecationReason: version.yanked ? "test-yanked" : null,
      requiredCliVersion: null,
      minimumEpoch: null,
      storeFormats: null,
      platforms: { [platformKey]: asset },
    };
  });
  const manifest: HostVersionsManifest = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    latest,
    versions: entries,
  };
  return {
    async fetchManifest() {
      return manifest;
    },
    async resolveAsset(versionRequest, assetPlatform) {
      const resolved =
        versionRequest === "latest" ? manifest.latest : versionRequest;
      const entry = manifest.versions.find((item) => item.version === resolved);
      if (entry === undefined || entry.yanked) {
        throw new CliError({
          code: CLI_ERROR_CODES.REGISTRY_VERSION_NOT_FOUND,
          message: `fake registry: version '${resolved}' is not downloadable`,
          details: null,
          exitCode: 1,
        });
      }
      const asset = entry.platforms[assetPlatform];
      if (asset === undefined) {
        throw new CliError({
          code: CLI_ERROR_CODES.REGISTRY_VERSION_NOT_FOUND,
          message: `fake registry: no asset for ${assetPlatform}`,
          details: null,
          exitCode: 1,
        });
      }
      return { entry, asset };
    },
    async downloadAndVerify(_entry, asset, onProgress) {
      onProgress({
        downloadedBytes: asset.sizeBytes,
        totalBytes: asset.sizeBytes,
      });
      const callDir = mkdtempSync(join(sandboxRoot, "arc-"));
      const archivePath = join(callDir, executableBasename());
      writeFileSync(archivePath, "fake host binary");
      writeFileSync(
        `${archivePath}.owner`,
        JSON.stringify({ pid: process.pid, startedAtMs: null }),
      );
      return {
        archivePath,
        archiveSha256: asset.sha256.toLowerCase(),
        signatureKeyId: "fake-key-id",
        signatureVerifiedAt: new Date().toISOString(),
      };
    },
  };
}

async function writeInstall(version: string): Promise<void> {
  const installDir = installDirFor(ENV);
  mkdirSync(installDir, { recursive: true });
  const executablePath = join(installDir, executableBasename());
  writeFileSync(executablePath, "binary");
  const record: HostInstallRecord = {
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
    executablePath,
    executableSha256: null,
  };
  await writeHostInstallRecord(ENV, record);
}

async function stageWithdrawnVersion(): Promise<void> {
  await writeInstall("1.0.0");
  await downloadAndStageHost({
    environment: ENV,
    versionRequest: WITHDRAWN,
    automatic: false,
    onProgress: () => undefined,
    registryClient: fakeRegistryClient(
      [{ version: WITHDRAWN, yanked: false }],
      WITHDRAWN,
    ),
    onWillDownload: null,
    beforeExtract: async () => {},
    ownAttempt: null,
  });
  registryMock.client = fakeRegistryClient(
    [
      { version: WITHDRAWN, yanked: true },
      { version: REQUESTED, yanked: false },
    ],
    REQUESTED,
  );
}

function text(chunk: string | Uint8Array): string {
  return typeof chunk === "string"
    ? chunk
    : Buffer.from(chunk).toString("utf8");
}

function captureWrite(
  chunks: string[],
): (chunk: string | Uint8Array) => boolean {
  return function (chunk: string | Uint8Array) {
    chunks.push(text(chunk));
    const last = arguments[arguments.length - 1];
    if (typeof last === "function") last();
    return true;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function jsonValues(raw: string): unknown[] {
  const values: unknown[] = [];
  for (const line of raw.split("\n")) {
    if (line.length === 0) continue;
    values.push(JSON.parse(line));
  }
  return values;
}

function resultCount(values: readonly unknown[]): number {
  let count = 0;
  for (const value of values) {
    if (isRecord(value) && value.type === "result") count += 1;
  }
  return count;
}

function purgeProgress(values: readonly unknown[]): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  for (const value of values) {
    if (!isRecord(value)) continue;
    if (value.type !== "progress" || value.stage !== "purge") continue;
    if (!isRecord(value.purge)) continue;
    found.push(value.purge);
  }
  return found;
}

describe("positional host download yank purge stdout", () => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let priorExitCode: number | string | null | undefined;
  let priorCi: string | undefined;
  let priorNonInteractive: string | undefined;

  beforeEach(async () => {
    sandboxRoot = mkdtempSync(join(tmpdir(), "traycer-yank-purge-stdout-"));
    osHome.current = sandboxRoot;
    dataRootMock.movedRoot = null;
    priorExitCode = process.exitCode;
    process.exitCode = undefined;
    priorCi = process.env.CI;
    priorNonInteractive = process.env.TRAYCER_NONINTERACTIVE;
    delete process.env.CI;
    delete process.env.TRAYCER_NONINTERACTIVE;
    stdout.length = 0;
    stderr.length = 0;
    sentryMocks.close.mockReset().mockResolvedValue(true);
    await stageWithdrawnVersion();
    vi.spyOn(process.stdout, "write").mockImplementation(
      captureWrite(stdout) as never,
    );
    vi.spyOn(process.stderr, "write").mockImplementation(
      captureWrite(stderr) as never,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    registryMock.client = null;
    process.exitCode = priorExitCode;
    if (priorCi === undefined) delete process.env.CI;
    else process.env.CI = priorCi;
    if (priorNonInteractive === undefined) {
      delete process.env.TRAYCER_NONINTERACTIVE;
    } else {
      process.env.TRAYCER_NONINTERACTIVE = priorNonInteractive;
    }
    rmSync(sandboxRoot, { recursive: true, force: true });
  });

  async function runDownload(args: readonly string[]): Promise<void> {
    const program = buildProgram();
    program.exitOverride();
    const argv = ["host", "download", ...args];
    await program.parseAsync(argv, { from: "user" });
  }

  it("writes exactly one JSON value when --json --no-progress purges a yanked stage", async () => {
    await runDownload([REQUESTED, "--json", "--no-progress"]);
    const values = jsonValues(stdout.join(""));
    expect(values).toHaveLength(1);
    expect(resultCount(values)).toBe(1);
    expect(purgeProgress(values)).toEqual([]);
    expect(process.exitCode).toBe(0);
  });

  it("writes the purge as one progress event on the JSON stdout channel", async () => {
    await runDownload([REQUESTED, "--json"]);
    const values = jsonValues(stdout.join(""));
    expect(resultCount(values)).toBe(1);
    expect(purgeProgress(values)).toEqual([
      { version: WITHDRAWN, reason: "yanked" },
    ]);
    expect(stderr.join("")).not.toContain("withdrew staged host");
    expect(process.exitCode).toBe(0);
  });

  it("writes the discrete purge line to stderr in human mode", async () => {
    await runDownload([REQUESTED]);
    const withdrew = stderr
      .join("")
      .split("\n")
      .filter(
        (line) => line.length > 0 && line.includes("withdrew staged host"),
      );
    expect(withdrew).toEqual([`withdrew staged host ${WITHDRAWN}`]);
    expect(stdout.join("")).not.toContain('"purge"');
    expect(process.exitCode).toBe(0);
  });
});
