import { writeRuntimeDependencies } from "./runtime-fixture";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { Server, ServerResponse } from "node:http";
import { platform as osPlatform, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataRootResolution } from "@traycer/protocol/config/data-root";
import type { Environment } from "../../runner/environment";

// The staged download and its verifier are the real ones. The registry is a
// loopback fault server. The lifecycle constructor is replaced so the
// `host update --force` apply can commit without a service-manager grace;
// the rename stays `commitInstallFromSource`'s.

const ENV: Environment = "production";
const INSTALLED_BYTES = "installed-bytes";
const BAD_STAGE_BYTES = "bad-stage-bytes";
const VALID_STAGE_BYTES = "valid-stage-bytes";
const FRESH_BYTES = "fresh-host-bytes";
// The cache names the slot `<version>-<digest>-<url basename>`. Extract
// keeps a bare file's basename, so the published asset is a tar whose
// member is the host executable.
const ARCHIVE_BASENAME = "host.tar";

let sandboxRoot = "";

function hostHomeFor(environment: Environment): string {
  return join(sandboxRoot, "host", environment);
}
function installDirFor(environment: Environment): string {
  return join(hostHomeFor(environment), "install");
}
function stagingRootFor(environment: Environment): string {
  return join(hostHomeFor(environment), "install-staging");
}
function stagedDirFor(environment: Environment): string {
  return join(hostHomeFor(environment), "staged");
}
function cliHomeFor(environment: Environment): string {
  return join(sandboxRoot, "cli", environment);
}
function installedExecutable(): string {
  return join(installDirFor(ENV), executableBasename());
}
function executableBasename(): string {
  return osPlatform() === "win32" ? "traycer-host.exe" : "traycer-host";
}

const osHome = vi.hoisted(() => ({ current: "" }));
const manifestUrl = vi.hoisted(() => ({ current: "" }));
const serviceManagerMayRespawn = vi.hoisted(() => vi.fn(async () => false));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

vi.mock("@traycer/protocol/config/data-root", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@traycer/protocol/config/data-root")>();
  const { homedir } = await import("node:os"); // home-use homedir fixture mocked install root
  return {
    ...actual,
    currentDataRootResolution: (): DataRootResolution => ({
      kind: "default",
      root: actual.defaultDataRoot(homedir()), // home-use homedir fixture mocked install root
      bootstrapDir: actual.dataBootstrapDir(homedir()), // home-use homedir fixture mocked bootstrap directory
    }),
  };
});

vi.mock("../../logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../logger")>();
  return {
    ...actual,
    createCliLogger: () => ({
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
    }),
  };
});

vi.mock("../../registry/manifest-url", () => ({
  resolveManifestUrl: () => ({ url: manifestUrl.current }),
}));

vi.mock("../../host/busy-check", () => ({
  assertHostNotBusy: async () => {},
}));

vi.mock("../../service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../service")>();
  return { ...actual, serviceManagerMayRespawn };
});

vi.mock("../../service/install-lifecycle", () => ({
  createServiceInstallLifecycle: (options: {
    hooks: {
      beforeSwapCommit: () => Promise<void>;
      afterSwap: () => Promise<void>;
    };
  }) => {
    const state = {
      priorState: "not-installed" as const,
      stoppedBeforeSwap: false,
      postSwapAction: "none" as const,
      postSwapError: null,
      postSwapWarning: null,
    };
    return {
      state,
      lifecycle: {
        beforeSwap: async () => {
          state.stoppedBeforeSwap = true;
        },
        beforeSwapCommit: () => options.hooks.beforeSwapCommit(),
        afterSwap: async () => {
          await options.hooks.afterSwap();
        },
        swapLockRecovery: null,
      },
    };
  },
}));

