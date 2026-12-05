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
import {
  makeKey,
  makeSignatureFile,
  type GeneratedKey,
} from "./minisign-test-helpers";
import {
  makeMldsaKey,
  mldsaSidecar,
  withNonUtf8Comment,
  type MldsaKey,
} from "./mldsa-test-helpers";

const ARCHIVE = "abcdef";

interface Reply {
  readonly status: number;
  readonly body: string | Buffer;
}

let minisignKey: GeneratedKey;
let mldsaKey: MldsaKey;
let originalEnvironment: string;
let originalPubkeys: readonly string[];
let originalMldsaPubkeys: readonly string[];
const servers: Server[] = [];

beforeEach(() => {
  state.root = mkdtempSync(join(tmpdir(), "traycer-mldsa-download-"));
  minisignKey = makeKey();
  mldsaKey = makeMldsaKey();
  originalEnvironment = config.environment;
  originalPubkeys = config.hostTrustedPubkeys;
  originalMldsaPubkeys = config.hostTrustedMldsaPubkeys;
  config.environment = "production";
  config.hostTrustedPubkeys = [minisignKey.trustedPublicKey.raw];
  config.hostTrustedMldsaPubkeys = [mldsaKey.publicKeyText];
});

afterEach(async () => {
  config.environment = originalEnvironment;
  config.hostTrustedPubkeys = originalPubkeys;
  config.hostTrustedMldsaPubkeys = originalMldsaPubkeys;
  await Promise.all(servers.splice(0).map(closeFaultServer));
  rmSync(state.root, { recursive: true, force: true });
});

function minisign(prehashed: boolean, trustedComment: string): string {
  return makeSignatureFile({
    message: Buffer.from(ARCHIVE),
    key: minisignKey,
    trustedComment,
    prehashed,
  });
}

function manifest(baseUrl: string): string {
  return JSON.stringify({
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
            url: `${baseUrl}/archive`,
            sizeBytes: ARCHIVE.length,
            sha256: sha256(ARCHIVE),
            signatureUrl: `${baseUrl}/archive.minisig`,
            signatureAlgorithm: "minisign",
            publicKeyId: minisignKey.trustedPublicKey.keyId,
          },
        },
      },
    ],
  });
}

function send(response: ServerResponse, reply: Reply): void {
  response.writeHead(reply.status, {
    "content-length": String(Buffer.byteLength(reply.body)),
  });
  response.end(reply.body);
}

interface Download {
  readonly result: Promise<{ readonly archivePath: string }>;
  readonly requested: string[];
}

async function download(
  signature: string | Buffer,
  sidecar: Reply,
): Promise<Download> {
  const requested: string[] = [];
  let baseUrl = "";
  baseUrl = await startFaultServer((request, response) => {
    const path = request.url ?? "";
    requested.push(path);
    if (path === "/versions.json") {
      send(response, { status: 200, body: manifest(baseUrl) });
    } else if (path === "/archive") {
      send(response, { status: 200, body: ARCHIVE });
    } else if (path === "/archive.minisig") {
      send(response, { status: 200, body: signature });
    } else {
      send(response, sidecar);
    }
  }, servers);
  state.manifestUrl = `${baseUrl}/versions.json`;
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

function validSidecar(signature: string | Buffer): string {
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

  it("discards the archive over a sidecar past 16 KiB with valid JSON", async () => {
    const signature = minisign(true, "archive");

    const { result } = await download(signature, {
      status: 200,
      body: `${validSidecar(signature).trimEnd()}${" ".repeat(16 * 1024)}`,
    });

    await expect(result).rejects.toMatchObject({
      code: "E_HOST_VERIFY_FAILED",
    });
    expect(cachedArchives()).toEqual([]);
  });

  it.each([
    ["malformed JSON", () => "not json\n"],
    [
      "a flipped signature byte",
      (signature: string) => {
        const object = JSON.parse(validSidecar(signature));
        const bytes = Buffer.from(object.sig, "base64");
        bytes[0] ^= 1;
        return `${JSON.stringify({ ...object, sig: bytes.toString("base64") })}\n`;
      },
    ],
    [
      "an untrusted key",
      (signature: string) =>
        mldsaSidecar(Buffer.from(ARCHIVE), signature, makeMldsaKey()),
    ],
  ])("discards the archive over %s", async (_name, sidecar) => {
    const signature = minisign(true, "archive");

    const { result } = await download(signature, {
      status: 200,
      body: sidecar(signature),
    });

    await expect(result).rejects.toMatchObject({
      code: "E_HOST_VERIFY_FAILED",
    });
    expect(cachedArchives()).toEqual([]);
  });

  it("covers the minisig's exact bytes, not its decoded text", async () => {
    const signature = withNonUtf8Comment(minisign(true, "archive"));

    const { result } = await download(signature, {
      status: 200,
      body: validSidecar(signature),
    });

    await expect(result).resolves.toMatchObject({
      archiveSha256: sha256(ARCHIVE),
    });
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
