import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type { Server } from "node:http";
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
import {
  desktopAppRecordPath,
  serializeDesktopAppRecord,
} from "@traycer-clients/shared/host-update";
import { CURRENT_CLIENT_COMPATIBILITY_EPOCH } from "@traycer/protocol/framework/index";
import { createRegistryClient } from "../client";
import type { RegistryTransport } from "../client";
import { CLI_ERROR_CODES, CliError, cliError } from "../../runner/errors";
import {
  createFeedSigningKey,
  type FeedSigningKey,
} from "./signed-feed-test-helpers";
import { archiveManifestData, signedManifest } from "./manifest-test-helpers";
import {
  closeFaultServer,
  startFaultServer,
} from "./fault-server-test-helpers";

const manifestUrlMock = vi.hoisted(() => ({
  url: "https://registry.example.test/versions.signed.json",
}));

const testHomeMock = vi.hoisted(() => ({ path: "" }));

const loggerMock = vi.hoisted(() => ({
  debug: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("../../logger", () => ({
  createCliLogger: () => loggerMock,
  errorFromUnknown: (value: unknown) =>
    value instanceof Error ? value : new Error(String(value)),
}));

// What the volume says is free; `null` leaves the real answer.
const diskMock = vi.hoisted(() => ({ freeBytes: null as number | null }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    statfs: async (path: string) =>
      diskMock.freeBytes === null
        ? actual.statfs(path)
        : { bavail: diskMock.freeBytes, bsize: 1 },
  };
});

vi.mock("../manifest-url", () => ({
  resolveManifestUrl: () => ({ url: manifestUrlMock.url }),
}));

// Isolate the download cache so tests never write to the real ~/.traycer.
vi.mock("../../store/paths", async () => {
  const actual =
    await vi.importActual<typeof import("../../store/paths")>(
      "../../store/paths",
    );
  const cacheDir = (): string => join(tmpRoot, "download-cache");
  return {
    ...actual,
    cliSharedHomeDir: () => testHomeMock.path,
    hostHomeDir: () => testHomeMock.path,
    hostDownloadCacheDir: () => cacheDir(),
    ensureHostDownloadCacheDir: async () => {
      mkdirSync(cacheDir(), { recursive: true });
    },
  };
});

// Smoke-level test that wires the client end-to-end against a fake
// transport so we can assert manifest parsing, version resolution,
// yanked refusal, and platform unavailability without spinning up a
// real network. The minisign + sha256 chain is exercised by
// `minisign.test.ts`; here we focus on resolution and error mapping.

let tmpRoot: string;
let signingKey: FeedSigningKey;
let MANIFEST_BODY: string;
let FLOORED_MANIFEST_BODY: string;
let APP_FLOORED_MANIFEST_BODY: string;
const faultServers: Server[] = [];

beforeAll(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), "traycer-registry-client-"));
  testHomeMock.path = join(tmpRoot, "cli-home");
  mkdirSync(testHomeMock.path, { recursive: true });
  signingKey = createFeedSigningKey();
  writeFileSync(
    join(testHomeMock.path, "host-trusted-pubkeys"),
    `${signingKey.publicKeyText}\n`,
  );
  MANIFEST_BODY = signedManifest(MANIFEST_DATA, signingKey);
  FLOORED_MANIFEST_BODY = signedManifest(
    {
      ...MANIFEST_DATA,
      latest: "9.0.0",
      versions: [
        {
          ...MANIFEST_DATA.versions[0],
          version: "9.0.0",
          requiredCliVersion: "2.0.0",
        },
      ],
    },
    signingKey,
  );
  APP_FLOORED_MANIFEST_BODY = signedManifest(
    {
      ...MANIFEST_DATA,
      versions: MANIFEST_DATA.versions.map((entry) => ({
        ...entry,
        minimumEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH + 1,
      })),
    },
    signingKey,
  );
});

beforeEach(() => {
  loggerMock.debug.mockClear();
  loggerMock.error.mockClear();
  loggerMock.info.mockClear();
  loggerMock.warn.mockClear();
  manifestUrlMock.url = "https://registry.example.test/versions.signed.json";
  diskMock.freeBytes = null;
});