vi.mock("../../store/paths", async () => {
  const actual =
    await vi.importActual<typeof import("../../store/paths")>(
      "../../store/paths",
    );
  return {
    ...actual,
    hostHomeDir: (environment: Environment) => hostHomeFor(environment),
    hostInstallDir: (environment: Environment) => installDirFor(environment),
    hostInstallRecordPath: (environment: Environment) =>
      join(installDirFor(environment), "install.json"),
    hostStagingRoot: (environment: Environment) => stagingRootFor(environment),
    hostStagedDir: (environment: Environment) => stagedDirFor(environment),
    hostDownloadCacheDir: (environment: Environment) =>
      join(hostHomeFor(environment), "download-cache"),
    ensureHostHomeDir: async (environment: Environment) => {
      mkdirSync(hostHomeFor(environment), { recursive: true });
    },
    ensureHostInstallDir: async (environment: Environment) => {
      mkdirSync(installDirFor(environment), { recursive: true });
    },
    ensureHostStagingRoot: async (environment: Environment) => {
      mkdirSync(stagingRootFor(environment), { recursive: true });
    },
    ensureHostHomeDirForStaged: async (environment: Environment) => {
      mkdirSync(hostHomeFor(environment), { recursive: true });
    },
    ensureHostDownloadCacheDir: async (environment: Environment) => {
      mkdirSync(join(hostHomeFor(environment), "download-cache"), {
        recursive: true,
      });
    },
    cliLockPath: (environment: Environment) =>
      join(cliHomeFor(environment), ".lock"),
    ensureCliInstallHomeDir: async (environment: Environment) => {
      mkdirSync(cliHomeFor(environment), { recursive: true });
    },
  };
});

import { config } from "../../config";
import { applyHost } from "../apply";
import { downloadAndStageHost, resolveUpdatePlan } from "../download-stage";
import {
  currentInstallArch,
  currentInstallPlatform,
  NO_INSTALL_PHASE_HOOKS,
} from "../install";
import {
  readHostInstallRecord,
  writeHostInstallRecord,
  type HostInstallRecord,
} from "../../manifest/host-install";
import {
  HOST_STAGED_RECORD_SCHEMA_VERSION,
  readHostStagedRecordAt,
  writeHostStagedRecordAt,
  writeStageCountersignatureEvidence,
  type HostStagedRecord,
} from "../../manifest/host-staged";
import { createRegistryClient, currentHostPlatformKey } from "../../registry";
import type { RegistryClient } from "../../registry";
import {
  closeFaultServer,
  startFaultServer,
} from "../../registry/__tests__/fault-server-test-helpers";
import { makeSignatureFile } from "../../registry/__tests__/minisign-test-helpers";
import {
  makeMldsaKey,
  mldsaSidecar,
  mldsaSignature,
  type MldsaKey,
} from "../../registry/__tests__/mldsa-test-helpers";
import { signedManifest } from "../../registry/__tests__/manifest-test-helpers";
import {
  createFeedSigningKey,
  type FeedSigningKey,
} from "../../registry/__tests__/signed-feed-test-helpers";

type RegistryMode = "valid" | "bad-minisign" | "bad-sidecar";
type EvidenceShape = "missing" | "other-stage" | "other-archive";

function send(response: ServerResponse, body: string | Buffer): void {
  response.writeHead(200, {
    "content-length": String(Buffer.byteLength(body)),
  });
  response.end(body);
}

function manifestText(
  baseUrl: string,
  feedKey: FeedSigningKey,
  mldsaKey: MldsaKey,
  archiveSha256: string,
  sizeBytes: number,
): string {
  const envelope: { readonly payload: string; readonly signature: string } =
    JSON.parse(
      signedManifest(
        {
          latest: "2.0.0",
          versions: [
            {
              version: "2.0.0",
              releasedAt: "2026-05-15T12:00:00Z",
              releaseNotesUrl: "https://example.com/notes/2.0.0",
              yanked: false,
              deprecationReason: null,
              requiredCliVersion: null,
              platforms: {
                [currentHostPlatformKey()]: {
                  available: true,
                  unavailableReason: null,
                  url: `${baseUrl}/${ARCHIVE_BASENAME}`,
                  sizeBytes,
                  sha256: archiveSha256,
                  signatureUrl: `${baseUrl}/${ARCHIVE_BASENAME}.minisig`,
                  signatureAlgorithm: "minisign",
                  publicKeyId: feedKey.keyId,
                  mirrors: [],
                },
              },
            },
          ],
        },
        feedKey,
      ),
    );
  return JSON.stringify({
    ...envelope,
    mldsa: mldsaSignature(
      Buffer.from(envelope.payload),
      envelope.signature,
      mldsaKey,
    ),
  });
}

function freshArchive(): Buffer {
  const tree = mkdtempSync(join(sandboxRoot, "archive-tree-"));
  const executable = executableBasename();
  writeRuntimeDependencies(tree, {
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
  });
  writeFileSync(join(tree, executable), FRESH_BYTES);
  const archivePath = join(sandboxRoot, ARCHIVE_BASENAME);
  execFileSync("tar", ["-cf", archivePath, "-C", tree, "."]);
  return readFileSync(archivePath);
}

