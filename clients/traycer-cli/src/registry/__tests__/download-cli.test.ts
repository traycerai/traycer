import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  symlink,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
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
import { parseCliFeed, resolveCliAsset } from "../cli-versions";
import { downloadCliAsset } from "../download-cli";
import { withCliLock } from "../../store/cli-lock";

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
let fixtureDir = "";
let signalFixtureBundle = "";

beforeAll(async () => {
  fixtureDir = await mkdtemp(join(tmpdir(), "traycer-download-cli-fixture-"));
  signalFixtureBundle = join(fixtureDir, "download-cli-signal-fixture.mjs");
  await build({
    entryPoints: [join(import.meta.dirname, "download-cli-signal-fixture.ts")],
    outfile: signalFixtureBundle,
    bundle: true,
    platform: "node",
    format: "esm",
    banner: {
      js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
    },
    logLevel: "silent",
  });
});

afterAll(async () => {
  if (fixtureDir) await rm(fixtureDir, { recursive: true, force: true });
});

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
  livePath: join(root, "live-cli"),
  environment: "dev",
  signal: null,
  onProgress: vi.fn(),
  onHeartbeat: null,
});

function waitForOutput(child: ChildProcess, needle: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let output = "";
    const cleanup = () => {
      child.stdout?.off("data", onData);
      child.off("error", onError);
      child.off("exit", onExit);
    };
    const onData = (chunk: Buffer | string) => {
      output += chunk.toString();
      if (output.includes(needle)) {
        cleanup();
        resolve();
      }
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onExit = (code: number | null) => {
      cleanup();
      reject(new Error(`fixture exited (${code}) before ${needle}`));
    };
    child.stdout?.on("data", onData);
    child.once("error", onError);
    child.once("exit", onExit);
  });
}

