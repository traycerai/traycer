import { createHash } from "node:crypto";
import { createServer } from "node:http";
import {
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseCliFeed, resolveCliAsset } from "../cli-versions";
import { downloadCliAsset } from "../download-cli";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, rename: vi.fn(fs.rename) };
});

const digest = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

const raw = Buffer.alloc(16_384, 0x61);
const compressed = gzipSync(raw);
let root: string;
let rawPath: string;
let destPath: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "traycer-download-cli-test-"));
  rawPath = join(root, "cli");
  destPath = join(root, "installed-cli");
});

afterEach(async () => {
  const files = await readdir(root);
  await rm(root, { recursive: true, force: true });
  expect(files.filter((name) => name.startsWith(".traycer-gzip-"))).toEqual([]);
});

function feedAsset(assetUrl: string, archive: Buffer) {
  return resolveCliAsset(
    parseCliFeed(
      {
        schemaVersion: 2,
        generatedAt: "2026-05-15T12:00:00Z",
        latest: "1.2.0",
        versions: [
          {
            version: "1.2.0",
            releaseNotesUrl: "https://example.com/notes/1.2.0",
            platforms: {
              "linux-x64": {
                available: true,
                unavailableReason: null,
                url: assetUrl,
                sizeBytes: raw.length,
                sha256: digest(raw),
                signatureUrl: "file:///unused.minisig",
                signatureAlgorithm: "minisign",
                publicKeyId: "0123456789abcdef",
                gzip: {
                  sizeBytes: archive.length,
                  sha256: digest(archive),
                },
              },
            },
          },
        ],
      },
      "test://cli-feed",
    ),
    "linux-x64",
  );
}

const transferOptions = (destPath: string) => ({
  destPath,
  signal: null,
  onProgress: vi.fn(),
  onHeartbeat: null,
});

describe("downloadCliAsset gzip path", () => {
  it("expands a real gzip transfer and publishes only verified raw bytes", async () => {
    await writeFile(`${rawPath}.gz`, compressed);
    const asset = feedAsset(pathToFileURL(rawPath).href, compressed);
    await downloadCliAsset(asset, transferOptions(destPath));
    expect(await readFile(destPath)).toEqual(raw);
  });

  it.each([
    ["damaged gzip stream", Buffer.from("not a gzip stream")],
    ["truncated gzip stream", compressed.subarray(0, 14)],
    [
      "valid gzip with the wrong unpacked hash",
      gzipSync(Buffer.alloc(raw.length, 0x62)),
    ],
    [
      "gzip expansion larger than the raw descriptor",
      gzipSync(Buffer.alloc(raw.length + 1)),
    ],
  ] as const)(
    "retries with the checked raw asset for %s",
    async (_, archive) => {
      await writeFile(rawPath, raw);
      await writeFile(`${rawPath}.gz`, archive);
      await downloadCliAsset(
        feedAsset(pathToFileURL(rawPath).href, archive),
        transferOptions(destPath),
      );
      expect(await readFile(destPath)).toEqual(raw);
    },
  );

  it.each([
    "missing",
    "interrupted",
    "bad digest",
    "cancelled",
    "not offered",
    "over 256 MiB",
  ])(
    "requests the raw file only when appropriate (gzip %s)",
    async (scenario) => {
      const controller = new AbortController();
      const requests = { raw: 0, gzip: 0 };
      const server = createServer((request, response) => {
        if (request.url === "/cli.gz") {
          requests.gzip += 1;
          if (scenario === "cancelled")
            controller.abort(new Error("transfer cancelled"));
          if (scenario === "interrupted" && requests.gzip === 1) {
            response.writeHead(200, { "Content-Length": compressed.length });
            response.write(compressed.subarray(0, 12), () =>
              response.destroy(),
            );
          } else if (scenario === "bad digest") {
            response.end(Buffer.alloc(compressed.length));
          } else {
            response.writeHead(404).end();
          }
          return;
        }
        requests.raw += 1;
        if (scenario === "over 256 MiB") response.writeHead(404).end();
        else response.end(raw);
      });
      await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", resolve);
      });
      const address = server.address();
      if (address === null || typeof address === "string")
        throw new Error("local test server did not bind a TCP port");

      try {
        const asset = feedAsset(
          `http://127.0.0.1:${address.port}/cli`,
          compressed,
        );
        const download = downloadCliAsset(
          {
            ...asset,
            gzip: scenario === "not offered" ? undefined : asset.gzip,
            sizeBytes:
              scenario === "over 256 MiB" ? 256 * 1024 * 1024 + 1 : raw.length,
          },
          { ...transferOptions(destPath), signal: controller.signal },
        );
        if (scenario === "cancelled") {
          await expect(download).rejects.toThrow("transfer cancelled");
          expect(requests).toEqual({ gzip: 1, raw: 0 });
          await expect(readFile(destPath)).rejects.toMatchObject({
            code: "ENOENT",
          });
        } else if (scenario === "over 256 MiB") {
          // The test server does not have a 256 MiB raw file. Stop at its first request.
          await expect(download).rejects.toThrow();
          expect(requests.gzip).toBe(0);
          expect(requests.raw).toBeGreaterThan(0);
        } else {
          await download;
          expect(await readFile(destPath)).toEqual(raw);
          expect(requests.raw).toBe(1);
          expect(requests.gzip).toBe(
            scenario === "not offered" ? 0 : scenario === "missing" ? 1 : 2,
          );
        }
      } finally {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
      }
    },
  );

  it("rejects a raw digest mismatch and leaves no published file", async () => {
    await writeFile(rawPath, raw);
    await writeFile(`${rawPath}.gz`, compressed);
    const asset = feedAsset(pathToFileURL(rawPath).href, compressed);
    await expect(
      downloadCliAsset(
        { ...asset, sha256: "0".repeat(64) },
        transferOptions(destPath),
      ),
    ).rejects.toThrow(/sha256/);
    await expect(readFile(destPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not retry raw when publishing the verified gzip hits ENOSPC", async () => {
    await writeFile(`${rawPath}.gz`, compressed);
    const diskFull = Object.assign(new Error("disk full"), { code: "ENOSPC" });
    vi.mocked(rename).mockRejectedValueOnce(diskFull);
    await expect(
      downloadCliAsset(
        feedAsset(pathToFileURL(rawPath).href, compressed),
        transferOptions(destPath),
      ),
    ).rejects.toBe(diskFull);
    await expect(readFile(destPath)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
