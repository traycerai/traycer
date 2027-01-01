import {
  currentInstallArch,
  currentInstallPlatform,
} from "../../installer/install";
import { writeRuntimeDependencies } from "../../installer/__tests__/runtime-fixture";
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
import { dirname, join } from "node:path";
import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../../config";
import { SERVICE_SETTLE_TIMEOUT_MS } from "../../host/swap-quiescence";
import { buildProgram } from "../../index";
import { makeKey, signBytes } from "../../installer/__tests__/minisign-fixture";
import { createRegistryClient } from "../../registry/client";
import {
  startFaultServer,
  closeFaultServer,
} from "../../registry/__tests__/fault-server-test-helpers";
import { makeSignatureFile } from "../../registry/__tests__/minisign-test-helpers";
import { mldsaSignature } from "../../registry/__tests__/mldsa-test-helpers";
import {
  createFeedSigningKey,
  signFeedPayload,
} from "../../registry/__tests__/signed-feed-test-helpers";
import { readHostInstallRecord } from "../../manifest/host-install";
import {
  makeMldsaKey,
  mldsaSidecar,
  type MldsaKey,
} from "../../registry/__tests__/mldsa-test-helpers";
import { parseMldsaPublicKey } from "../../registry/mldsa";
import { currentHostPlatformKey } from "../../registry/platform-key";
import type {
  loadTrustedKeys,
  TrustedKeySet,
} from "../../registry/trusted-keys";
import type { HostPlatformAsset, RegistryClient } from "../../registry/types";
import { CLI_ERROR_CODES } from "../../runner/errors";
import type { CommandFn } from "../../runner/runner";
import { hostInstallDir } from "../../store/paths";
import { noopLogger } from "../../logger";
import { serviceLabelFor, serviceManifestPath } from "../../service";
import type { CreateServiceInstallLifecycleOptions } from "../../service/install-lifecycle";

const fake = vi.hoisted(() => ({
  dataRoot: "",
  home: "",
  realController: false,
  realLifecycle: false,
  unexpectedServiceManagerCall: vi.fn(async (_command: string) => {
    throw new Error("unexpected service-manager fallback");
  }),
  manifestUrl: "",
  beforeSwap: vi.fn(),
  beforeSwapCommit: vi.fn(),
  claimPayloads: [] as Record<string, unknown>[],
  claimRpc: vi.fn(async (_method: string, params: Record<string, unknown>) => {
    fake.claimPayloads.push(params);
    return { denied: "busy" };
  }),
  serviceController: {
    status: async () => ({
      state: "running" as const,
      version: VERSION,
      listenUrl: "ws://127.0.0.1:53123/rpc",
      pid: 4242,
    }),
    stop: async () => {},
    install: async () => {},
    uninstall: async () => {},
    start: async () => {},
    restart: async () => {},
    stopForRestart: async () => ({ forcedRecycle: false }),
    relaunchRegistration: async () => ({ kind: "registered" as const }),
    relaunchAfterRestart: async () => {},
    hostStartAdoptionLabel: async (label: { id: string }) => label.id,
    retireCompetingRegistration: async () => ({
      kind: "nothing-to-retire" as const,
    }),
    takeoverDesktopRegistration: async () => ({
      kind: "not-applicable" as const,
    }),
  },
  createServiceInstallLifecycle: vi.fn(() => ({
    lifecycle: {
      beforeSwap: async () => {
        await fake.beforeSwap();
      },
      beforeSwapCommit: async () => fake.beforeSwapCommit(),
      afterSwap: async () => {},
      restartAfterAbortedSwap: async () => {},
      swapLockRecovery: null,
    },
    state: {
      priorState: "not-installed" as const,
      stoppedBeforeSwap: false,
      postSwapAction: "none" as const,
      postSwapError: null,
      postSwapWarning: null,
    },
  })),
  loadTrustedKeys: vi.fn<typeof loadTrustedKeys>(),
  registryClient:
    vi.fn<() => Pick<RegistryClient, "resolveAsset" | "downloadAndVerify">>(),
  serviceManagerUnreachable: vi.fn<() => Promise<boolean>>(),
}));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => fake.home || actual.homedir() }; // home-use homedir read fallback before the mock home is set
});

