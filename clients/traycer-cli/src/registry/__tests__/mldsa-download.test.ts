import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import type { Server, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ root: "", manifestUrl: "" }));

vi.mock("../../logger", () => ({
  createCliLogger: () => ({
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  }),
  errorFromUnknown: (value: unknown) =>
    value instanceof Error ? value : new Error(String(value)),
}));

vi.mock("../manifest-url", () => ({
  resolveManifestUrl: () => ({ url: state.manifestUrl }),
}));

vi.mock("../../store/paths", async (importActual) => {
  const actual = await importActual<typeof import("../../store/paths")>();
  const cacheDir = (): string => join(state.root, "download-cache");
  return {
    ...actual,
    cliSharedHomeDir: () => state.root,
    hostDownloadCacheDir: cacheDir,
    ensureHostDownloadCacheDir: async () => {
      mkdirSync(cacheDir(), { recursive: true });
    },
  };
});

import { config } from "../../config";
import { createRegistryClient } from "../client";
import {
  closeFaultServer,
  sha256,
  startFaultServer,
} from "./fault-server-test-helpers";
import { makeSignatureFile } from "./minisign-test-helpers";
import {
  makeMldsaKey,
  mldsaSidecar,
  mldsaSignature,
  type MldsaKey,
} from "./mldsa-test-helpers";
import {
  createFeedSigningKey,
  feedPayload,
  signFeedPayload,
  type FeedSigningKey,
} from "./signed-feed-test-helpers";

const ARCHIVE = "abcdef";

interface Reply {
  readonly status: number;
  readonly body: string;
}

let minisignKey: FeedSigningKey;
let mldsaKey: MldsaKey;
let originalEnvironment: string;
let originalHostFloor: string | null;
let originalPubkeys: readonly string[];
let originalMldsaPubkeys: readonly string[];
const servers: Server[] = [];

beforeEach(() => {
  state.root = mkdtempSync(join(tmpdir(), "traycer-mldsa-download-"));
  minisignKey = createFeedSigningKey();
  mldsaKey = makeMldsaKey();
  originalEnvironment = config.environment;
  originalHostFloor = config.hostFeedFloor;
  originalPubkeys = config.hostTrustedPubkeys;
  originalMldsaPubkeys = config.hostTrustedMldsaPubkeys;
  config.environment = "production";
  config.hostFeedFloor = null;
  config.hostTrustedPubkeys = [minisignKey.publicKeyText];
  config.hostTrustedMldsaPubkeys = [mldsaKey.publicKeyText];
});

afterEach(async () => {
  config.environment = originalEnvironment;
  config.hostFeedFloor = originalHostFloor;
  config.hostTrustedPubkeys = originalPubkeys;
  config.hostTrustedMldsaPubkeys = originalMldsaPubkeys;
  await Promise.all(servers.splice(0).map(closeFaultServer));
  rmSync(state.root, { recursive: true, force: true });
});

function minisign(prehashed: boolean, trustedComment: string): string {
  return makeSignatureFile({
    message: Buffer.from(ARCHIVE),
    key: minisignKey.key,
    trustedComment,
    prehashed,
  });
}

// The feed envelope carries its own countersignature, so a baked build
// accepts the manifest and the verdict under test is the archive's.
function manifest(baseUrl: string): string {
  const payload = JSON.stringify(
    feedPayload({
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
              url: `${baseUrl}/archive`,
              sizeBytes: ARCHIVE.length,
              sha256: sha256(ARCHIVE),
              signatureUrl: `${baseUrl}/archive.minisig`,
              signatureAlgorithm: "minisign",
              publicKeyId: minisignKey.keyId,
            },
          },
        },
      ],
    }),
  );
  const envelope = signFeedPayload(payload, minisignKey);
  const parsed: { readonly signature: string } = JSON.parse(envelope);
  return JSON.stringify({
    ...parsed,
    mldsa: mldsaSignature(Buffer.from(payload), parsed.signature, mldsaKey),
  });
}

function send(response: ServerResponse, reply: Reply): void {
  response.writeHead(reply.status, {
    "content-length": String(Buffer.byteLength(reply.body)),
  });
  response.end(reply.body);
}

