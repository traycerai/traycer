import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../../config";
import { SERVICE_SETTLE_TIMEOUT_MS } from "../../host/swap-quiescence";
import { buildProgram } from "../../index";
import { makeKey, signBytes } from "../../installer/__tests__/minisign-fixture";
import { readHostInstallRecord } from "../../manifest/host-install";
import { currentHostPlatformKey } from "../../registry/platform-key";
import type { HostPlatformAsset, RegistryClient } from "../../registry/types";
import { CLI_ERROR_CODES } from "../../runner/errors";
import type { CommandFn } from "../../runner/runner";
import { hostInstallDir } from "../../store/paths";
import { noopLogger } from "../../logger";

const fake = vi.hoisted(() => ({
  dataRoot: "",
  createServiceInstallLifecycle: vi.fn(() => {
    throw new Error("The bytes-only install reached service registration");
  }),
  loadTrustedKeys: vi.fn(),
  registryClient:
    vi.fn<() => Pick<RegistryClient, "resolveAsset" | "downloadAndVerify">>(),
  serviceManagerUnreachable: vi.fn<() => Promise<boolean>>(),
}));

vi.mock("@traycer/protocol/config/data-root", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@traycer/protocol/config/data-root")
  >()),
  traycerDataRoot: () => fake.dataRoot,
}));

vi.mock("../../registry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../registry")>()),
  createDefaultRegistryClient: async () => fake.registryClient(),
}));

vi.mock("../../registry/trusted-keys", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../registry/trusted-keys")>()),
  loadTrustedKeys: fake.loadTrustedKeys,
}));

vi.mock("../../service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../service")>()),
  serviceManagerAbsent: async () => true,
  serviceManagerMayRespawn: async () => true,
  serviceManagerUnreachable: fake.serviceManagerUnreachable,
}));

vi.mock("../../service/install-lifecycle", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../service/install-lifecycle")>()),
  createServiceInstallLifecycle: fake.createServiceInstallLifecycle,
}));

vi.mock("../../service/platforms/windows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../service/platforms/windows")>()),
  readWindowsServiceTaskAbsent: async () => true,
}));

vi.mock("../../host/cgroup-relocation", () => ({
  relocateOutOfHostCgroupIfNeeded: async () => ({ kind: "not-needed" }),
  acknowledgeRelocationEntry: () => undefined,
}));

vi.mock("../../runner/runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../runner/runner")>()),
  runCommand: (command: CommandFn) =>
    command({
      runtime: {
        json: true,
        quiet: false,
        noProgress: true,
        noBootstrap: true,
        nonInteractive: true,
        environment: "production",
        logger: noopLogger,
      },
      output: {
        progress: () => undefined,
        human: () => undefined,
        humanRequired: () => undefined,
        emitResult: () => undefined,
        emitError: () => undefined,
      },
      progress: () => undefined,
    }),
}));

const VERSION = "1.5.3";
let work: string;
let archive: string;
let descriptor: string;
let originalPin: string | null;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "host-install-bundled-"));
  fake.dataRoot = join(work, "traycer-data");
  archive = join(work, "host-runtime.tar.gz");
  descriptor = join(
    work,
    `host-runtime-${currentHostPlatformKey()}.descriptor.json`,
  );
  originalPin = config.supportedHostVersion;
  config.supportedHostVersion = VERSION;
  fake.createServiceInstallLifecycle.mockClear();
  fake.registryClient.mockReset();
  fake.serviceManagerUnreachable.mockReset();
  // Only the general probe reaches this diagnostic. Expire its settle window
  // at that point so a regression reports the refusal within the test budget.
  let elapsed = 0;
  const now = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => now() + elapsed);
  fake.serviceManagerUnreachable.mockImplementation(async () => {
    elapsed = SERVICE_SETTLE_TIMEOUT_MS;
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  config.supportedHostVersion = originalPin;
  rmSync(work, { recursive: true, force: true });
});

function writeBundleArchive(): void {
  const runtime = join(work, "host-runtime");
  mkdirSync(runtime);
  const executable =
    process.platform === "win32" ? "traycer-host.exe" : "traycer-host";
  writeFileSync(join(runtime, executable), "fixture host runtime", {
    mode: 0o755,
  });
  writeFileSync(
    join(runtime, "version.json"),
    JSON.stringify({ version: VERSION }),
  );
  const tar = spawnSync("tar", ["-czf", archive, "-C", work, "host-runtime"], {
    encoding: "utf8",
  });
  expect(tar.status, tar.stderr).toBe(0);
}