vi.mock("../../service/home-binding", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../service/home-binding")>();
  return {
    ...actual,
    OS_HOME_PROBE: {
      ...actual.OS_HOME_PROBE,
      processHome: () => fake.home,
      accountHome: () => fake.home,
      realpath: (path: string) => path,
    },
  };
});

vi.mock("../../service/process-runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../service/process-runner")>()),
  runCommand: fake.unexpectedServiceManagerCall,
}));

vi.mock("../../registry/manifest-url", () => ({
  resolveManifestUrl: () => ({ url: fake.manifestUrl }),
}));

vi.mock("../../internal/host-rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../internal/host-rpc")>()),
  callHostRpcAtEndpoint: fake.claimRpc,
}));

vi.mock("../../host/pid-metadata", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../host/pid-metadata")>()),
  readHostPidMetadata: async () => ({
    pid: 4242,
    hostId: "host-test",
    websocketUrl: "ws://127.0.0.1:53123/rpc",
    // At or above the floor, so the real shutdown helper stays off the strict lane.
    version: "2.0.0",
    startedAt: "2026-01-01T00:00:00.000Z",
    processStartIdentity: null,
    processStartIdentityRead: "absent" as const,
  }),
  publishedHostProcessGoneAsync: async () => false,
  publishedHostProcessGone: () => false,
}));

vi.mock("../../service/mutation-authority", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../service/mutation-authority")
  >()),
  verifyServiceMutationAuthority: async () => {},
  verifyServiceStopTarget: async () => {},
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

vi.mock("../../service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../service")>();
  return {
    ...actual,
    createServiceController: () =>
      fake.realController
        ? actual.createServiceController()
        : fake.serviceController,
    serviceManagerAbsent: async () => !fake.realController,
    serviceManagerMayRespawn: async () => !fake.realController,
    serviceManagerUnreachable: fake.serviceManagerUnreachable,
  };
});

vi.mock("../../service/install-lifecycle", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../service/install-lifecycle")>();
  return {
    ...actual,
    createServiceInstallLifecycle: (
      options: CreateServiceInstallLifecycleOptions,
    ) => {
      if (fake.realLifecycle) {
        fake.createServiceInstallLifecycle();
        return actual.createServiceInstallLifecycle(options);
      }
      return fake.createServiceInstallLifecycle();
    },
  };
});

vi.mock("../../service/platforms/windows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../service/platforms/windows")>()),
  readWindowsServiceTaskAbsent: async () => true,
}));

vi.mock("../../host/cgroup-relocation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../host/cgroup-relocation")>()),
  assertNotInsideHostUnit: async () => undefined,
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
const servers: Server[] = [];

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "host-install-bundled-"));
  fake.home = join(work, "home");
  mkdirSync(fake.home, { recursive: true });
  fake.dataRoot = join(work, "traycer-data");
  archive = join(work, "host-runtime.tar.gz");
  descriptor = join(
    work,
    `host-runtime-${currentHostPlatformKey()}.descriptor.json`,
  );
  originalPin = config.supportedHostVersion;
  config.supportedHostVersion = VERSION;
  fake.createServiceInstallLifecycle.mockClear();
  fake.realController = false;
  fake.realLifecycle = false;
  fake.unexpectedServiceManagerCall.mockClear();
  fake.beforeSwap.mockClear();
  fake.beforeSwapCommit.mockClear();
  fake.claimPayloads = [];
  fake.claimRpc.mockReset().mockImplementation(async (_method, params) => {
    fake.claimPayloads.push(params);
    return { denied: "busy" };
  });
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

afterEach(async () => {
  vi.restoreAllMocks();
  config.supportedHostVersion = originalPin;
  rmSync(work, { recursive: true, force: true });
  fake.manifestUrl = "";
  await Promise.all(servers.splice(0).map(closeFaultServer));
});

function enableRealHostLifecycle(): void {
  fake.realController = true;
  fake.realLifecycle = true;
  fake.serviceManagerUnreachable.mockResolvedValue(false);
  const manifest = serviceManifestPath(serviceLabelFor("production"));
  mkdirSync(dirname(manifest), { recursive: true });
  writeFileSync(manifest, "registered systemd unit fixture");
}