afterAll(async () => {
  vi.useRealTimers();
  await Promise.all(
    faultServers.splice(0).map((server) => closeFaultServer(server)),
  );
  rmSync(tmpRoot, { recursive: true, force: true });
});

const MANIFEST_DATA = {
  schemaVersion: 1,
  generatedAt: "2026-05-15T12:00:00Z",
  latest: "1.5.0",
  versions: [
    {
      version: "1.5.0",
      releasedAt: "2026-05-15T12:00:00Z",
      releaseNotesUrl: "https://example.com/notes/1.5.0",
      yanked: false,
      deprecationReason: null,
      requiredCliVersion: null,
      platforms: {
        "darwin-arm64": {
          available: true,
          unavailableReason: null,
          url: "https://example.com/d.tar.gz",
          sizeBytes: 16,
          sha256: "a".repeat(64),
          signatureUrl: "https://example.com/d.tar.gz.minisig",
          signatureAlgorithm: "minisign",
          publicKeyId: "deadbeefdeadbeef",
        },
        "linux-x64": {
          available: false,
          unavailableReason: "not built",
          url: "",
          sizeBytes: 0,
          sha256: "",
          signatureUrl: "",
          signatureAlgorithm: "minisign",
          publicKeyId: "",
        },
      },
    },
    {
      version: "1.4.0",
      releasedAt: "2026-04-01T00:00:00Z",
      releaseNotesUrl: "https://example.com/notes/1.4.0",
      yanked: true,
      deprecationReason: "CVE-2026-1234",
      requiredCliVersion: null,
      platforms: {
        "darwin-arm64": {
          available: true,
          unavailableReason: null,
          url: "https://example.com/d-1.4.0.tar.gz",
          sizeBytes: 16,
          sha256: "b".repeat(64),
          signatureUrl: "https://example.com/d-1.4.0.tar.gz.minisig",
          signatureAlgorithm: "minisign",
          publicKeyId: "deadbeefdeadbeef",
        },
      },
    },
  ],
};

/**
 * A manifest whose only entry declares a client floor. Kept separate from
 * `MANIFEST_DATA` rather than added to it: `latest` there is load-bearing for
 * most of this file, and a floored entry alongside it would be resolvable only
 * by explicit version - which is not the path an automatic update takes.
 */
function flooredTransport(): RegistryTransport {
  return { ...fakeTransport(), fetchText: async () => FLOORED_MANIFEST_BODY };
}

function fakeTransport(): RegistryTransport {
  return {
    fetchText: async () => MANIFEST_BODY,
    downloadToFile: async (opts) => {
      writeFileSync(opts.destPath, Buffer.alloc(opts.expectedSizeBytes));
      opts.onProgress({
        downloadedBytes: opts.expectedSizeBytes,
        totalBytes: opts.expectedSizeBytes,
      });
      return {
        downloadedBytes: opts.expectedSizeBytes,
        sha256: opts.expectedSha256,
      };
    },
  };
}