async function download(
  signature: string,
  sidecar: Reply,
): Promise<{
  readonly result: Promise<{ readonly archivePath: string }>;
  readonly requested: string[];
}> {
  const requested: string[] = [];
  let baseUrl = "";
  baseUrl = await startFaultServer((request, response) => {
    const path = request.url ?? "";
    requested.push(path);
    if (path === "/versions.signed.json") {
      send(response, { status: 200, body: manifest(baseUrl) });
    } else if (path === "/archive") {
      send(response, { status: 200, body: ARCHIVE });
    } else if (path === "/archive.minisig") {
      send(response, { status: 200, body: signature });
    } else {
      send(response, sidecar);
    }
  }, servers);
  state.manifestUrl = `${baseUrl}/versions.signed.json`;
  const client = await createRegistryClient({
    environment: "production",
    transport: null,
    onProgress: null,
    requireTrustedKeys: false,
  });
  const { entry, asset } = await client.resolveAsset("latest", "darwin-arm64");
  const result = client.downloadAndVerify(entry, asset, () => undefined);
  // Settle before returning so the caller can inspect the disk and requests.
  await result.catch(() => undefined);
  return { result, requested };
}

// The cached archive's name is private to the cache, so look for its bytes.
function cachedArchives(): string[] {
  const dir = join(state.root, "download-cache");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(
    (name) => readFileSync(join(dir, name), "utf8") === ARCHIVE,
  );
}

function validSidecar(signature: string): string {
  return mldsaSidecar(Buffer.from(ARCHIVE), signature, mldsaKey);
}

describe("downloaded archive countersignature", () => {
  it.each([
    ["prehashed", true],
    ["pure", false],
  ])("accepts a sidecar over a %s minisign signature", async (_n, mode) => {
    const signature = minisign(mode, "archive");

    const { result, requested } = await download(signature, {
      status: 200,
      body: validSidecar(signature),
    });

    await expect(result).resolves.toMatchObject({
      archiveSha256: sha256(ARCHIVE),
    });
    expect(requested).toContain("/archive.minisig.mldsa");
  });

  it("discards the archive when the origin has no sidecar", async () => {
    const { result } = await download(minisign(true, "archive"), {
      status: 404,
      body: "",
    });

    await expect(result).rejects.toMatchObject({
      code: "E_HOST_VERIFY_FAILED",
    });
    expect(cachedArchives()).toEqual([]);
  });

  it("discards the archive when the sidecar covers another minisig", async () => {
    const { result } = await download(minisign(true, "served"), {
      status: 200,
      body: validSidecar(minisign(true, "countersigned")),
    });

    await expect(result).rejects.toMatchObject({
      code: "E_HOST_VERIFY_FAILED",
    });
    expect(cachedArchives()).toEqual([]);
  });

  it("keeps the archive for resume when the sidecar fetch keeps failing", async () => {
    const { result, requested } = await download(minisign(true, "archive"), {
      status: 503,
      body: "",
    });

    await expect(result).rejects.toMatchObject({
      code: "E_REGISTRY_UNAVAILABLE",
    });
    expect(
      requested.filter((path) => path.endsWith(".mldsa")).length,
    ).toBeGreaterThan(1);
    expect(cachedArchives()).toHaveLength(1);
  });

  it("refuses a sidecar over 16 KiB even when its JSON is valid", async () => {
    const signature = minisign(true, "archive");

    const { result } = await download(signature, {
      status: 200,
      body: `${validSidecar(signature).trimEnd()}${" ".repeat(16 * 1024)}`,
    });

    await expect(result).rejects.toThrow(/16384/);
  });

  it("requests no sidecar in a build that bakes no ML-DSA key", async () => {
    config.hostTrustedMldsaPubkeys = [];

    const { result, requested } = await download(minisign(true, "archive"), {
      status: 404,
      body: "",
    });

    await expect(result).resolves.toMatchObject({
      archiveSha256: sha256(ARCHIVE),
    });
    expect(requested.filter((path) => path.endsWith(".mldsa"))).toEqual([]);
  });
});
