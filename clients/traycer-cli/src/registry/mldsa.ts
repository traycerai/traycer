import { open, type FileHandle } from "node:fs/promises";
import {
  parseMldsaPublicKey as parseSharedMldsaPublicKey,
  type ParsedMldsaPublicKey,
} from "@traycer-clients/shared/release-verify/keys";
import {
  MLDSA_SIDECAR_MAX_BYTES,
  parseMldsaSidecar as parseSharedMldsaSidecar,
  verifyMldsaCountersignature as verifySharedMldsaCountersignature,
  type VerifyMldsaCountersignatureOptions,
} from "@traycer-clients/shared/release-verify/mldsa";
import { CLI_ERROR_CODES, cliError, isErrnoException } from "../runner/errors";
import { cliMldsa65Fallback } from "./mldsa65-verify";
import { toCliError } from "./release-verify-error";

// The ML-DSA-65 countersignature itself is checked in
// `@traycer-clients/shared/release-verify/mldsa`; this module adds the CLI's
// file plumbing and reports a refusal as a CliError.

export function parseMldsaPublicKey(
  raw: string,
  sourceLabel: string,
): ParsedMldsaPublicKey {
  try {
    return parseSharedMldsaPublicKey(raw, sourceLabel);
  } catch (error) {
    throw toCliError(error);
  }
}

export function parseMldsaSidecar(text: string, sourceLabel: string): unknown {
  try {
    return parseSharedMldsaSidecar(text, sourceLabel);
  } catch (error) {
    throw toCliError(error);
  }
}

// Reads a local sidecar; null when it does not exist.
export async function readMldsaSidecarFile(
  path: string,
): Promise<string | null> {
  let handle: FileHandle;
  try {
    handle = await open(path, "r");
  } catch (err) {
    if (isErrnoException(err) && err.code === "ENOENT") return null;
    throw err;
  }
  try {
    const buffer = Buffer.alloc(MLDSA_SIDECAR_MAX_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > MLDSA_SIDECAR_MAX_BYTES) {
      throw oversizeMldsaSidecarError(path);
    }
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

export function oversizeMldsaSidecarError(sourceLabel: string): Error {
  const detail = `sidecar exceeds ${MLDSA_SIDECAR_MAX_BYTES} bytes`;
  return cliError({
    code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
    message: `ML-DSA signature at ${sourceLabel}: ${detail}`,
    details: { sourceLabel, detail },
    exitCode: 1,
  });
}

// Fails closed with HOST_VERIFY_FAILED.
export function verifyMldsaCountersignature(
  opts: Omit<VerifyMldsaCountersignatureOptions, "fallback">,
): void {
  try {
    verifySharedMldsaCountersignature({
      ...opts,
      fallback: cliMldsa65Fallback(),
    });
  } catch (error) {
    throw toCliError(error);
  }
}
