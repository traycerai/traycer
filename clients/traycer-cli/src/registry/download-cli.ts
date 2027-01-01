import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { CLI_ERROR_CODES, CliError, isErrnoException } from "../runner/errors";
import type { CliPlatformAsset } from "./cli-versions";
import { downloadToFile, type DownloadToFileOptions } from "./fetch-resource";

type Transfer = Pick<
  DownloadToFileOptions,
  "destPath" | "signal" | "onProgress" | "onHeartbeat"
>;

const MAX_UNPACKED_BYTES = 256 * 1024 * 1024;

class InvalidGzip extends Error {}

// Retry only failures of the representation or its transfer. A cancelled
// command, dispatcher shutdown or local write failure ends the upgrade.
function canRetryRaw(error: unknown): boolean {
  // A mirror can require credentials even when the primary still has
  // the raw binary. The same registry authentication applies on retry.
  if (error instanceof CliError)
    return (
      error.code === CLI_ERROR_CODES.RELEASE_AUTHENTICATION_REQUIRED ||
      error.code === CLI_ERROR_CODES.REGISTRY_UNAVAILABLE ||
      error.code === CLI_ERROR_CODES.HOST_VERIFY_FAILED
    );
  return (
    error instanceof InvalidGzip ||
    (isErrnoException(error) &&
      (error.code === "Z_DATA_ERROR" || error.code === "Z_BUF_ERROR"))
  );
}

export async function downloadCliAsset(
  asset: CliPlatformAsset,
  opts: Transfer,
): Promise<void> {
  opts.signal?.throwIfAborted();
  const { gzip } = asset;
  if (gzip && asset.sizeBytes <= MAX_UNPACKED_BYTES) {
    // Never feed compressed or partly expanded bytes to the raw downloader:
    // it resumes a previous attempt from the size of its destination.
    const scratch = await mkdtemp(
      join(dirname(opts.destPath), ".traycer-gzip-"),
    );
    const archive = join(scratch, "cli.gz");
    const binary = join(scratch, "cli");
    try {
      await downloadToFile({
        ...opts,
        url: `${asset.url}.gz`,
        mirrorUrls: asset.mirrors?.map(({ url }) => `${url}.gz`),
        destPath: archive,
        expectedSizeBytes: gzip.sizeBytes,
        expectedSha256: gzip.sha256,
      });

      const hash = createHash("sha256");
      let size = 0;
      await pipeline(
        createReadStream(archive),
        createGunzip(),
        async function* (chunks: AsyncIterable<Uint8Array>) {
          for await (const chunk of chunks) {
            size += chunk.byteLength;
            if (size > asset.sizeBytes) throw new InvalidGzip();
            hash.update(chunk);
            yield chunk;
          }
        },
        createWriteStream(binary, { flags: "wx" }),
        { signal: opts.signal ?? undefined },
      );
      if (size !== asset.sizeBytes || hash.digest("hex") !== asset.sha256)
        throw new InvalidGzip();
      opts.signal?.throwIfAborted();
      await rename(binary, opts.destPath);
      return;
    } catch (error) {
      if (!canRetryRaw(error)) throw error;
    } finally {
      await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  opts.signal?.throwIfAborted();
  await downloadToFile({
    ...opts,
    url: asset.url,
    expectedSizeBytes: asset.sizeBytes,
    expectedSha256: asset.sha256,
  });
}