describe("registry client", () => {
  it("fails closed after a default-transport manifest blackhole", async () => {
    vi.useFakeTimers();
    let requestReceived: (() => void) | null = null;
    const received = new Promise<void>((resolve) => {
      requestReceived = resolve;
    });
    const baseUrl = await startFaultServer(() => {
      if (requestReceived !== null) requestReceived();
    }, faultServers);
    manifestUrlMock.url = `${baseUrl}/versions.signed.json`;
    const progress: string[] = [];
    let desktopInactivityExpired = false;
    let desktopInactivityTimer: NodeJS.Timeout | null = null;
    const resetDesktopInactivity = (): void => {
      if (desktopInactivityTimer !== null) {
        clearTimeout(desktopInactivityTimer);
      }
      desktopInactivityTimer = setTimeout(() => {
        desktopInactivityExpired = true;
      }, 45_000);
    };
    resetDesktopInactivity();
    const client = await createRegistryClient({
      environment: "production",
      transport: null,
      onProgress: (event) => {
        progress.push(event.stage);
        resetDesktopInactivity();
      },
      requireTrustedKeys: false,
    });
    const pending = client.fetchManifest();
    const outcome = pending.then(
      () => ({ kind: "ok" as const }),
      (error: unknown) => ({ kind: "error" as const, error }),
    );

    await received;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await vi.advanceTimersByTimeAsync(10_000);
      await vi.advanceTimersByTimeAsync(750);
    }

    const settled = await outcome;
    expect(settled.kind).toBe("error");
    if (settled.kind === "error") {
      expect(settled.error).toMatchObject({
        name: "CliError",
        code: "E_REGISTRY_UNAVAILABLE",
      });
    }
    expect(progress).toContain("registry-manifest-watchdog");
    expect(desktopInactivityExpired).toBe(false);
  });

  it("fails closed after a default-transport signature blackhole following a complete archive", async () => {
    vi.useFakeTimers();
    let signatureRequested: (() => void) | null = null;
    const signatureRequest = new Promise<void>((resolve) => {
      signatureRequested = resolve;
    });
    let archiveCompleted = false;
    let baseUrl = "";
    baseUrl = await startFaultServer((request, response) => {
      if (request.url === "/versions.signed.json") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          signedManifest(
            archiveManifestData(baseUrl, "deadbeefdeadbeef", []),
            signingKey,
          ),
        );
        return;
      }
      if (request.url === "/archive") {
        response.writeHead(200, { "content-length": "6", etag: '"etag-1"' });
        response.end("abcdef", () => {
          archiveCompleted = true;
        });
        return;
      }
      if (request.url === "/archive.minisig") {
        if (signatureRequested !== null) signatureRequested();
      }
    }, faultServers);
    manifestUrlMock.url = `${baseUrl}/versions.signed.json`;
    const progress: string[] = [];
    let desktopInactivityExpired = false;
    let desktopInactivityTimer: NodeJS.Timeout | null = null;
    const resetDesktopInactivity = (): void => {
      if (desktopInactivityTimer !== null) {
        clearTimeout(desktopInactivityTimer);
      }
      desktopInactivityTimer = setTimeout(() => {
        desktopInactivityExpired = true;
      }, 45_000);
    };
    resetDesktopInactivity();
    const client = await createRegistryClient({
      environment: "production",
      transport: null,
      onProgress: (event) => {
        progress.push(event.stage);
        resetDesktopInactivity();
      },
      requireTrustedKeys: false,
    });
    const { entry, asset } = await client.resolveAsset(
      "latest",
      "darwin-arm64",
    );
    const pending = client.downloadAndVerify(entry, asset, () => undefined);
    const outcome = pending.then(
      () => ({ kind: "ok" as const }),
      (error: unknown) => ({ kind: "error" as const, error }),
    );

    await signatureRequest;
    expect(archiveCompleted).toBe(true);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await vi.advanceTimersByTimeAsync(10_000);
      await vi.advanceTimersByTimeAsync(750);
    }

    const settled = await outcome;
    expect(settled.kind).toBe("error");
    if (settled.kind === "error") {
      expect(settled.error).toMatchObject({
        name: "CliError",
        code: "E_REGISTRY_UNAVAILABLE",
      });
    }
    expect(progress).toContain("registry-signature-watchdog");
    expect(desktopInactivityExpired).toBe(false);
  });

  it("surfaces manifest watchdog heartbeats through CLI progress", async () => {
    const progress: Array<{ stage: string; message: string }> = [];
    const client = await createRegistryClient({
      environment: "production",
      transport: {
        fetchText: async ({ onHeartbeat }) => {
          onHeartbeat?.({ phase: "watchdog", attempt: 1, maxAttempts: 4 });
          return MANIFEST_BODY;
        },
        downloadToFile: async () => ({ downloadedBytes: 0, sha256: "" }),
      },
      onProgress: (event) => {
        if (event.message !== null) {
          progress.push({ stage: event.stage, message: event.message });
        }
      },
      requireTrustedKeys: false,
    });

    await client.fetchManifest();

    expect(progress).toContainEqual({
      stage: "registry-manifest-watchdog",
      message: "fetching manifest stalled; retrying",
    });
  });

  it("keeps a verified archive when only the signature fetch fails", async () => {
    // A failed signature fetch says nothing about the SHA-checked bytes.
    let archivePath = "";
    const client = await createRegistryClient({
      environment: "production",
      transport: {
        fetchText: async ({ url }) => {
          if (url.endsWith(".minisig")) {
            throw cliError({
              code: CLI_ERROR_CODES.REGISTRY_UNAVAILABLE,
              message: "signature fetch failed",
              details: null,
              exitCode: 1,
            });
          }
          return MANIFEST_BODY;
        },
        downloadToFile: async (opts) => {
          archivePath = opts.destPath;
          writeFileSync(opts.destPath, Buffer.alloc(opts.expectedSizeBytes));
          return {
            downloadedBytes: opts.expectedSizeBytes,
            sha256: opts.expectedSha256,
          };
        },
      },
      onProgress: null,
      requireTrustedKeys: false,
    });
    const { entry, asset } = await client.resolveAsset(
      "latest",
      "darwin-arm64",
    );

    await expect(
      client.downloadAndVerify(entry, asset, () => undefined),
    ).rejects.toMatchObject({ code: "E_REGISTRY_UNAVAILABLE" });

    expect(existsSync(archivePath)).toBe(true);
    // The claim comes off so the next invocation can pick the archive up and
    // re-verify it over a single 416 round-trip.
    expect(existsSync(`${archivePath}.owner`)).toBe(false);
  });

  it("discards an archive the trust chain rejected", async () => {
    // The contrast to the case above: a signature that does not check out
    // condemns the bytes, and re-running would only reproduce the verdict.
    let archivePath = "";
    const client = await createRegistryClient({
      environment: "production",
      transport: {
        fetchText: async ({ url }) =>
          url.endsWith(".minisig") ? "not-a-signature" : MANIFEST_BODY,
        downloadToFile: async (opts) => {
          archivePath = opts.destPath;
          writeFileSync(opts.destPath, Buffer.alloc(opts.expectedSizeBytes));
          return {
            downloadedBytes: opts.expectedSizeBytes,
            sha256: opts.expectedSha256,
          };
        },
      },
      onProgress: null,
      requireTrustedKeys: false,
    });
    const { entry, asset } = await client.resolveAsset(
      "latest",
      "darwin-arm64",
    );

    await expect(
      client.downloadAndVerify(entry, asset, () => undefined),
    ).rejects.toMatchObject({ code: "E_HOST_VERIFY_FAILED" });

    expect(existsSync(archivePath)).toBe(false);
    expect(existsSync(`${archivePath}.owner`)).toBe(false);
  });

  it("quotes an attempt ceiling only when one actually binds", async () => {
    // `fetchText` gives up after 4 attempts, so "attempt 1/4" is a real
    // countdown. An archive download is bounded by consecutive stalls
    // instead - its attempt counter has a runaway guard, not a budget, and
    // quoting "attempt 1/200" would describe a countdown that is not
    // running.
    const progress: Array<{ stage: string; message: string }> = [];
    const client = await createRegistryClient({
      environment: "production",
      transport: {
        fetchText: async ({ onHeartbeat }) => {
          onHeartbeat?.({ phase: "attempt", attempt: 1, maxAttempts: 4 });
          return MANIFEST_BODY;
        },
        downloadToFile: async (opts) => {
          opts.onHeartbeat?.({
            phase: "attempt",
            attempt: 41,
            maxAttempts: null,
          });
          writeFileSync(opts.destPath, Buffer.alloc(opts.expectedSizeBytes));
          return {
            downloadedBytes: opts.expectedSizeBytes,
            sha256: opts.expectedSha256,
          };
        },
      },
      onProgress: (event) => {
        if (event.message !== null) {
          progress.push({ stage: event.stage, message: event.message });
        }
      },
      requireTrustedKeys: false,
    });
    const { entry, asset } = await client.resolveAsset(
      "latest",
      "darwin-arm64",
    );
    await expect(
      client.downloadAndVerify(entry, asset, () => undefined),
    ).rejects.toThrow();

    expect(progress).toContainEqual({
      stage: "registry-manifest-attempt",
      message: "fetching manifest (attempt 1/4)",
    });
    expect(progress).toContainEqual({
      stage: "registry-archive-attempt",
      message: "fetching host archive (attempt 41)",
    });
  });

  it("surfaces signature watchdog heartbeats before verification fails closed", async () => {
    const progress: Array<{ stage: string; message: string }> = [];
    const client = await createRegistryClient({
      environment: "production",
      transport: {
        fetchText: async ({ url, onHeartbeat }) => {
          if (url.endsWith(".minisig")) {
            onHeartbeat?.({ phase: "watchdog", attempt: 1, maxAttempts: 4 });
            return "";
          }
          return MANIFEST_BODY;
        },
        downloadToFile: async (opts) => {
          writeFileSync(opts.destPath, Buffer.alloc(opts.expectedSizeBytes));
          return {
            downloadedBytes: opts.expectedSizeBytes,
            sha256: opts.expectedSha256,
          };
        },
      },
      onProgress: (event) => {
        if (event.message !== null) {
          progress.push({ stage: event.stage, message: event.message });
        }
      },
      requireTrustedKeys: false,
    });
    const { entry, asset } = await client.resolveAsset(
      "latest",
      "darwin-arm64",
    );

    await expect(
      client.downloadAndVerify(entry, asset, () => undefined),
    ).rejects.toThrow();
    expect(progress).toContainEqual({
      stage: "registry-signature-watchdog",
      message: "fetching signature stalled; retrying",
    });
  });

  it("fetches and parses the manifest", async () => {
    const client = await createRegistryClient({
      environment: "production",
      transport: fakeTransport(),
      onProgress: null,
      requireTrustedKeys: false,
    });
    const manifest = await client.fetchManifest();
    expect(manifest.latest).toBe("1.5.0");
    expect(manifest.versions).toHaveLength(2);
  });

  it("logs manifest parse warnings while returning the usable manifest", async () => {
    const manifestWithDupe = {
      ...MANIFEST_DATA,
      versions: [...MANIFEST_DATA.versions, MANIFEST_DATA.versions[0]],
    };
    const client = await createRegistryClient({
      environment: "production",
      transport: {
        fetchText: async () => signedManifest(manifestWithDupe, signingKey),
        downloadToFile: async () => ({ downloadedBytes: 0, sha256: "" }),
      },
      onProgress: null,
      requireTrustedKeys: false,
    });

    const parsed = await client.fetchManifest();

    expect(parsed.versions).toHaveLength(2);
    expect(loggerMock.warn).toHaveBeenCalledWith(
      "Registry manifest entry skipped",
      expect.objectContaining({
        entryIndex: 2,
        warning: expect.stringContaining("duplicate version entry"),
      }),
    );
  });

  it("resolves 'latest' to the manifest's latest version", async () => {
    const client = await createRegistryClient({
      environment: "production",
      transport: fakeTransport(),
      onProgress: null,
      requireTrustedKeys: false,
    });
    const { entry, asset } = await client.resolveAsset(
      "latest",
      "darwin-arm64",
    );
    expect(entry.version).toBe("1.5.0");
    expect(asset.available).toBe(true);
  });

  it("refuses to resolve a yanked version", async () => {
    const client = await createRegistryClient({
      environment: "production",
      transport: fakeTransport(),
      onProgress: null,
      requireTrustedKeys: false,
    });
    await expect(client.resolveAsset("1.4.0", "darwin-arm64")).rejects.toThrow(
      /yanked/,
    );
  });

  // The client floor, at the seam that matters: `resolveAsset` is the one
  // place a host version is selected, and BOTH `install` and `download-stage`
  // come through it. The unit tests above pin the decision; these pin that the
  // decision is actually asked, and asked before anything is downloaded.
  it("refuses a version whose client floor this CLI is below", async () => {
    vi.stubEnv("TRAYCER_CLI_VERSION", "1.1.8");
    const client = await createRegistryClient({
      environment: "production",
      transport: flooredTransport(),
      onProgress: null,
      requireTrustedKeys: false,
    });
    let caught: unknown = null;
    try {
      await client.resolveAsset("latest", "darwin-arm64");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(CliError);
    if (caught instanceof CliError) {
      expect(caught.code).toBe("E_HOST_CLIENT_FLOOR_UNMET");
      expect(caught.message).toContain("2.0.0");
    }
    vi.unstubAllEnvs();
  });

  it("resolves the same version once the CLI meets the floor", async () => {
    vi.stubEnv("TRAYCER_CLI_VERSION", "2.0.0");
    const client = await createRegistryClient({
      environment: "production",
      transport: flooredTransport(),
      onProgress: null,
      requireTrustedKeys: false,
    });
    const { entry } = await client.resolveAsset("latest", "darwin-arm64");
    expect(entry.version).toBe("9.0.0");
    vi.unstubAllEnvs();
  });

  describe("a version that refuses the app on this computer", () => {
    const recordPath = (): string => desktopAppRecordPath(testHomeMock.path);

    function resolveLatest(): Promise<unknown> {
      return createRegistryClient({
        environment: "production",
        transport: {
          ...fakeTransport(),
          fetchText: async () => APP_FLOORED_MANIFEST_BODY,
        },
        onProgress: null,
        requireTrustedKeys: false,
      }).then((client) => client.resolveAsset("latest", "darwin-arm64"));
    }

    afterEach(() => {
      vi.unstubAllEnvs();
      rmSync(recordPath(), { force: true });
    });

    it("is refused when the app runs the CLI", async () => {
      vi.stubEnv("TRAYCER_HOST_UPDATE_INITIATOR", "desktop");
      await expect(resolveLatest()).rejects.toMatchObject({
        code: "E_HOST_CLIENT_FLOOR_UNMET",
        details: {
          minimumEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH + 1,
          appEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
        },
      });
    });

    it("is refused when the host updates itself beside that app", async () => {
      writeFileSync(
        recordPath(),
        serializeDesktopAppRecord({
          compatibilityEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
          executablePath: process.execPath,
        }),
      );
      await expect(resolveLatest()).rejects.toMatchObject({
        code: "E_HOST_CLIENT_FLOOR_UNMET",
      });
    });

    it("resolves on a computer without the app", async () => {
      await expect(resolveLatest()).resolves.toMatchObject({
        entry: { version: MANIFEST_DATA.latest },
      });
    });
  });

  // The named dev exemption, exercised through the real path: with no injected
  // version the CLI reports `0.0.0-local`, which is below every floor by
  // SemVer. Refusing it would leave a local build unable to install a floored
  // host at all.
  it("waives the floor for an unreleased CLI build", async () => {
    const client = await createRegistryClient({
      environment: "production",
      transport: flooredTransport(),
      onProgress: null,
      requireTrustedKeys: false,
    });
    const { entry } = await client.resolveAsset("latest", "darwin-arm64");
    expect(entry.version).toBe("9.0.0");
  });

  it("refuses to resolve a platform marked unavailable", async () => {
    const client = await createRegistryClient({
      environment: "production",
      transport: fakeTransport(),
      onProgress: null,
      requireTrustedKeys: false,
    });
    await expect(client.resolveAsset("latest", "linux-x64")).rejects.toThrow(
      /no available asset/,
    );
  });

  it("surfaces unknown version as REGISTRY_VERSION_NOT_FOUND", async () => {
    const client = await createRegistryClient({
      environment: "production",
      transport: fakeTransport(),
      onProgress: null,
      requireTrustedKeys: false,
    });
    let caught: unknown = null;
    try {
      await client.resolveAsset("9.9.9", "darwin-arm64");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(CliError);
    if (caught instanceof CliError) {
      expect(caught.code).toBe("E_REGISTRY_VERSION_NOT_FOUND");
    }
  });

  it("surfaces JSON parse errors as REGISTRY_UNAVAILABLE", async () => {
    const client = await createRegistryClient({
      environment: "production",
      transport: {
        fetchText: async () => "{ not valid json",
        downloadToFile: async () => ({ downloadedBytes: 0, sha256: "" }),
      },
      onProgress: null,
      requireTrustedKeys: false,
    });
    let caught: unknown = null;
    try {
      await client.fetchManifest();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(CliError);
    if (caught instanceof CliError) {
      expect(caught.code).toBe("E_REGISTRY_UNAVAILABLE");
    }
  });

  it("does not lose a destination archive on a happy-path download", async () => {
    const client = await createRegistryClient({
      environment: "production",
      transport: fakeTransport(),
      onProgress: null,
      requireTrustedKeys: false,
    });
    const { entry, asset } = await client.resolveAsset(
      "latest",
      "darwin-arm64",
    );
    let receivedProgress = false;
    // downloadAndVerify also runs minisign verify against the URL we
    // never actually serve - we expect it to fail at the signature
    // step. Catch that and confirm we got the download progress event
    // first.
    try {
      await client.downloadAndVerify(entry, asset, () => {
        receivedProgress = true;
      });
    } catch {
      // expected: no signature provided by the fake transport
    }
    expect(receivedProgress).toBe(true);
  });
});

describe("registry client on a full disk", () => {
  // The archive of `MANIFEST_DATA` is 16 bytes, so a whole try needs 100.
  async function download(
    transfer: (destPath: string) => void,
  ): Promise<{ archivePath: string; transfers: number; error: unknown }> {
    let archivePath = "";
    let transfers = 0;
    const client = await createRegistryClient({
      environment: "production",
      transport: {
        fetchText: async () => MANIFEST_BODY,
        downloadToFile: async (opts) => {
          archivePath = opts.destPath;
          transfers += 1;
          transfer(opts.destPath);
          return { downloadedBytes: 0, sha256: "" };
        },
      },
      onProgress: null,
      requireTrustedKeys: false,
    });
    const { entry, asset } = await client.resolveAsset(
      "latest",
      "darwin-arm64",
    );
    const error = await client
      .downloadAndVerify(entry, asset, () => undefined)
      .then(
        () => null,
        (cause: unknown) => cause,
      );
    return { archivePath, transfers, error };
  }

  // Ten bytes land and the connection drops, which keeps them.
  async function leavePartialDownload(): Promise<string> {
    const dropped = await download((destPath) => {
      writeFileSync(destPath, Buffer.alloc(10));
      throw cliError({
        code: CLI_ERROR_CODES.REGISTRY_UNAVAILABLE,
        message: "connection reset",
        details: null,
        exitCode: 1,
      });
    });
    expect(dropped.error).toMatchObject({ code: "E_REGISTRY_UNAVAILABLE" });
    expect(statSync(dropped.archivePath).size).toBe(10);
    return dropped.archivePath;
  }

  it("starts no transfer without the room, and removes the partial download", async () => {
    const archivePath = await leavePartialDownload();
    diskMock.freeBytes = 89;

    const refused = await download(() => undefined);

    expect(refused.error).toMatchObject({ code: "E_HOST_DISK_FULL" });
    expect(refused.transfers).toBe(0);
    expect(existsSync(archivePath)).toBe(false);
  });

  it("needs less room for a download that is partly there", async () => {
    await leavePartialDownload();
    diskMock.freeBytes = 90;

    const resumed = await download(() => undefined);

    expect(resumed.transfers).toBe(1);
  });

  it("refuses a transfer that fills the disk and keeps none of it", async () => {
    diskMock.freeBytes = 100;

    const full = await download((destPath) => {
      writeFileSync(destPath, Buffer.alloc(10));
      throw Object.assign(new Error("ENOSPC: simulated"), { code: "ENOSPC" });
    });

    expect(full.transfers).toBe(1);
    expect(full.error).toMatchObject({ code: "E_HOST_DISK_FULL" });
    expect(existsSync(full.archivePath)).toBe(false);
  });
});

// Quick sanity check the test environment can construct readable temp
// files - guards against a CI where /tmp isn't writable.
describe("tmpRoot wiring", () => {
  it("creates a real temp directory", () => {
    const probe = join(tmpRoot, "probe");
    writeFileSync(probe, "ok");
    expect(statSync(probe).size).toBe(2);
  });
});