function writeSignedBundle(version: string): string {
  writeBundleArchive();
  const key = makeKey();
  const bytes = readFileSync(archive);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  fake.loadTrustedKeys.mockResolvedValue({
    keys: [key.trusted],
    sources: ["fixture"],
  });
  writeFileSync(
    descriptor,
    JSON.stringify({
      version,
      platformKey: currentHostPlatformKey(),
      sha256,
      sizeBytes: bytes.byteLength,
      publicKeyId: key.trusted.keyId,
      requiredCliVersion: null,
      minimumEpoch: null,
      storeFormats: { chatDb: 1 },
      canonicalUrl: "https://example.invalid/host-runtime.tar.gz",
    }),
  );
  writeFileSync(`${descriptor}.minisig`, signBytes(descriptor, key));
  writeFileSync(`${archive}.minisig`, signBytes(archive, key));
  return sha256;
}

async function install(sourceArgs: string[]): Promise<void> {
  const program = buildProgram();
  program.exitOverride();
  await program.parseAsync(
    ["host", "install", "--no-service-register", "--no-linger", ...sourceArgs],
    { from: "user" },
  );
}

describe("host install --bundled", () => {
  it("records the signed release in an empty slot without a service manager", async () => {
    const sha256 = writeSignedBundle(VERSION);

    await install(["--bundled", archive]);

    await expect(readHostInstallRecord("production")).resolves.toMatchObject({
      version: VERSION,
      runtimeVersion: VERSION,
      source: { kind: "registry", value: VERSION },
      archiveSha256: sha256,
    });
    expect(fake.createServiceInstallLifecycle).not.toHaveBeenCalled();
  });

  it("uses a local-file record for an unpinned CLI", async () => {
    config.supportedHostVersion = null;
    writeBundleArchive();

    await install(["--bundled", archive]);

    await expect(readHostInstallRecord("production")).resolves.toMatchObject({
      version: expect.stringMatching(/^local-host-runtime\.tar\.gz-/),
      runtimeVersion: VERSION,
      source: { kind: "local-file", value: archive },
    });
  });

  it.each([
    ["--from", "other.tar.gz"],
    ["--release", VERSION],
  ])("refuses %s together with --bundled", async (flag, value) => {
    await expect(
      install(["--bundled", archive, flag, value]),
    ).rejects.toMatchObject({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
    });
  });

  it.each([
    "missing descriptor",
    "wrong descriptor version",
    "invalid descriptor signature",
    "invalid archive signature",
  ])("refuses a %s without installing", async (fault) => {
    writeSignedBundle(fault === "wrong descriptor version" ? "1.5.4" : VERSION);
    switch (fault) {
      case "missing descriptor":
        rmSync(descriptor);
        break;
      case "invalid descriptor signature":
        writeFileSync(`${descriptor}.minisig`, "bad signature");
        break;
      case "invalid archive signature":
        writeFileSync(`${archive}.minisig`, "bad signature");
        break;
    }

    await expect(install(["--bundled", archive])).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
    });
    expect(existsSync(hostInstallDir("production"))).toBe(false);
  });
});

it("keeps general quiescence for a downloaded release in the same empty slot", async () => {
  writeBundleArchive();
  const bytes = readFileSync(archive);
  const asset: HostPlatformAsset = {
    available: true,
    unavailableReason: null,
    url: "https://example.invalid/host-runtime.tar.gz",
    sizeBytes: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    signatureUrl: "https://example.invalid/host-runtime.tar.gz.minisig",
    signatureAlgorithm: "minisign",
    publicKeyId: "0123456789abcdef",
  };
  const releasedAt = "2026-01-01T00:00:00Z";
  fake.registryClient.mockReturnValue({
    resolveAsset: async () => ({
      asset,
      entry: {
        version: VERSION,
        releasedAt,
        releaseNotesUrl: "https://example.invalid/notes",
        yanked: false,
        deprecationReason: null,
        requiredCliVersion: null,
        minimumEpoch: null,
        storeFormats: { chatDb: 1 },
        platforms: { [currentHostPlatformKey()]: asset },
      },
    }),
    downloadAndVerify: async () => ({
      archivePath: archive,
      archiveSha256: asset.sha256,
      signatureKeyId: asset.publicKeyId,
      signatureVerifiedAt: releasedAt,
    }),
  });
  await expect(install(["--release", "latest"])).rejects.toMatchObject({
    code: CLI_ERROR_CODES.HOST_STORE_FORMAT_FLOOR,
    details: {
      quiescenceGap: "service-manager-unreachable",
      targetVersion: VERSION,
    },
  });
  expect(existsSync(hostInstallDir("production"))).toBe(false);
});
