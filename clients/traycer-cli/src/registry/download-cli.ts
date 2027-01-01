import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, readdir, rename, rmdir, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import {
  CLI_ERROR_CODES,
  CliError,
  CommandCancelled,
  isErrnoException,
} from "../runner/errors";
import type { Environment } from "../runner/environment";
import type { CliPlatformAsset } from "./cli-versions";
import { downloadToFile, type DownloadToFileOptions } from "./fetch-resource";

type Transfer = Pick<
  DownloadToFileOptions,
  "destPath" | "signal" | "onProgress" | "onHeartbeat"
> & {
  readonly livePath: string;
  readonly environment: Environment;
};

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

// The first interrupt requests cleanup. Once that listener has fired,
// another interrupt uses the process default even if cleanup is stuck.
export async function withCliDownloadSignals<T>(
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const cancel = new AbortController();
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  const listeners = signals.map((signal) => {
    const stop = (): void => cancel.abort(new CommandCancelled(signal));
    process.once(signal, stop);
    return () => process.off(signal, stop);
  });
  try {
    const result = await run(cancel.signal);
    cancel.signal.throwIfAborted();
    return result;
  } catch (error) {
    cancel.signal.throwIfAborted();
    throw error;
  } finally {
    for (const remove of listeners) remove();
  }
}

// The fixed name may already belong to something else. Inspect the whole
// directory before unlinking anything, and never descend into a link.
async function clearGzipScratch(path: string): Promise<boolean> {
  try {
    const entry = await lstat(path);
    if (entry.isSymbolicLink()) {
      await unlink(path);
      return true;
    }
    if (!entry.isDirectory()) return false;
    const files = await readdir(path, { withFileTypes: true });
    for (const file of files) {
      if (file.name !== "cli.gz" && file.name !== "cli") return false;
      if (!file.isFile() && !file.isSymbolicLink()) return false;
    }
    for (const file of files) await unlink(join(path, file.name));
    await rmdir(path);
    return true;
  } catch (error) {
    if (!isErrnoException(error)) throw error;
    if (error.code === "ENOENT") return true;
    // A private directory we cannot inspect or one that gained another
    // entry is unavailable for gzip. The raw update can still proceed.
    if (
      error.code === "EACCES" ||
      error.code === "EPERM" ||
      error.code === "ENOTEMPTY" ||
      error.code === "EEXIST"
    )
      return false;
    throw error;
  }
}

// The caller holds withCliLock for this environment through cleanup and
// publication. A later gzip update can reclaim files from any earlier version.
export async function downloadCliAsset(
  asset: CliPlatformAsset,
  opts: Transfer,
): Promise<void> {
  opts.signal?.throwIfAborted();
  const { gzip } = asset;
  // Escape the delimiter too: different environment locks can protect
  // different programs installed in the same directory.
  const environment = encodeURIComponent(opts.environment).replaceAll(
    "-",
    "%2D",
  );
  const name = `.traycer-gzip-${environment}-${basename(opts.livePath)}`;
  const scratch = join(
    dirname(opts.livePath),
    Buffer.byteLength(name) <= 255
      ? name
      : `.traycer-gzip-${createHash("sha256").update(name).digest("hex")}`,
  );
  if (
    gzip &&
    asset.sizeBytes <= MAX_UNPACKED_BYTES &&
    (await clearGzipScratch(scratch))
  ) {
    // Never feed compressed or partly expanded bytes to the raw downloader:
    // it resumes a previous attempt from the size of its destination.
    opts.signal?.throwIfAborted();
    // Non-recursive mkdir fails with EEXIST if the path reappeared. Do
    // not enter the cleanup block until we own the new directory.
    try {
      await mkdir(scratch, { mode: 0o700 });
    } catch (error) {
      if (isErrnoException(error) && error.code === "EEXIST")
        throw new Error(
          `CLI update directory reappeared during setup: ${scratch}`,
          { cause: error },
        );
      throw error;
    }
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
      await clearGzipScratch(scratch);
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
