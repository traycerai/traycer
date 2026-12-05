import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CliVersionsManifest } from "../../registry/cli-versions";
import type { HostPlatformKey } from "../../registry/types";
import {
  closeFaultServer,
  startFaultServer,
} from "../../registry/__tests__/fault-server-test-helpers";
import {
  makeKey,
  makeSignatureFile,
  type GeneratedKey,
} from "../../registry/__tests__/minisign-test-helpers";
import {
  makeMldsaKey,
  mldsaSidecar,
  type MldsaKey,
} from "../../registry/__tests__/mldsa-test-helpers";

// `cli upgrade` in a build that bakes an ML-DSA key. The feed is unsigned, so
// the downloaded binary must carry a minisign signature under a baked key
// (whose id the feed pins) and an ML-DSA sidecar beside it, or it is deleted
// before anything is swapped. Everything runs for real against a loopback
// origin; only the feed document itself is injected, so it can name that
// origin.

const mocks = vi.hoisted(() => ({
  versionsManifest: null as CliVersionsManifest | null,
}));

vi.mock("../../registry/cli-versions", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../registry/cli-versions")>();
  return {
    ...actual,
    fetchCliVersions: async () => {
      if (mocks.versionsManifest === null) {
        throw new Error("test bug: versionsManifest not set");
      }
      return mocks.versionsManifest;
    },
  };
});

// `store/paths` binds its home root from `os.homedir()` at module load.
const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

import type { CommandContext } from "../../runner/runner";

const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_USERPROFILE = process.env.USERPROFILE;
const LIVE_BYTES = "original-live-bytes";
const NEW_BYTES = "signed-cli-bytes";
const TARGET_VERSION = "1.5.1";
const SIDECAR_MAX_BYTES = 16 * 1024;

let workHome: string;
let liveBinaryPath: string;
let minisignKey: GeneratedKey;
let mldsaKey: MldsaKey;
const servers: Server[] = [];

