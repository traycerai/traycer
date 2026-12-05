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
  // When set, `rename` onto THIS path fails with EBUSY: the supervisor
  // holding the live binary, as the swap sees it.
  renameLockedDest: null as string | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: async (from: Parameters<typeof actual.rename>[0], to: string) => {
      if (mocks.renameLockedDest !== null && to === mocks.renameLockedDest) {
        const err: NodeJS.ErrnoException = new Error(
          `EBUSY: resource busy or locked, rename -> '${to}'`,
        );
        err.code = "EBUSY";
        throw err;
      }
      return actual.rename(from, to);
    },
  };
});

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
const MINISIG_MAX_BYTES = 1024 * 1024;

let workHome: string;
let liveBinaryPath: string;
let platformKey: HostPlatformKey;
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

interface Reply {
  readonly status: number;
  readonly body: string;
}

// What the origin serves: the binary and the two signature documents.
interface Served {
  readonly binary: string;
  readonly minisig: Reply;
  readonly sidecar: Reply;
}

const NOT_FOUND: Reply = { status: 404, body: "" };

function ok(body: string): Reply {
  return { status: 200, body };
}

interface Origin {
  readonly requested: string[];
  // Replaces what the origin serves, and the feed's sha256 with it.
  readonly serve: (served: Served) => void;
}

async function serveFeed(initial: Served, feedKeyId: string): Promise<Origin> {
  const requested: string[] = [];
  let served = initial;
  let publish: (binary: string) => void = () => undefined;
  const baseUrl = await startFaultServer((request, response) => {
    const path = request.url ?? "";
    requested.push(path);
    let reply: Reply;
    if (path === "/cli") reply = ok(served.binary);
    else if (path === "/cli.minisig") reply = served.minisig;
    else if (path === "/cli.minisig.mldsa") reply = served.sidecar;
    else reply = NOT_FOUND;
    response.writeHead(reply.status, {
      "content-length": String(Buffer.byteLength(reply.body)),
    });
    response.end(reply.body);
  }, servers);
  publish = (binary) => {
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
          sizeBytes: Buffer.byteLength(binary),
          sha256: createHash("sha256").update(binary).digest("hex"),
          signatureUrl: `${baseUrl}/cli.minisig`,
          signatureAlgorithm: "minisign",
          publicKeyId: feedKeyId,
        },
      },
    };
  };
  publish(initial.binary);
  return {
    requested,
    serve: (next) => {
      served = next;
      publish(next.binary);
    },
  };
}

// The trusted comment the release pipeline signs.
function releaseComment(version: string, platform: string): string {
  return `traycer-cli ${version} ${platform}`;
}

function minisign(binary: string, key: GeneratedKey, comment: string): string {
  return makeSignatureFile({
    message: Buffer.from(binary),
    key,
    trustedComment: comment,
    prehashed: true,
  });
}

function validSidecar(binary: string, minisig: string, key: MldsaKey): string {
  return mldsaSidecar(Buffer.from(binary), minisig, key);
}