function waitForExit(
  child: ChildProcess,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  if (child.exitCode !== null || child.signalCode !== null)
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  return new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
}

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

  it("does not follow a stale symlink at the live-path gzip scratch name", async () => {
    await writeFile(`${rawPath}.gz`, compressed);
    const livePath = join(root, "live-cli");
    const scratch = join(root, ".traycer-gzip-dev-live-cli");
    const target = join(root, "unrelated-target");
    await mkdir(target);
    await writeFile(join(target, "cli.gz"), "keep this file");
    await symlink(target, scratch, "junction");

    await downloadCliAsset(feedAsset(pathToFileURL(rawPath).href, compressed), {
      ...transferOptions(destPath),
      livePath,
    });

    await expect(lstat(scratch)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(target, "cli.gz"), "utf8")).toBe(
      "keep this file",
    );
    expect(await readFile(destPath)).toEqual(raw);
  });

  it.each([
    ["regular file", true],
    ["regular file", false],
    ["directory", true],
    ["directory", false],
  ] as const)(
    "preserves a conflicting %s and uses raw (gzip offered: %s)",
    async (kind, gzipOffered) => {
      const scratch = join(root, ".traycer-gzip-dev-live-cli");
      if (kind === "directory") await mkdir(scratch);
      const unrelated =
        kind === "directory" ? join(scratch, "unrelated") : scratch;
      await writeFile(unrelated, "preserve me");
      await writeFile(rawPath, raw);
      // Both files are available, so a raw transfer proves gzip was skipped.
      await writeFile(`${rawPath}.gz`, compressed);
      const options = transferOptions(destPath);
      const asset = feedAsset(pathToFileURL(rawPath).href, compressed);

      await downloadCliAsset(
        gzipOffered ? asset : { ...asset, gzip: undefined },
        options,
      );

      expect(await readFile(unrelated, "utf8")).toBe("preserve me");
      expect(await readFile(destPath)).toEqual(raw);
      expect(options.onProgress).toHaveBeenCalledWith({
        downloadedBytes: raw.length,
        totalBytes: raw.length,
      });
      await unlink(unrelated);
      if (kind === "directory") await rmdir(scratch);
    },
  );

  it.skipIf(process.platform === "win32")(
    "handles a real SIGINT during download retry backoff without another request",
    async () => {
      const requests: string[] = [];
      const server = createServer((request, response) => {
        requests.push(request.url ?? "");
        response.writeHead(200, { "Content-Length": compressed.length });
        response.write(compressed.subarray(0, 12), () => response.destroy());
      });
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("server did not bind");
      await writeFile(join(root, "fixture-raw"), raw);
      await writeFile(join(root, "fixture-gzip"), compressed);
      const child = spawn(
        process.execPath,
        [
          signalFixtureBundle,
          "download",
          `http://127.0.0.1:${address.port}/v1/cli`,
          join(root, "child-dest"),
          join(root, "child-live"),
          join(root, "fixture-raw"),
          join(root, "fixture-gzip"),
        ],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      try {
        await waitForOutput(child, "backoff");
        const start = performance.now();
        child.kill("SIGINT");
        const exit = await waitForExit(child);
        expect(exit.signal).toBeNull();
        expect(exit.code).toBe(130);
        // The first backoff is 750 ms. Do not wait for it to elapse.
        expect(performance.now() - start).toBeLessThan(650);
        expect(requests).toEqual(["/v1/cli.gz"]);
      } finally {
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGKILL");
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "lets the second real SIGINT use the process default during pending graceful abort",
    async () => {
      const child = spawn(
        process.execPath,
        [signalFixtureBundle, "pending-abort"],
        {
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      try {
        await waitForOutput(child, "ready");
        child.kill("SIGINT");
        await waitForOutput(child, "aborting");
        child.kill("SIGINT");
        const exit = await waitForExit(child);
        expect(exit.signal).toBe("SIGINT");
      } finally {
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGKILL");
      }
    },
  );

  it("excludes a concurrent update and cleans a killed transfer on the next version", async () => {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(request.url ?? "");
      if (request.url?.startsWith("/v1/")) {
        response.writeHead(200, { "Content-Length": compressed.length });
        response.write(compressed.subarray(0, 12));
        return;
      }
      response.end(compressed);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("server did not bind");
    await writeFile(join(root, "fixture-raw"), raw);
    await writeFile(join(root, "fixture-gzip"), compressed);
    const livePath = join(root, "shared-live");
    const firstDest = join(root, "version-one-dest");
    const secondDest = join(root, "version-two-dest");
    const args = (version: string, destination: string) => [
      "download",
      `http://127.0.0.1:${address.port}/${version}/cli`,
      destination,
      livePath,
      join(root, "fixture-raw"),
      join(root, "fixture-gzip"),
    ];
    const scratch = join(root, ".traycer-gzip-dev-shared-live");
    const archive = join(scratch, "cli.gz");
    await writeFile(firstDest, "previous raw partial");
    const first = spawn(
      process.execPath,
      [signalFixtureBundle, ...args("v1", firstDest)],
      { stdio: "ignore" },
    );
    try {
      await vi.waitFor(
        async () => {
          expect((await lstat(archive)).size).toBe(12);
        },
        { timeout: 3000 },
      );
      if (process.platform !== "win32")
        expect((await lstat(scratch)).mode & 0o777).toBe(0o700);

      // The same lock protects the directory before any cleanup starts.
      await expect(
        withCliLock(
          {
            environment: "dev",
            reason: "cli-upgrade",
            waitMs: 0,
            pollIntervalMs: 20,
          },
          () =>
            downloadCliAsset(
              feedAsset(pathToFileURL(rawPath).href, compressed),
              { ...transferOptions(secondDest), livePath },
            ),
        ),
      ).rejects.toMatchObject({ code: "E_CLI_LOCK_BUSY" });
      first.kill("SIGKILL");
      await waitForExit(first);
      expect((await lstat(archive)).size).toBe(12);

      const retry = spawn(
        process.execPath,
        [signalFixtureBundle, ...args("v2", secondDest)],
        { stdio: "inherit" },
      );
      expect((await waitForExit(retry)).code).toBe(0);
      expect(requests).toEqual(["/v1/cli.gz", "/v2/cli.gz"]);
      expect(await readFile(secondDest)).toEqual(raw);
      expect(await readFile(firstDest, "utf8")).toBe("previous raw partial");
      await expect(lstat(scratch)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      if (first.exitCode === null && first.signalCode === null)
        first.kill("SIGKILL");
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 15000);
});