async function startRegistry(
  mode: RegistryMode,
  feedKey: FeedSigningKey,
  mldsaKey: MldsaKey,
  servers: Server[],
): Promise<RegistryClient> {
  const body = freshArchive();
  const archiveSha256 = createHash("sha256").update(body).digest("hex");
  const signedBody =
    mode === "bad-minisign" ? Buffer.from("not-the-archive") : body;
  const signature = makeSignatureFile({
    message: signedBody,
    key: feedKey.key,
    trustedComment: "host archive",
    prehashed: true,
  });
  const sidecar = mldsaSidecar(
    body,
    mode === "bad-sidecar" ? "other-minisig" : signature,
    mldsaKey,
  );
  let baseUrl = "";
  baseUrl = await startFaultServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    if (path === "/versions.signed.json") {
      send(
        response,
        manifestText(baseUrl, feedKey, mldsaKey, archiveSha256, body.length),
      );
      return;
    }
    if (path === `/${ARCHIVE_BASENAME}.minisig.mldsa`) {
      send(response, sidecar);
      return;
    }
    if (path === `/${ARCHIVE_BASENAME}.minisig`) {
      send(response, signature);
      return;
    }
    if (path === `/${ARCHIVE_BASENAME}`) {
      send(response, body);
      return;
    }
    response.writeHead(404, { "content-length": "0" });
    response.end();
  }, servers);
  manifestUrl.current = `${baseUrl}/versions.signed.json`;
  return createRegistryClient({
    environment: ENV,
    transport: null,
    onProgress: null,
    requireTrustedKeys: true,
  });
}

async function writeInstall(): Promise<void> {
  const installDir = installDirFor(ENV);
  mkdirSync(installDir, { recursive: true });
  const executablePath = installedExecutable();
  writeFileSync(executablePath, INSTALLED_BYTES);
  const record: HostInstallRecord = {
    installId: null,
    version: "1.0.0",
    runtimeVersion: null,
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
    installedAt: "2026-01-01T00:00:00.000Z",
    source: { kind: "registry", value: "1.0.0" },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    signatureKeyId: "test-key",
    sizeBytes: INSTALLED_BYTES.length,
    executablePath,
    executableSha256: null,
  };
  await writeHostInstallRecord(ENV, record);
}

async function writeStage(bytes: string): Promise<HostStagedRecord> {
  const stagedDir = stagedDirFor(ENV);
  mkdirSync(stagedDir, { recursive: true });
  writeFileSync(join(stagedDir, executableBasename()), bytes);
  const record: HostStagedRecord = {
    schemaVersion: HOST_STAGED_RECORD_SCHEMA_VERSION,
    stageId: "stage-under-test",
    version: "2.0.0",
    runtimeVersion: null,
    archiveSha256: "b".repeat(64),
    sizeBytes: bytes.length,
    source: { kind: "registry", value: "2.0.0" },
    signatureKeyId: "test-key",
    signatureVerifiedAt: "2026-01-01T00:00:00.000Z",
    executablePath: executableBasename(),
    platform: currentInstallPlatform(),
    arch: currentInstallArch(),
    executableSha256: null,
  };
  writeRuntimeDependencies(stagedDir, record);
  await writeHostStagedRecordAt(stagedDir, record);
  return record;
}

function writeMismatchedEvidence(
  shape: EvidenceShape,
  record: HostStagedRecord,
): void {
  if (shape === "missing") return;
  writeFileSync(
    join(stagedDirFor(ENV), "staged.mldsa.json"),
    `${JSON.stringify({
      stageId: shape === "other-stage" ? "another-stage" : record.stageId,
      archiveSha256:
        shape === "other-archive" ? "c".repeat(64) : record.archiveSha256,
    })}\n`,
  );
}

function hostHasStageEvidence(root: string): boolean {
  if (!existsSync(root)) return false;
  const pending = [root];
  while (pending.length > 0) {
    const dir = pending.pop();
    if (dir === undefined) return false;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "staged" || entry.name === "staged.mldsa.json") {
        return true;
      }
      if (entry.isDirectory()) pending.push(join(dir, entry.name));
    }
  }
  return false;
}

function treeContains(root: string, needle: string): boolean {
  if (!existsSync(root)) return false;
  const pending = [root];
  while (pending.length > 0) {
    const dir = pending.pop();
    if (dir === undefined) return false;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        pending.push(path);
        continue;
      }
      if (!entry.isFile()) continue;
      if (readFileSync(path, "utf8").includes(needle)) return true;
    }
  }
  return false;
}