async function makeRegistryClientWithArchiveSidecar(
  includeArchiveSidecar: boolean,
): Promise<void> {
  const archiveBytes = readFileSync(archive);
  const minisign = createFeedSigningKey();
  const mldsa = makeMldsaKey();
  const trusted: TrustedKeySet = {
    keys: [minisign.key.trustedPublicKey],
    sources: ["fixture"],
    mldsaKeys: [parseMldsaPublicKey(mldsa.publicKeyText, "fixture")],
  };
  fake.loadTrustedKeys.mockResolvedValue(trusted);
  let baseUrl = "";
  const versionEntry: Record<string, unknown> = {
    version: VERSION,
    releasedAt: "2026-05-15T12:00:00Z",
    releaseNotesUrl: "https://example.invalid/release-notes",
    yanked: false,
    deprecationReason: null,
    requiredCliVersion: null,
    platforms: {
      [currentHostPlatformKey()]: {
        available: true,
        unavailableReason: null,
        url: "",
        sizeBytes: archiveBytes.byteLength,
        sha256: createHash("sha256").update(archiveBytes).digest("hex"),
        signatureUrl: "",
        signatureAlgorithm: "minisign",
        publicKeyId: minisign.keyId,
        mirrors: [],
      },
    },
  };
  const platforms = versionEntry.platforms as Record<
    string,
    Record<string, unknown>
  >;
  const asset = platforms[currentHostPlatformKey()];
  if (asset === undefined) throw new Error("fixture platform is unavailable");
  baseUrl = await startFaultServer((request, response) => {
    const path = request.url ?? "";
    let status = 200;
    let body = "";
    if (path === "/versions.signed.json") {
      Object.assign(asset, {
        url: `${baseUrl}/host-runtime.tar.gz`,
        signatureUrl: `${baseUrl}/host-runtime.tar.gz.minisig`,
      });
      const envelope = JSON.parse(
        signFeedPayload(
          JSON.stringify({
            latest: VERSION,
            versions: [
              {
                ...versionEntry,
                platforms: { [currentHostPlatformKey()]: asset },
              },
            ],
            schemaVersion: 2,
            feed: "host",
            target: "production",
            policyRevision: 1,
            policyDigest: "a".repeat(64),
            generatedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
          }),
          minisign,
        ),
      ) as Record<string, unknown>;
      envelope.mldsa = mldsaSignature(
        Buffer.from(String(envelope.payload)),
        String(envelope.signature),
        mldsa,
      );
      body = JSON.stringify(envelope);
    } else if (path === "/host-runtime.tar.gz") {
      response.writeHead(200, {
        "content-length": String(archiveBytes.byteLength),
      });
      response.end(archiveBytes);
      return;
    } else if (path === "/host-runtime.tar.gz.minisig") {
      body = makeSignatureFile({
        message: archiveBytes,
        key: minisign.key,
        trustedComment: "archive",
        prehashed: true,
      });
    } else if (path === "/host-runtime.tar.gz.minisig.mldsa") {
      if (includeArchiveSidecar) {
        body = mldsaSidecar(
          archiveBytes,
          makeSignatureFile({
            message: archiveBytes,
            key: minisign.key,
            trustedComment: "archive",
            prehashed: true,
          }),
          mldsa,
        );
      } else {
        status = 404;
      }
    } else {
      status = 404;
    }
    response.writeHead(status, {
      "content-length": String(Buffer.byteLength(body)),
    });
    response.end(body);
  }, servers);
  fake.manifestUrl = `${baseUrl}/versions.signed.json`;
  fake.registryClient.mockResolvedValue(
    await createRegistryClient({
      environment: "production",
      transport: null,
      onProgress: null,
      requireTrustedKeys: true,
    }),
  );
}

