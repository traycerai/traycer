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
  withNonUtf8Comment,
  type MldsaKey,
} from "./mldsa-test-helpers";
import {
  createFeedSigningKey,
  type FeedSigningKey,
} from "./signed-feed-test-helpers";
import {
  archiveManifestData,
  signedManifest,
  type ArchiveMirror,
} from "./manifest-test-helpers";

const ARCHIVE = "abcdef";

interface Reply {
  readonly status: number;
  readonly body: string | Buffer;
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

// The primary's signature URL, written over the test origin.
type SignatureUrlAt = (baseUrl: string) => string;

const SIBLING_SIGNATURE: SignatureUrlAt = (baseUrl) =>
  `${baseUrl}/archive.minisig`;

// The feed envelope carries its own countersignature, so a baked build
// accepts the manifest and the verdict under test is the archive's.
function manifest(
  baseUrl: string,
  mirrors: readonly ArchiveMirror[],
  signatureUrlAt: SignatureUrlAt,
): string {
  const envelope: { readonly payload: string; readonly signature: string } =
    JSON.parse(
      signedManifest(
        JSON.parse(
          JSON.stringify(
            archiveManifestData(baseUrl, minisignKey.keyId, mirrors),
          ).replace(
            `${baseUrl}/archive.minisig"`,
            `${signatureUrlAt(baseUrl)}"`,
          ),
        ),
        minisignKey,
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

function send(response: ServerResponse, reply: Reply): void {
  response.writeHead(reply.status, {
    "content-length": String(Buffer.byteLength(reply.body)),
  });
  response.end(reply.body);
}

// What one origin serves for the signature and for its sidecar.
interface Origin {
  readonly signature: string | Buffer;
  readonly sidecar: Reply;
}

interface Download {
  readonly result: Promise<{ readonly archivePath: string }>;
  readonly requested: string[];
}

async function downloadFrom(
  primary: Origin,
  mirror: Origin | null,
  signatureUrlAt: SignatureUrlAt,
): Promise<Download> {
  const requested: string[] = [];
  let baseUrl = "";
  baseUrl = await startFaultServer((request, response) => {
    const path = request.url ?? "";
    requested.push(path);
    const origin = path.startsWith("/mirror/") ? mirror : primary;
    if (path === "/versions.signed.json") {
      const mirrors =
        mirror === null
          ? []
          : [
              {
                url: `${baseUrl}/mirror/archive`,
                signatureUrl: `${baseUrl}/mirror/archive.minisig`,
              },
            ];
      send(response, {
        status: 200,
        body: manifest(baseUrl, mirrors, signatureUrlAt),
      });
    } else if (path.endsWith("/archive")) {
      send(response, { status: 200, body: ARCHIVE });
    } else if (origin === null) {
      send(response, { status: 404, body: "" });
    } else if (/^(\/|.*\.minisig)(\?|$)/.test(path)) {
      send(response, { status: 200, body: origin.signature });
    } else {
      send(response, origin.sidecar);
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

function download(
  signature: string | Buffer,
  sidecar: Reply,
): Promise<Download> {
  return downloadFrom({ signature, sidecar }, null, SIBLING_SIGNATURE);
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

  it.each([
    ["primary has none and the mirror is down", 404, 503],
    ["primary is down and the mirror has none", 503, 404],
  ])(
    "reports the trust failure when the %s",
    async (_name, primaryStatus, mirrorStatus) => {
      const signature = minisign(true, "archive");

      const { result, requested } = await downloadFrom(
        { signature, sidecar: { status: primaryStatus, body: "" } },
        { signature, sidecar: { status: mirrorStatus, body: "" } },
        SIBLING_SIGNATURE,
      );

      await expect(result).rejects.toMatchObject({
        code: "E_HOST_VERIFY_FAILED",
      });
      expect(requested).toContain("/mirror/archive.minisig.mldsa");
      expect(cachedArchives()).toEqual([]);
    },
  );

  it("accepts the mirror's valid pair when the primary has no sidecar", async () => {
    // Different signatures, and only the mirror's is countersigned.
    const mirrored = minisign(true, "mirror");

    const { result } = await downloadFrom(
      {
        signature: minisign(true, "primary"),
        sidecar: { status: 404, body: "" },
      },
      {
        signature: mirrored,
        sidecar: { status: 200, body: validSidecar(mirrored) },
      },
      SIBLING_SIGNATURE,
    );

    await expect(result).resolves.toMatchObject({
      archiveSha256: sha256(ARCHIVE),
    });
  });

  it.each([
    ["with", true],
    ["without", false],
  ])(
    "reports a shut-down HTTP client over an earlier trust failure, %s a baked key",
    async (_name, baked) => {
      if (!baked) config.hostTrustedMldsaPubkeys = [];
      const realFetch = globalThis.fetch;
      vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
        String(input).endsWith("/mirror/archive.minisig")
          ? Promise.reject(
              new TypeError("fetch failed", {
                cause: Object.assign(new Error("The client is closed"), {
                  code: "UND_ERR_CLOSED",
                }),
              }),
            )
          : realFetch(input, init),
      );
      const origin = {
        signature: "not-a-signature",
        sidecar: { status: 404, body: "" },
      };

      try {
        const { result } = await downloadFrom(
          origin,
          origin,
          SIBLING_SIGNATURE,
        );

        await expect(result).rejects.toMatchObject({ code: "E_UNEXPECTED" });
        expect(cachedArchives()).toHaveLength(1);
      } finally {
        vi.restoreAllMocks();
      }
    },
  );

  it("puts the sidecar suffix on the signature URL's path, keeping its query", async () => {
    const signature = minisign(true, "archive");

    const { result, requested } = await downloadFrom(
      { signature, sidecar: { status: 200, body: validSidecar(signature) } },
      null,
      (baseUrl) => `${baseUrl}/archive.minisig?download=1`,
    );

    await expect(result).resolves.toMatchObject({
      archiveSha256: sha256(ARCHIVE),
    });
    expect(requested.filter((path) => path.includes("minisig"))).toEqual([
      "/archive.minisig?download=1",
      "/archive.minisig.mldsa?download=1",
    ]);
  });

  it.each<readonly [string, SignatureUrlAt, string]>([
    ["a query and no path", (base) => `${base}?download=1`, "?download=1"],
    ["neither a path nor a query", (base) => base, ""],
    [
      "an extra slash after its scheme",
      (base) => base.replace("//", "///"),
      "",
    ],
  ])(
    "keeps the host of a signature URL with %s",
    async (_n, signatureUrlAt, query) => {
      const signature = minisign(true, "archive");
      const fetched = vi.spyOn(globalThis, "fetch");

      try {
        const { result, requested } = await downloadFrom(
          {
            signature,
            sidecar: { status: 200, body: validSidecar(signature) },
          },
          null,
          signatureUrlAt,
        );

        await expect(result).resolves.toMatchObject({
          archiveSha256: sha256(ARCHIVE),
        });
        expect(
          requested.filter((path) => /^\/(\.mldsa)?(\?|$)/.test(path)),
        ).toEqual([`/${query}`, `/.mldsa${query}`]);
        const { host } = new URL(state.manifestUrl);
        expect([
          ...new Set(
            fetched.mock.calls.map(([url]) => new URL(String(url)).host),
          ),
        ]).toEqual([host]);
      } finally {
        fetched.mockRestore();
      }
    },
  );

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