async function stageFrom(client: RegistryClient) {
  return downloadAndStageHost({
    environment: ENV,
    versionRequest: null,
    automatic: false,
    onProgress: () => {},
    registryClient: client,
    onWillDownload: null,
    beforeExtract: async (): Promise<void> => undefined,
    ownAttempt: null,
  });
}

async function applyForced() {
  return applyHost({
    environment: ENV,
    command: "host update",
    force: true,
    noService: false,
    expectedStageFingerprint: null,
    expectedStagedVersion: null,
    lifecycleOrigin: "maintenance",
    onProgress: () => {},
    verifyMutationCapability: async (): Promise<void> => undefined,
    onWillCommitStaged: null,
    onWillDisruptHost: null,
    hooks: NO_INSTALL_PHASE_HOOKS,
    acceptStoreFormatLoss: false,
  });
}

describe("stage evidence is written only after both signatures pass", () => {
  const servers: Server[] = [];

  beforeEach(() => {
    sandboxRoot = mkdtempSync(
      join(tmpdir(), "traycer-stage-evidence-download-"),
    );
    osHome.current = sandboxRoot;
    manifestUrl.current = "";
  });

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(closeFaultServer));
    rmSync(sandboxRoot, { recursive: true, force: true });
  });

  async function withKeys(
    run: (feedKey: FeedSigningKey, mldsaKey: MldsaKey) => Promise<void>,
  ): Promise<void> {
    const originalEnvironment = config.environment;
    const originalHostFloor = config.hostFeedFloor;
    const originalPubkeys = config.hostTrustedPubkeys;
    const originalMldsaPubkeys = config.hostTrustedMldsaPubkeys;
    const feedKey = createFeedSigningKey();
    const mldsaKey = makeMldsaKey();
    config.environment = "production";
    config.hostFeedFloor = null;
    config.hostTrustedPubkeys = [feedKey.publicKeyText];
    config.hostTrustedMldsaPubkeys = [mldsaKey.publicKeyText];
    try {
      await run(feedKey, mldsaKey);
    } finally {
      config.environment = originalEnvironment;
      config.hostFeedFloor = originalHostFloor;
      config.hostTrustedPubkeys = originalPubkeys;
      config.hostTrustedMldsaPubkeys = originalMldsaPubkeys;
    }
  }

  it("writes no stage evidence when minisign verification fails", async () => {
    await withKeys(async (feedKey, mldsaKey) => {
      await writeInstall();
      const client = await startRegistry(
        "bad-minisign",
        feedKey,
        mldsaKey,
        servers,
      );

      await expect(stageFrom(client)).rejects.toMatchObject({
        code: "E_HOST_VERIFY_FAILED",
      });

      expect(hostHasStageEvidence(hostHomeFor(ENV))).toBe(false);
    });
  });

  it("writes no stage evidence when the ML-DSA sidecar does not match", async () => {
    await withKeys(async (feedKey, mldsaKey) => {
      await writeInstall();
      const client = await startRegistry(
        "bad-sidecar",
        feedKey,
        mldsaKey,
        servers,
      );

      await expect(stageFrom(client)).rejects.toMatchObject({
        code: "E_HOST_VERIFY_FAILED",
      });

      expect(hostHasStageEvidence(hostHomeFor(ENV))).toBe(false);
    });
  });

  it("writes stage evidence bound to the staged record after both signatures pass", async () => {
    await withKeys(async (feedKey, mldsaKey) => {
      await writeInstall();
      const client = await startRegistry("valid", feedKey, mldsaKey, servers);

      const outcome = await stageFrom(client);

      expect(outcome).toMatchObject({
        outcome: "promoted",
        stagedVersion: "2.0.0",
      });
      const record = await readHostStagedRecordAt(stagedDirFor(ENV));
      if (record === null) {
        throw new Error("both signatures passed and left no staged record");
      }
      const evidence: unknown = JSON.parse(
        readFileSync(join(stagedDirFor(ENV), "staged.mldsa.json"), "utf8"),
      );
      expect(evidence).toEqual({
        stageId: record.stageId,
        archiveSha256: record.archiveSha256,
      });
    });
  });
});

