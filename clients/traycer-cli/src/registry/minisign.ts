import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { ParsedMldsaPublicKey } from "@traycer-clients/shared/release-verify/keys";
import {
  parseMinisignSignatureFile as parseSharedMinisignSignatureFile,
  verifyMinisignMessage,
  verifyMinisignPayload as verifySharedMinisignPayload,
  type ParsedMinisignSignature,
  type VerifyMinisignResult,
} from "@traycer-clients/shared/release-verify/minisign";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import { parseMldsaSidecar, verifyMldsaCountersignature } from "./mldsa";
import { toCliError } from "./release-verify-error";
import {
  trustedKeysOverlayPath,
  type ParsedMinisignPublicKey,
} from "./trusted-keys";

// Hard ceiling for the `pure` (non-prehashed) signature algorithm where
// the whole archive is buffered in memory. Production hosts publish
// in `prehashed` mode (streaming BLAKE2b) so this only kicks in for the
// rare test-fixture / legacy archive that ships `Ed` instead of `ED`.
const PURE_ALGORITHM_MAX_BYTES = 500 * 1024 * 1024;

// The minisign format and its checks live in
// `@traycer-clients/shared/release-verify/minisign`; this module adds the
// archive on disk and reports a refusal as a CliError.

export function parseMinisignSignatureFile(
  raw: string,
  sourceLabel: string,
): ParsedMinisignSignature {
  try {
    return parseSharedMinisignSignatureFile(raw, sourceLabel);
  } catch (error) {
    throw toCliError(error);
  }
}

export interface VerifyMinisignArchiveOptions {
  readonly archivePath: string;
  // The signature file's exact bytes: the minisign parser reads them as
  // text, and a countersignature covers them as they are.
  readonly signature: Buffer;
  readonly signatureSourceLabel: string;
  readonly trustedKeys: readonly ParsedMinisignPublicKey[];
  // The required ML-DSA countersignature, or null in a build that bakes no
  // ML-DSA key.
  readonly mldsa: MldsaSidecarCheck | null;
}

export interface MldsaSidecarCheck {
  // Reads the sidecar beside the signature; null when there is none. Called
  // only once the minisign signature has verified.
  readonly readSidecar: () => Promise<string | null>;
  readonly sidecarSourceLabel: string;
  readonly keys: readonly ParsedMldsaPublicKey[];
}

export type VerifyMinisignArchiveResult = VerifyMinisignResult;

// Verify a detached minisign signature against a local archive on
// disk. Streams the archive through BLAKE2b-512 so we never load the
// full file into memory. Fails closed (HOST_VERIFY_FAILED) if the file
// signature, the trusted-comment signature or a required ML-DSA
// countersignature doesn't verify.
export async function verifyMinisignArchive(
  opts: VerifyMinisignArchiveOptions,
): Promise<VerifyMinisignArchiveResult> {
  if (opts.trustedKeys.length === 0) {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
      message: `minisign verify: no trusted public keys are configured; set TRAYCER_HOST_TRUSTED_PUBKEYS or populate ${trustedKeysOverlayPath()}`,
      details: null,
      exitCode: 1,
    });
  }
  const parsed = parseMinisignSignatureFile(
    opts.signature.toString("utf8"),
    opts.signatureSourceLabel,
  );
  const trustedKey = opts.trustedKeys.find((key) => key.keyId === parsed.keyId);
  if (trustedKey === undefined) {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
      message: `minisign verify: signature key id '${parsed.keyId}' is not in the trusted key set (configured ids: ${opts.trustedKeys.map((k) => k.keyId).join(", ")})`,
      details: { signatureKeyId: parsed.keyId },
      exitCode: 1,
    });
  }
  let archiveMessage: Buffer;
  if (parsed.algorithm === "prehashed") {
    archiveMessage = await hashFileBlake2b512(opts.archivePath);
  } else {
    // Pure-Ed25519 verifies against the full archive bytes. Gate the
    // memory cost with a clear assertion before we buffer - a hostile
    // multi-GB archive should never silently exhaust the heap.
    const archiveStat = await stat(opts.archivePath);
    if (archiveStat.size > PURE_ALGORITHM_MAX_BYTES) {
      throw cliError({
        code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
        message: `minisign verify: archive at ${opts.archivePath} is ${archiveStat.size} bytes; refusing to buffer for the pure-Ed25519 algorithm (cap=${PURE_ALGORITHM_MAX_BYTES}). Re-sign with the prehashed algorithm.`,
        details: {
          archiveSize: archiveStat.size,
          cap: PURE_ALGORITHM_MAX_BYTES,
          algorithm: parsed.algorithm,
        },
        exitCode: 1,
      });
    }
    archiveMessage = await readFileBuffer(opts.archivePath);
  }
  let verified: VerifyMinisignArchiveResult;
  try {
    verified = verifyMinisignMessage(
      archiveMessage,
      parsed,
      trustedKey,
      opts.signatureSourceLabel,
    );
  } catch (error) {
    throw toCliError(error);
  }
  if (opts.mldsa !== null) {
    const { readSidecar, sidecarSourceLabel, keys } = opts.mldsa;
    const sidecarText = await readSidecar();
    verifyMldsaCountersignature({
      signature:
        sidecarText === null
          ? null
          : parseMldsaSidecar(sidecarText, sidecarSourceLabel),
      sourceLabel: sidecarSourceLabel,
      contentDigest:
        parsed.algorithm === "prehashed"
          ? archiveMessage
          : createHash("blake2b512").update(archiveMessage).digest(),
      minisignSignature: opts.signature,
      keys,
    });
  }
  return verified;
}

export function verifyMinisignPayload(
  payload: string,
  signatureText: string,
  signatureSourceLabel: string,
  trustedKeys: readonly ParsedMinisignPublicKey[],
): VerifyMinisignArchiveResult {
  try {
    return verifySharedMinisignPayload(
      payload,
      signatureText,
      signatureSourceLabel,
      trustedKeys,
    );
  } catch (error) {
    throw toCliError(error);
  }
}

function hashFileBlake2b512(path: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const hash = createHash("blake2b512");
    const stream = createReadStream(path);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest()));
    stream.on("error", (err) => reject(err));
  });
}

function readFileBuffer(path: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const stream = createReadStream(path);
    stream.on("data", (chunk) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    });
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("error", (err) => reject(err));
  });
}
