import { statfs } from "node:fs/promises";
import {
  CLI_ERROR_CODES,
  CliError,
  cliError,
  isErrnoException,
} from "../runner/errors";

/**
 * A host package's unpacked size as a multiple of its download, rounded up
 * from the 3.2 measured on a release. The release list carries only the
 * download's size.
 */
const UNPACKED_PER_DOWNLOADED = 4;

/** Kept free beyond the package itself, for the host that goes on running. */
const SPARE_SHARE = 0.25;

const REPORTED_STEP_BYTES = 10_000_000;

const DISK_FULL_ERRNO_CODES: ReadonlySet<string> = new Set([
  "ENOSPC",
  "EDQUOT",
]);

/** Room to finish a download of which `downloadedBytes` exist, and unpack it. */
export function hostPackageRoomBytes(
  archiveBytes: number,
  downloadedBytes: number,
): number {
  const unpackedBytes = archiveBytes * UNPACKED_PER_DOWNLOADED;
  return Math.ceil(
    archiveBytes -
      downloadedBytes +
      unpackedBytes +
      spareRoomBytes(archiveBytes),
  );
}

/** Room a prepared host needs to take over: nothing is copied any more. */
export function hostSwitchRoomBytes(archiveBytes: number): number {
  return Math.ceil(spareRoomBytes(archiveBytes));
}

function spareRoomBytes(archiveBytes: number): number {
  return archiveBytes * (1 + UNPACKED_PER_DOWNLOADED) * SPARE_SHARE;
}

export async function volumeFreeBytes(path: string): Promise<number | null> {
  try {
    const stats = await statfs(path);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

/** Refuses when the volume holding `path` has less free than `neededBytes`. */
export async function requireDiskRoom(
  path: string,
  neededBytes: number,
): Promise<void> {
  const freeBytes = await volumeFreeBytes(path);
  if (freeBytes === null || freeBytes >= neededBytes) return;
  throw diskFullError(neededBytes, freeBytes);
}

/** Whether `err` says a disk ran out of room, from the system or from here. */
export function isDiskFullError(err: unknown): boolean {
  if (err instanceof CliError) {
    return err.code === CLI_ERROR_CODES.HOST_DISK_FULL;
  }
  return (
    isErrnoException(err) &&
    err.code !== undefined &&
    DISK_FULL_ERRNO_CODES.has(err.code)
  );
}

/**
 * The refusal for a write that ran out of room although the check before it
 * passed. Every other error is returned as it is.
 */
export async function describeDiskFull(
  err: unknown,
  path: string,
  neededBytes: number,
): Promise<unknown> {
  if (err instanceof CliError || !isDiskFullError(err)) return err;
  return diskFullRefusal(path, neededBytes);
}

export async function diskFullRefusal(
  path: string,
  neededBytes: number,
): Promise<CliError> {
  return diskFullError(neededBytes, (await volumeFreeBytes(path)) ?? 0);
}

/**
 * Every client renders this message word for word, after its own
 * "Update failed: ".
 */
function diskFullError(neededBytes: number, freeBytes: number): CliError {
  const missingMegabytes =
    (Math.max(1, Math.ceil((neededBytes - freeBytes) / REPORTED_STEP_BYTES)) *
      REPORTED_STEP_BYTES) /
    1_000_000;
  return cliError({
    code: CLI_ERROR_CODES.HOST_DISK_FULL,
    message: `Not enough disk space. Free up at least ${String(missingMegabytes)} MB.`,
    details: { neededBytes, freeBytes },
    exitCode: 1,
  });
}