describe("host update --force over a stage without matching ML-DSA evidence", () => {
  const servers: Server[] = [];

  beforeEach(() => {
    sandboxRoot = mkdtempSync(join(tmpdir(), "traycer-update-stage-evidence-"));
    osHome.current = sandboxRoot;
    manifestUrl.current = "";
  });

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(closeFaultServer));
    rmSync(sandboxRoot, { recursive: true, force: true });
  });

  it.each([
    [
      "host update --force plans an upgrade over a stage without matching ML-DSA evidence and installs the registry archive",
      "missing",
    ],
    [
      "host update --force plans an upgrade over a stage whose ML-DSA evidence names another stage and installs the registry archive",
      "other-stage",
    ],
    [
      "host update --force plans an upgrade over a stage whose ML-DSA evidence names another archive and installs the registry archive",
      "other-archive",
    ],
  ] as const)("%s", async (_title, shape) => {
    const originalEnvironment = config.environment;
    const originalHostFloor = config.hostFeedFloor;
    const originalPubkeys = config.hostTrustedPubkeys;
    const originalMldsaPubkeys = config.hostTrustedMldsaPubkeys;
    const feedKey = createFeedSigningKey();
    const mldsaKey = makeMldsaKey();
    config.environment = "production";
    config.hostFeedFloor = null;
    config.hostTrustedPubkeys = [feedKey.publicKeyText];
    config.hostTrustedMldsaPubkeys = [mldsaKey.publicKeyText];
    try {
      await writeInstall();
      const staged = await writeStage(BAD_STAGE_BYTES);
      writeMismatchedEvidence(shape, staged);
      const client = await startRegistry("valid", feedKey, mldsaKey, servers);

      const plan = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "install",
          versionRequest: null,
          allowDowngrade: false,
        },
        onProgress: () => {},
        registryClient: client,
      });
      expect(plan.kind).toBe("upgrade");

      await stageFrom(client);

      expect(readFileSync(installedExecutable(), "utf8")).toBe(INSTALLED_BYTES);
      expect(treeContains(hostHomeFor(ENV), BAD_STAGE_BYTES)).toBe(false);
      expect(
        readFileSync(join(stagedDirFor(ENV), executableBasename()), "utf8"),
      ).toBe(FRESH_BYTES);

      const applied = await applyForced();

      expect(applied.outcome).toBe("applied");
      expect(readFileSync(installedExecutable(), "utf8")).toBe(FRESH_BYTES);
      expect(existsSync(stagedDirFor(ENV))).toBe(false);
      expect(treeContains(hostHomeFor(ENV), BAD_STAGE_BYTES)).toBe(false);
    } finally {
      config.environment = originalEnvironment;
      config.hostFeedFloor = originalHostFloor;
      config.hostTrustedPubkeys = originalPubkeys;
      config.hostTrustedMldsaPubkeys = originalMldsaPubkeys;
    }
  });

  it("host update --force plans already-staged and installs that stage when its ML-DSA evidence matches", async () => {
    const originalEnvironment = config.environment;
    const originalHostFloor = config.hostFeedFloor;
    const originalPubkeys = config.hostTrustedPubkeys;
    const originalMldsaPubkeys = config.hostTrustedMldsaPubkeys;
    const feedKey = createFeedSigningKey();
    const mldsaKey = makeMldsaKey();
    config.environment = "production";
    config.hostFeedFloor = null;
    config.hostTrustedPubkeys = [feedKey.publicKeyText];
    config.hostTrustedMldsaPubkeys = [mldsaKey.publicKeyText];
    try {
      await writeInstall();
      const staged = await writeStage(VALID_STAGE_BYTES);
      await writeStageCountersignatureEvidence(stagedDirFor(ENV), staged);
      const client = await startRegistry("valid", feedKey, mldsaKey, servers);

      const plan = await resolveUpdatePlan({
        environment: ENV,
        request: {
          intent: "install",
          versionRequest: null,
          allowDowngrade: false,
        },
        onProgress: () => {},
        registryClient: client,
      });
      expect(plan.kind).toBe("already-staged");

      const applied = await applyForced();

      expect(applied.outcome).toBe("applied");
      expect(readFileSync(installedExecutable(), "utf8")).toBe(
        VALID_STAGE_BYTES,
      );
      expect((await readHostInstallRecord(ENV))?.version).toBe("2.0.0");
      expect(existsSync(stagedDirFor(ENV))).toBe(false);
    } finally {
      config.environment = originalEnvironment;
      config.hostFeedFloor = originalHostFloor;
      config.hostTrustedPubkeys = originalPubkeys;
      config.hostTrustedMldsaPubkeys = originalMldsaPubkeys;
    }
  });
});