// A binary signed the way the release pipeline signs the feed's offer.
function signedServed(binary: string): Served {
  const minisig = minisign(
    binary,
    minisignKey,
    releaseComment(TARGET_VERSION, platformKey),
  );
  return {
    binary,
    minisig: ok(minisig),
    sidecar: ok(validSidecar(binary, minisig, mldsaKey)),
  };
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

// Files the upgrade left beside the live binary, by staging suffix.
function stagedFiles(stage: "download" | "ready"): string[] {
  return readdirSync(join(workHome, "bin")).filter(
    (name) =>
      name.startsWith(`.traycer-upgrade-${TARGET_VERSION}-`) &&
      name.includes(`.${stage}`),
  );
}

// A refusal leaves nothing behind: no staged file next to the live binary,
// the live binary as it was, and no recorded pending upgrade.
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
    mocks.renameLockedDest = null;
    const { currentCliPlatformKey } =
      await import("../../registry/cli-versions");
    platformKey = currentCliPlatformKey();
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
    const origin = await serveFeed(
      signedServed(NEW_BYTES),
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
    expect(readdirSync(join(workHome, "bin"))).toEqual(["traycer"]);
  });

  describe.each<readonly [string, (base: Served) => Served]>([
    ["a missing sidecar", (base) => ({ ...base, sidecar: NOT_FOUND })],
    [
      "a flipped signature byte",
      (base) => {
        const object = JSON.parse(base.sidecar.body);
        const bytes = Buffer.from(object.sig, "base64");
        bytes[0] ^= 1;
        return {
          ...base,
          sidecar: ok(
            `${JSON.stringify({ ...object, sig: bytes.toString("base64") })}\n`,
          ),
        };
      },
    ],
    [
      "a key id that is not trusted",
      (base) => ({
        ...base,
        sidecar: ok(
          validSidecar(base.binary, base.minisig.body, makeMldsaKey()),
        ),
      }),
    ],
    [
      "a sidecar over 16 KiB",
      (base) => ({
        ...base,
        sidecar: ok(
          `${base.sidecar.body.trimEnd()}${" ".repeat(SIDECAR_MAX_BYTES)}`,
        ),
      }),
    ],
    [
      "a sidecar that covers a different .minisig",
      (base) => ({
        ...base,
        sidecar: ok(
          validSidecar(
            base.binary,
            minisign(base.binary, minisignKey, "another signature"),
            mldsaKey,
          ),
        ),
      }),
    ],
    [
      "valid signatures whose comment names another version",
      (base) => {
        const minisig = minisign(
          base.binary,
          minisignKey,
          releaseComment("1.5.0", platformKey),
        );
        return {
          ...base,
          minisig: ok(minisig),
          sidecar: ok(validSidecar(base.binary, minisig, mldsaKey)),
        };
      },
    ],
    [
      "valid signatures whose comment names another platform",
      (base) => {
        const minisig = minisign(
          base.binary,
          minisignKey,
          releaseComment(TARGET_VERSION, "another-platform"),
        );
        return {
          ...base,
          minisig: ok(minisig),
          sidecar: ok(validSidecar(base.binary, minisig, mldsaKey)),
        };
      },
    ],
    [
      "a .minisig the origin does not have",
      (base) => ({ ...base, minisig: NOT_FOUND }),
    ],
    [
      "a .minisig over 1 MiB",
      (base) => ({
        ...base,
        minisig: ok("x".repeat(MINISIG_MAX_BYTES + 1)),
      }),
    ],
  ])("refuses %s", (_name, spoil) => {
    it("with HOST_VERIFY_FAILED, deletes the download and swaps nothing", async () => {
      await serveFeed(
        spoil(signedServed(NEW_BYTES)),
        minisignKey.trustedPublicKey.keyId,
      );

      await expect(runUpgrade()).rejects.toMatchObject({
        code: "E_HOST_VERIFY_FAILED",
      });

      expectNothingSwapped();
    });
  });

  it("refuses a .minisig whose key id differs from the feed's publicKeyId", async () => {
    await serveFeed(signedServed(NEW_BYTES), "0123456789abcdef");

    await expect(runUpgrade()).rejects.toMatchObject({
      code: "E_HOST_VERIFY_FAILED",
    });

    expectNothingSwapped();
  });

  it("refuses a .minisig signed under a key the build does not trust", async () => {
    const stranger = makeKey();
    const minisig = minisign(
      NEW_BYTES,
      stranger,
      releaseComment(TARGET_VERSION, platformKey),
    );
    await serveFeed(
      {
        binary: NEW_BYTES,
        minisig: ok(minisig),
        sidecar: ok(validSidecar(NEW_BYTES, minisig, mldsaKey)),
      },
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
      { binary: NEW_BYTES, minisig: ok("not a signature"), sidecar: NOT_FOUND },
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

  it("keeps the download for the next attempt when the .minisig keeps failing", async () => {
    const origin = await serveFeed(
      { ...signedServed(NEW_BYTES), minisig: { status: 503, body: "" } },
      minisignKey.trustedPublicKey.keyId,
    );

    await expect(runUpgrade()).rejects.toMatchObject({
      code: "E_REGISTRY_UNAVAILABLE",
    });

    expect(
      origin.requested.filter((path) => path === "/cli.minisig").length,
    ).toBeGreaterThan(1);
    expect(stagedFiles("download")).toHaveLength(1);
    expect(stagedFiles("ready")).toEqual([]);
    expect(readFileSync(liveBinaryPath, "utf8")).toBe(LIVE_BYTES);
    expect(readManifest()).toMatchObject({
      version: "1.0.0",
      pendingUpgrade: null,
    });
  }, 20_000);

  // A pending upgrade names the `.ready` file and a later restart publishes
  // whatever it holds, so a retry that fails must not touch it.
  it("publishes the verified bytes of a pending upgrade after a later retry fails", async () => {
    const origin = await serveFeed(
      signedServed(NEW_BYTES),
      minisignKey.trustedPublicKey.keyId,
    );
    mocks.renameLockedDest = liveBinaryPath;

    const first = await runUpgrade();

    expect(first.data).toMatchObject({
      status: "pending-upgrade",
      reason: "binary-locked",
    });
    const [readyName] = stagedFiles("ready");
    const readyPath = join(workHome, "bin", readyName);
    expect(readFileSync(readyPath, "utf8")).toBe(NEW_BYTES);
    expect(readManifest()).toMatchObject({
      pendingUpgrade: { version: TARGET_VERSION, stagedBinaryPath: readyPath },
    });

    // The origin now serves other bytes, with the feed's sha256 to match,
    // and cannot produce their signature.
    const other = "unverified-other-bytes";
    origin.serve({
      ...signedServed(other),
      minisig: { status: 503, body: "" },
    });
    await expect(runUpgrade()).rejects.toMatchObject({
      code: "E_REGISTRY_UNAVAILABLE",
    });

    expect(readFileSync(readyPath, "utf8")).toBe(NEW_BYTES);
    expect(readManifest()).toMatchObject({
      pendingUpgrade: { version: TARGET_VERSION, stagedBinaryPath: readyPath },
    });

    mocks.renameLockedDest = null;
    const { finalizePendingCliUpgrade } = await import("../cli-upgrade");
    const outcome = await finalizePendingCliUpgrade({
      environment: "production",
    });

    expect(outcome).toMatchObject({ status: "finalised" });
    expect(readFileSync(liveBinaryPath, "utf8")).toBe(NEW_BYTES);
  }, 30_000);
});
