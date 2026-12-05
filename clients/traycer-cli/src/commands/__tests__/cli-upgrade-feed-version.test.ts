import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostPlatformKey } from "../../registry/types";

// A hostile or corrupt feed names a `version` that is a path. The feed reader
// is the real one here: only the document fetch beneath it is replaced, so
// the refusal is the reader's and no transfer or staging path ever sees it.

const mocks = vi.hoisted(() => ({
  feedBody: "",
  downloadCalls: [] as string[],
  fetchedUrls: [] as string[],
}));

vi.mock("../../registry/fetch-resource", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../registry/fetch-resource")>();
  return {
    ...actual,
    fetchText: async (url: string) => {
      mocks.fetchedUrls.push(url);
      return mocks.feedBody;
    },
    downloadToFile: async (opts: { readonly url: string }) => {
      mocks.downloadCalls.push(opts.url);
      throw new Error("test bug: a binary was requested");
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

let workHome: string;
let liveBinaryPath: string;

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

function feed(version: string, platformKey: HostPlatformKey): string {
  return JSON.stringify({
    schemaVersion: 1,
    generatedAt: "2026-05-01T00:00:00Z",
    latest: version,
    version,
    releaseNotesUrl: "https://example.test/release-notes",
    platforms: {
      [platformKey]: {
        available: true,
        unavailableReason: null,
        url: `https://example.test/cli/${platformKey}`,
        sizeBytes: 3,
        sha256: "a".repeat(64),
        signatureUrl: `https://example.test/cli/${platformKey}.minisig`,
        signatureAlgorithm: "minisign",
        publicKeyId: "test-key",
      },
    },
  });
}

function entriesBelow(root: string): string[] {
  return readdirSync(root, { recursive: true }).map(String);
}

describe("cli upgrade against a feed whose version is a path", () => {
  beforeEach(() => {
    workHome = mkdtempSync(join(tmpdir(), "traycer-cli-upgrade-feed-test-"));
    osHome.current = workHome;
    process.env.HOME = workHome;
    process.env.USERPROFILE = workHome;
    vi.resetModules();
    mocks.downloadCalls = [];
    mocks.fetchedUrls = [];

    liveBinaryPath = join(workHome, "bin", "traycer");
    mkdirSync(dirname(liveBinaryPath), { recursive: true });
    writeFileSync(liveBinaryPath, LIVE_BYTES);
    const manifestDir = join(workHome, ".traycer", "cli");
    mkdirSync(manifestDir, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(manifestDir, "manifest.json"),
      JSON.stringify({
        version: "1.0.0",
        installedAt: "2026-04-01T00:00:00Z",
        binaryPath: liveBinaryPath,
        source: "manual",
        pendingUpgrade: null,
      }),
      { encoding: "utf8", mode: 0o600 },
    );
  });

  afterEach(() => {
    if (ORIGINAL_HOME === undefined) delete process.env.HOME;
    else process.env.HOME = ORIGINAL_HOME;
    if (ORIGINAL_USERPROFILE === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = ORIGINAL_USERPROFILE;
    rmSync(workHome, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("refuses the feed before any transfer and creates nothing outside the install directory", async () => {
    const { currentCliPlatformKey } =
      await import("../../registry/cli-versions");
    mocks.feedBody = feed("../../escape", currentCliPlatformKey());
    const { buildCliUpgradeCommand } = await import("../cli-upgrade");

    await expect(
      buildCliUpgradeCommand({
        dryRun: false,
        targetVersion: null,
        allowDowngrade: false,
      })(fakeCtx()),
    ).rejects.toMatchObject({ code: "E_REGISTRY_UNAVAILABLE" });

    // The real reader ran and refused it.
    expect(mocks.fetchedUrls).toHaveLength(1);
    expect(mocks.downloadCalls).toEqual([]);
    expect(readdirSync(join(workHome, "bin"))).toEqual(["traycer"]);
    expect(readFileSync(liveBinaryPath, "utf8")).toBe(LIVE_BYTES);
    expect(
      entriesBelow(workHome).filter((entry) => entry.includes("escape")),
    ).toEqual([]);
    expect(
      readdirSync(dirname(workHome)).filter((name) =>
        name.startsWith("escape"),
      ),
    ).toEqual([]);
  });
});
