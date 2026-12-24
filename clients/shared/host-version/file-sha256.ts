import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { errorCode } from "@traycer/protocol/config/credentials-fs";

// Stream a file through sha-256 and return the lowercase hex digest.
// Used to fingerprint the staged host archive before unpacking and
// to record `archiveSha256` on the install record.
//
// `onBytes` reports cumulative bytes hashed. Required rather than optional (no
// `?:` per project style), so every caller states whether it wants the position;
// pass `null` when it has nowhere to report to.
//
// It exists because hashing the ~800MB host archive is a MULTI-SECOND phase that
// emitted one event and then went silent, so a consumer watching for progress
// could not tell it from a stall. The stream already knows the position - the
// caller just had no way to see it.
export function hashFileSha256(
  path: string,
  onBytes: ((bytesHashed: number) => void) | null,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path);
    let hashed = 0;
    stream.on("data", (chunk) => {
      hash.update(chunk);
      hashed += chunk.length;
      onBytes?.(hashed);
    });
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", (err) => reject(err));
  });
}

/**
 * What a placed executable is, held against the bytes its record attests to.
 * `unread` is a refused read, by the disk or by a program that holds the file:
 * it says nothing about the bytes, so nobody may take it for damage.
 */
export type ExecutableState = "whole" | "damaged" | "unread";

const NO_FILE_CODES: ReadonlySet<string> = new Set([
  "ENOENT",
  "ENOTDIR",
  "EISDIR",
]);

/** Whether a read failed because no file is there, not because it was refused. */
export function isNoFileError(cause: unknown): boolean {
  const code = errorCode(cause);
  return code !== null && NO_FILE_CODES.has(code);
}

/**
 * A machine that goes down in the middle of an update can leave a file with
 * the right name and nothing, or half of it, inside.
 *
 * A record without an attestation is older than the updater that writes one,
 * so that host was running before the update: its executable has to exist.
 */
export async function executableState(
  path: string,
  attestedSha256: string | null,
): Promise<ExecutableState> {
  try {
    const matches =
      attestedSha256 === null
        ? (await stat(path)).isFile()
        : (await hashFileSha256(path, null)) === attestedSha256;
    return matches ? "whole" : "damaged";
  } catch (cause) {
    return isNoFileError(cause) ? "damaged" : "unread";
  }
}