function writeBundleArchive(): void {
  const runtime = join(work, "host-runtime");
  mkdirSync(runtime);
  const executable =
    process.platform === "win32" ? "traycer-host.exe" : "traycer-host";
  writeRuntimeDependencies(runtime, {
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
  });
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

function writeRegistryArchive(): void {
  const runtime = join(work, "registry-runtime");
  mkdirSync(runtime);
  const executable =
    process.platform === "win32" ? "traycer-host.exe" : "traycer-host";
  writeRuntimeDependencies(runtime, {
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
  });
  writeFileSync(join(runtime, executable), "fixture host runtime", {
    mode: 0o755,
  });
  writeFileSync(
    join(runtime, "version.json"),
    JSON.stringify({ version: VERSION }),
  );
  const tar = spawnSync("tar", ["-czf", archive, "-C", runtime, "."], {
    encoding: "utf8",
  });
  expect(tar.status, tar.stderr).toBe(0);
}

interface SignedBundle {
  readonly sha256: string;
  readonly trusted: TrustedKeySet;
}

// Minisign alone: the key set of a build that bakes no ML-DSA key.
function writeSignedBundle(version: string): SignedBundle {
  writeBundleArchive();
  const key = makeKey();
  const bytes = readFileSync(archive);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const trusted: TrustedKeySet = {
    keys: [key.trusted],
    sources: ["fixture"],
    mldsaKeys: null,
  };
  fake.loadTrustedKeys.mockResolvedValue(trusted);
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
  return { sha256, trusted };
}

function countersign(path: string, key: MldsaKey): void {
  writeFileSync(
    `${path}.minisig.mldsa`,
    mldsaSidecar(readFileSync(path), readFileSync(`${path}.minisig`), key),
  );
}

// The same bundle for a build that lists an ML-DSA key, both files
// countersigned by it.
function writeCountersignedBundle(): string {
  const { sha256, trusted } = writeSignedBundle(VERSION);
  const key = makeMldsaKey();
  fake.loadTrustedKeys.mockResolvedValue({
    ...trusted,
    mldsaKeys: [parseMldsaPublicKey(key.publicKeyText, "fixture")],
  });
  countersign(descriptor, key);
  countersign(archive, key);
  return sha256;
}

async function install(
  sourceArgs: string[],
  noServiceRegister: boolean,
): Promise<void> {
  const program = buildProgram();
  program.exitOverride();
  await program.parseAsync(
    [
      "host",
      "install",
      ...(noServiceRegister ? ["--no-service-register"] : []),
      "--no-linger",
      ...sourceArgs,
    ],
    { from: "user" },
  );
}

async function ensure(
  sourceArgs: string[],
  noServiceRegister: boolean,
): Promise<void> {
  const program = buildProgram();
  program.exitOverride();
  await program.parseAsync(
    [
      "host",
      "ensure",
      ...(noServiceRegister ? ["--no-service-register"] : []),
      "--no-linger",
      ...sourceArgs,
    ],
    { from: "user" },
  );
}

async function expectSignedRecord(sha256: string): Promise<void> {
  await expect(readHostInstallRecord("production")).resolves.toMatchObject({
    version: VERSION,
    runtimeVersion: VERSION,
    source: { kind: "registry", value: VERSION },
    archiveSha256: sha256,
  });
  expect(fake.createServiceInstallLifecycle).not.toHaveBeenCalled();
}

describe("host install --bundled", () => {
  it("records the signed release in an empty slot without a service manager", async () => {
    const { sha256 } = writeSignedBundle(VERSION);

    await install(["--bundled", archive], true);

    await expectSignedRecord(sha256);
  });

  it("records a countersigned release under a listed ML-DSA key", async () => {
    const sha256 = writeCountersignedBundle();

    await install(["--bundled", archive], true);

    await expectSignedRecord(sha256);
  });

  it("refuses a bundle whose descriptor has no countersignature", async () => {
    writeCountersignedBundle();
    rmSync(`${descriptor}.minisig.mldsa`);

    await expect(install(["--bundled", archive], true)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
      message: expect.stringContaining(`${descriptor}.minisig.mldsa`),
    });
    expect(existsSync(hostInstallDir("production"))).toBe(false);
  });

  it("refuses an archive without its listed ML-DSA signature before install", async () => {
    writeCountersignedBundle();
    rmSync(`${archive}.minisig.mldsa`);

    await expect(install(["--bundled", archive], false)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
      message: expect.stringContaining(`${archive}.minisig.mldsa`),
    });
    expect(fake.createServiceInstallLifecycle).toHaveBeenCalledTimes(1);
    expect(fake.beforeSwap).not.toHaveBeenCalled();
    expect(fake.beforeSwapCommit).not.toHaveBeenCalled();
    expect(existsSync(hostInstallDir("production"))).toBe(false);
  });

  it("refuses an archive countersigned by an unlisted key", async () => {
    writeCountersignedBundle();
    countersign(archive, makeMldsaKey());

    await expect(install(["--bundled", archive], true)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
      message: expect.stringContaining(`${archive}.minisig.mldsa`),
    });
    expect(existsSync(hostInstallDir("production"))).toBe(false);
  });

  it("uses a local-file record for an unpinned CLI", async () => {
    config.supportedHostVersion = null;
    writeBundleArchive();

    await install(["--bundled", archive], true);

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
      install(["--bundled", archive, flag, value], true),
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

    await expect(install(["--bundled", archive], true)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
    });
    expect(existsSync(hostInstallDir("production"))).toBe(false);
  });
});

