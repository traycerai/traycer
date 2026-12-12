import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { decodeCanonicalBase64 } from "./canonical-base64";
import { ReleaseVerifyError } from "./errors";
import type { ParsedMldsaPublicKey } from "./keys";
import { verifyMldsa65, type Mldsa65Fallback } from "./mldsa65";

// ML-DSA-65 (FIPS 204) countersignature required beside every minisign
// signature when this build bakes at least one ML-DSA key. `verifyMldsa65`
// is the one place it is verified.
//
// A file signature travels as a sidecar at the minisign signature's own path
// or URL plus `.mldsa`; a signed feed envelope carries the same object in its
// `mldsa` field. Either way the value is exactly
//
//   {"v":1,"alg":"ML-DSA-65","keyId":"<16 hex>","sig":"<base64, 3309 bytes>"}
//
// and the signed message is
//
//   "traycer-release-pq-v1" 0x00 || BLAKE2b-512(content) || BLAKE2b-512(minisig)
//
// where `content` is the plain file or payload bytes (whatever minisign mode
// signed them) and `minisig` is the companion minisign signature's exact
// bytes, so neither the trusted comment nor the classical signature can be
// swapped under a valid post-quantum one.

const SIGNATURE_BYTES = 3309;
const MESSAGE_PREFIX = Buffer.from("traycer-release-pq-v1\0", "ascii");
const SIGNATURE_KEYS = ["alg", "keyId", "sig", "v"];

export const MLDSA_SIDECAR_SUFFIX = ".mldsa";
// A v1 sidecar is about 4.5 KB; the cap only has to stop a hostile origin.
export const MLDSA_SIDECAR_MAX_BYTES = 16 * 1024;

// A sidecar file holds the signature object as one line of JSON.
export function parseMldsaSidecar(text: string, sourceLabel: string): unknown {
  const line = text.replace(/\r?\n$/, "");
  if (/[\r\n]/.test(line)) {
    throw countersignatureFailure(
      sourceLabel,
      "sidecar is not one line",
      "mldsa-malformed",
    );
  }
  try {
    return JSON.parse(line);
  } catch {
    throw countersignatureFailure(
      sourceLabel,
      "sidecar is not JSON",
      "mldsa-malformed",
    );
  }
}

export interface VerifyMldsaCountersignatureOptions {
  // The sidecar's parsed value or the envelope's `mldsa` field; null when
  // there is none.
  readonly signature: unknown;
  readonly sourceLabel: string;
  // BLAKE2b-512 of the signed content.
  readonly contentDigest: Uint8Array;
  // The companion minisign signature's exact bytes.
  readonly minisignSignature: Uint8Array;
  readonly keys: readonly ParsedMldsaPublicKey[];
  readonly fallback: Mldsa65Fallback | null;
}

// Fails closed with HOST_VERIFY_FAILED.
export function verifyMldsaCountersignature(
  opts: VerifyMldsaCountersignatureOptions,
): void {
  if (opts.signature === null) {
    throw countersignatureFailure(opts.sourceLabel, "missing", "mldsa-missing");
  }
  const parsed = parseSignatureObject(opts.signature, opts.sourceLabel);
  const key = opts.keys.find((candidate) => candidate.keyId === parsed.keyId);
  if (key === undefined) {
    throw countersignatureFailure(
      opts.sourceLabel,
      `key id '${parsed.keyId}' is not trusted`,
      "mldsa-key-untrusted",
    );
  }
  const message = Buffer.concat([
    MESSAGE_PREFIX,
    opts.contentDigest,
    createHash("blake2b512").update(opts.minisignSignature).digest(),
  ]);
  let verified: boolean;
  try {
    verified = verifyMldsa65(
      key.publicKey,
      message,
      parsed.signature,
      opts.fallback,
    );
  } catch (err) {
    if (err instanceof ReleaseVerifyError) throw err;
    verified = false;
  }
  if (!verified) {
    throw countersignatureFailure(
      opts.sourceLabel,
      `signature did not verify against trusted key id '${parsed.keyId}'`,
      "mldsa-signature-invalid",
    );
  }
}

function parseSignatureObject(
  value: unknown,
  sourceLabel: string,
): { readonly keyId: string; readonly signature: Buffer } {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(",") !== SIGNATURE_KEYS.join(",") ||
    !("v" in value) ||
    value.v !== 1 ||
    !("alg" in value) ||
    value.alg !== "ML-DSA-65" ||
    !("keyId" in value) ||
    typeof value.keyId !== "string" ||
    !/^[0-9a-f]{16}$/.test(value.keyId) ||
    !("sig" in value) ||
    typeof value.sig !== "string"
  ) {
    throw countersignatureFailure(
      sourceLabel,
      "malformed signature object",
      "mldsa-malformed",
    );
  }
  const signature = decodeCanonicalBase64(value.sig);
  if (signature === null || signature.length !== SIGNATURE_BYTES) {
    throw countersignatureFailure(
      sourceLabel,
      `sig is not standard base64 of ${SIGNATURE_BYTES} bytes`,
      "mldsa-malformed",
    );
  }
  return { keyId: value.keyId, signature };
}

function countersignatureFailure(
  sourceLabel: string,
  detail: string,
  reason: string,
): ReleaseVerifyError {
  return new ReleaseVerifyError({
    code: "HOST_VERIFY_FAILED",
    message: `ML-DSA signature at ${sourceLabel}: ${detail}`,
    reason,
    details: { sourceLabel, detail },
  });
}