function fakeCtx(): CommandContext {
  return {
    runtime: {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive: false,
      environment: "production",
      logger: {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      },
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

function writeInstalledManifest(): void {
  const dir = join(workHome, ".traycer", "cli");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(dir, "manifest.json"),
    `${JSON.stringify(
      {
        version: "1.0.0",
        installedAt: "2026-04-01T00:00:00Z",
        binaryPath: liveBinaryPath,
        source: "manual",
        pendingUpgrade: null,
      },
      null,
      2,
    )}\n`,
    { encoding: "utf8", mode: 0o600 },
  );
}

function readManifest(): Record<string, unknown> {
  return JSON.parse(
    readFileSync(join(workHome, ".traycer", "cli", "manifest.json"), "utf8"),
  );
}

// What the origin serves besides the binary.
interface Served {
  readonly minisig: string;
  // null answers 404.
  readonly sidecar: string | null;
}

interface Origin {
  readonly requested: string[];
}

async function serveFeed(served: Served, feedKeyId: string): Promise<Origin> {
  const requested: string[] = [];
  const baseUrl = await startFaultServer((request, response) => {
    const path = request.url ?? "";
    requested.push(path);
    let body: string | null;
    if (path === "/cli") body = NEW_BYTES;
    else if (path === "/cli.minisig") body = served.minisig;
    else if (path === "/cli.minisig.mldsa") body = served.sidecar;
    else body = null;
    response.writeHead(body === null ? 404 : 200, {
      "content-length": String(Buffer.byteLength(body ?? "")),
    });
    response.end(body ?? "");
  }, servers);
  const { currentCliPlatformKey } = await import("../../registry/cli-versions");
  const platformKey: HostPlatformKey = currentCliPlatformKey();
  mocks.versionsManifest = {
    schemaVersion: 1,
    generatedAt: "2026-05-01T00:00:00Z",
    latest: TARGET_VERSION,
    version: TARGET_VERSION,
    releaseNotesUrl: "https://example.test/release-notes",
    compatibilityEpoch: null,
    platforms: {
      [platformKey]: {
        available: true,
        unavailableReason: null,
        url: `${baseUrl}/cli`,
        sizeBytes: Buffer.byteLength(NEW_BYTES),
        sha256: createHash("sha256").update(NEW_BYTES).digest("hex"),
        signatureUrl: `${baseUrl}/cli.minisig`,
        signatureAlgorithm: "minisign",
        publicKeyId: feedKeyId,
      },
    },
  };
  return { requested };
}

function minisign(key: GeneratedKey): string {
  return makeSignatureFile({
    message: Buffer.from(NEW_BYTES),
    key,
    trustedComment: "traycer-cli",
    prehashed: true,
  });
}

function validSidecar(minisig: string, key: MldsaKey): string {
  return mldsaSidecar(Buffer.from(NEW_BYTES), minisig, key);
}

async function bake(
  minisignKeys: readonly string[],
  mldsaKeys: readonly string[],
): Promise<void> {
  const { config } = await import("../../config");
  config.hostTrustedPubkeys = minisignKeys;
  config.hostTrustedMldsaPubkeys = mldsaKeys;
}

async function runUpgrade(): Promise<
  import("../../runner/runner").CommandResult
> {
  const { buildCliUpgradeCommand } = await import("../cli-upgrade");
  return buildCliUpgradeCommand({
    dryRun: false,
    targetVersion: null,
    allowDowngrade: false,
  })(fakeCtx());
}

// A refusal leaves nothing behind: no staged download next to the live
// binary, the live binary as it was, and no recorded pending upgrade.
function expectNothingSwapped(): void {
  expect(readFileSync(liveBinaryPath, "utf8")).toBe(LIVE_BYTES);
  expect(readdirSync(join(workHome, "bin"))).toEqual(["traycer"]);
  expect(readManifest()).toMatchObject({
    version: "1.0.0",
    pendingUpgrade: null,
  });
}

describe("cli upgrade signature checks", () => {
  beforeEach(async () => {
    workHome = mkdtempSync(join(tmpdir(), "traycer-cli-upgrade-sig-test-"));
    osHome.current = workHome;
    process.env.HOME = workHome;
    process.env.USERPROFILE = workHome;
    vi.resetModules();
    mocks.versionsManifest = null;
    minisignKey = makeKey();
    mldsaKey = makeMldsaKey();

    liveBinaryPath = join(workHome, "bin", "traycer");
    mkdirSync(join(workHome, "bin"), { recursive: true });
    writeFileSync(liveBinaryPath, LIVE_BYTES);
    writeInstalledManifest();
    await bake([minisignKey.trustedPublicKey.raw], [mldsaKey.publicKeyText]);
  });

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(closeFaultServer));
    if (ORIGINAL_HOME === undefined) delete process.env.HOME;
    else process.env.HOME = ORIGINAL_HOME;
    if (ORIGINAL_USERPROFILE === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = ORIGINAL_USERPROFILE;
    rmSync(workHome, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("installs a binary whose two signatures both verify", async () => {
    const minisig = minisign(minisignKey);
    const origin = await serveFeed(
      { minisig, sidecar: validSidecar(minisig, mldsaKey) },
      minisignKey.trustedPublicKey.keyId,
    );

    const result = await runUpgrade();

    expect(result.data).toMatchObject({
      status: "replaced",
      previousVersion: "1.0.0",
      currentVersion: TARGET_VERSION,
    });
    expect(readFileSync(liveBinaryPath, "utf8")).toBe(NEW_BYTES);
    expect(readManifest()).toMatchObject({
      version: TARGET_VERSION,
      pendingUpgrade: null,
    });
    expect(origin.requested).toContain("/cli.minisig.mldsa");
  });

  describe.each([
    [
      "a missing sidecar",
      (minisig: string) => ({ minisig, sidecar: null as string | null }),
    ],
    [
      "a flipped signature byte",
      (minisig: string) => {
        const object = JSON.parse(validSidecar(minisig, mldsaKey));
        const bytes = Buffer.from(object.sig, "base64");
        bytes[0] ^= 1;
        return {
          minisig,
          sidecar: `${JSON.stringify({ ...object, sig: bytes.toString("base64") })}\n`,
        };
      },
    ],
    [
      "a key id that is not trusted",
      (minisig: string) => ({
        minisig,
        sidecar: validSidecar(minisig, makeMldsaKey()),
      }),
    ],
    [
      "a sidecar over 16 KiB",
      (minisig: string) => ({
        minisig,
        sidecar: `${validSidecar(minisig, mldsaKey).trimEnd()}${" ".repeat(SIDECAR_MAX_BYTES)}`,
      }),
    ],
    [
      "a sidecar that covers a different .minisig",
      (minisig: string) => ({
        minisig,
        sidecar: validSidecar(
          makeSignatureFile({
            message: Buffer.from(NEW_BYTES),
            key: minisignKey,
            trustedComment: "another signature",
            prehashed: true,
          }),
          mldsaKey,
        ),
      }),
    ],
  ])("refuses %s", (_name, build) => {
    it("with HOST_VERIFY_FAILED and swaps nothing", async () => {
      const minisig = minisign(minisignKey);
      await serveFeed(build(minisig), minisignKey.trustedPublicKey.keyId);

      await expect(runUpgrade()).rejects.toMatchObject({
        code: "E_HOST_VERIFY_FAILED",
      });

      expectNothingSwapped();
    });
  });

  it("refuses a .minisig whose key id differs from the feed's publicKeyId", async () => {
    const minisig = minisign(minisignKey);
    await serveFeed(
      { minisig, sidecar: validSidecar(minisig, mldsaKey) },
      "0123456789abcdef",
    );

    await expect(runUpgrade()).rejects.toMatchObject({
      code: "E_HOST_VERIFY_FAILED",
    });

    expectNothingSwapped();
  });

  it("refuses a .minisig signed under a key the build does not trust", async () => {
    const stranger = makeKey();
    const minisig = minisign(stranger);
    await serveFeed(
      { minisig, sidecar: validSidecar(minisig, mldsaKey) },
      stranger.trustedPublicKey.keyId,
    );

    await expect(runUpgrade()).rejects.toMatchObject({
      code: "E_HOST_VERIFY_FAILED",
    });

    expectNothingSwapped();
  });

  it("keeps the sha256 check alone in a build that bakes no ML-DSA key", async () => {
    await bake([], []);
    const origin = await serveFeed(
      { minisig: "not a signature", sidecar: null },
      "0123456789abcdef",
    );

    const result = await runUpgrade();

    expect(result.data).toMatchObject({
      status: "replaced",
      currentVersion: TARGET_VERSION,
    });
    expect(readFileSync(liveBinaryPath, "utf8")).toBe(NEW_BYTES);
    expect(origin.requested).toEqual(["/cli"]);
  });
});