describe("host install from the signed registry", () => {
  it("refuses a missing ML-DSA archive signature before stop or commit", async () => {
    writeBundleArchive();
    await makeRegistryClientWithArchiveSidecar(false);

    let refusal: unknown;
    try {
      await install(["--release", VERSION], false);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toMatchObject({
      code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
      message: expect.stringContaining("host-runtime.tar.gz.minisig.mldsa"),
    });
    expect(fake.createServiceInstallLifecycle).toHaveBeenCalledTimes(1);
    expect(fake.beforeSwap).not.toHaveBeenCalled();
    expect(fake.beforeSwapCommit).not.toHaveBeenCalled();
    expect(existsSync(hostInstallDir("production"))).toBe(false);
  });

  it.skipIf(process.platform !== "linux")(
    "sends a cause-free claim through the live-host install controller at or above the floor",
    async () => {
      writeRegistryArchive();
      await makeRegistryClientWithArchiveSidecar(true);
      enableRealHostLifecycle();

      await expect(
        install(["--release", VERSION], false),
      ).rejects.toMatchObject({
        code: CLI_ERROR_CODES.HOST_BUSY,
      });

      expect(fake.createServiceInstallLifecycle).toHaveBeenCalledTimes(1);
      expect(fake.claimPayloads).toHaveLength(1);
      expect(fake.claimPayloads[0]).toMatchObject({ intent: "shutdown" });
      expect(fake.claimPayloads[0]).not.toHaveProperty("restartCause");
      expect(fake.unexpectedServiceManagerCall).not.toHaveBeenCalled();
    },
  );
});

describe("host ensure from the signed registry", () => {
  it("refuses a missing ML-DSA archive signature before lifecycle or commit", async () => {
    writeBundleArchive();
    await makeRegistryClientWithArchiveSidecar(false);

    await expect(ensure(["--release", VERSION], false)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
      message: expect.stringContaining("host-runtime.tar.gz.minisig.mldsa"),
    });
    expect(fake.createServiceInstallLifecycle).not.toHaveBeenCalled();
    expect(existsSync(hostInstallDir("production"))).toBe(false);
  });

  it.skipIf(process.platform !== "linux")(
    "reaches lifecycle setup for a valid countersigned registered ensure at or above the floor",
    async () => {
      writeRegistryArchive();
      await makeRegistryClientWithArchiveSidecar(true);
      enableRealHostLifecycle();

      await expect(ensure(["--release", VERSION], false)).rejects.toMatchObject(
        {
          code: CLI_ERROR_CODES.HOST_BUSY,
        },
      );
      expect(fake.createServiceInstallLifecycle).toHaveBeenCalledTimes(1);
      expect(fake.claimPayloads).toHaveLength(1);
      expect(fake.claimPayloads[0]).toMatchObject({ intent: "shutdown" });
      expect(fake.claimPayloads[0]).not.toHaveProperty("restartCause");
      expect(fake.unexpectedServiceManagerCall).not.toHaveBeenCalled();
    },
  );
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
  await expect(install(["--release", "latest"], true)).rejects.toMatchObject({
    code: CLI_ERROR_CODES.HOST_STORE_FORMAT_FLOOR,
    details: {
      quiescenceGap: "service-manager-unreachable",
      targetVersion: VERSION,
    },
  });
  expect(existsSync(hostInstallDir("production"))).toBe(false);
});
