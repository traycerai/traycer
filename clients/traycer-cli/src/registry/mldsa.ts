import {
  createHash,
  createPublicKey,
  verify,
  type KeyObject,
} from "node:crypto";
import { open, type FileHandle } from "node:fs/promises";
import { CLI_ERROR_CODES, cliError, isErrnoException } from "../runner/errors";

// ML-DSA-65 (FIPS 204) countersignature required beside every minisign
// signature when this build bakes at least one ML-DSA key. Node's built-in
// crypto verifies it; nothing else is trusted for it.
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

const PUBLIC_KEY_BYTES = 1952;
// SubjectPublicKeyInfo envelope (id-ml-dsa-65, 2.16.840.1.101.3.4.3.18)
// around the raw key, so Node imports it as DER.
const MLDSA_65_SPKI_PREFIX = Buffer.from(
  "308207b2300b0609608648016503040312038207a100",
  "hex",
);
const SIGNATURE_BYTES = 3309;
const MESSAGE_PREFIX = Buffer.from("traycer-release-pq-v1\0", "ascii");
const SIGNATURE_KEYS = ["alg", "keyId", "sig", "v"];

export const MLDSA_SIDECAR_SUFFIX = ".mldsa";
// A v1 sidecar is about 4.5 KB; the cap only has to stop a hostile origin.
export const MLDSA_SIDECAR_MAX_BYTES = 16 * 1024;

export interface ParsedMldsaPublicKey {
  // First 8 bytes of SHA-256 over the raw public key, lowercase hex.
  readonly keyId: string;
  readonly publicKey: KeyObject;
}

// `raw` is standard base64 of the raw 1952-byte ML-DSA-65 public key.
export function parseMldsaPublicKey(
  raw: string,
  sourceLabel: string,
): ParsedMldsaPublicKey {
  const decoded = decodeCanonicalBase64(raw.trim());
  if (decoded === null || decoded.length !== PUBLIC_KEY_BYTES) {
    throw cliError({
      code: CLI_ERROR_CODES.CONFIG_INVALID,
      message: `host trusted ML-DSA key (${sourceLabel}): expected standard base64 of a ${PUBLIC_KEY_BYTES}-byte ML-DSA-65 public key`,
      details: { sourceLabel },
      exitCode: 1,
    });
  }
  let publicKey: KeyObject;
  try {
    publicKey = createPublicKey({
      key: Buffer.concat([MLDSA_65_SPKI_PREFIX, decoded]),
      format: "der",
      type: "spki",
    });
  } catch (err) {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
      message: `host trusted ML-DSA key (${sourceLabel}): this runtime (Node ${process.version}) cannot load ML-DSA-65 keys, so downloads cannot be verified; Node 24.6 or newer is required`,
      details: {
        sourceLabel,
        nodeVersion: process.version,
        error: err instanceof Error ? err.message : String(err),
      },
      exitCode: 1,
    });
  }
  return {
    keyId: createHash("sha256")
      .update(decoded)
      .digest()
      .subarray(0, 8)
      .toString("hex"),
    publicKey,
  };
}

// A sidecar file holds the signature object as one line of JSON.
export function parseMldsaSidecar(text: string, sourceLabel: string): unknown {
  const line = text.replace(/\r?\n$/, "");
  if (/[\r\n]/.test(line)) {
    throw countersignatureFailure(sourceLabel, "sidecar is not one line");
  }
  try {
    return JSON.parse(line);
  } catch {
    throw countersignatureFailure(sourceLabel, "sidecar is not JSON");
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
  return countersignatureFailure(
    sourceLabel,
    `sidecar exceeds ${MLDSA_SIDECAR_MAX_BYTES} bytes`,
  );
}

export interface VerifyMldsaCountersignatureOptions {
  // The sidecar's parsed value or the envelope's `mldsa` field; null when
  // there is none.
  readonly signature: unknown;
  readonly sourceLabel: string;
  // BLAKE2b-512 of the signed content.
  readonly contentDigest: Buffer;
  // The companion minisign signature's exact bytes.
  readonly minisignSignature: Buffer;
  readonly keys: readonly ParsedMldsaPublicKey[];
}

// Fails closed with HOST_VERIFY_FAILED.
export function verifyMldsaCountersignature(
  opts: VerifyMldsaCountersignatureOptions,
): void {
  if (opts.signature === null) {
    throw countersignatureFailure(opts.sourceLabel, "missing");
  }
  const parsed = parseSignatureObject(opts.signature, opts.sourceLabel);
  const key = opts.keys.find((candidate) => candidate.keyId === parsed.keyId);
  if (key === undefined) {
    throw countersignatureFailure(
      opts.sourceLabel,
      `key id '${parsed.keyId}' is not trusted`,
    );
  }
  const message = Buffer.concat([
    MESSAGE_PREFIX,
    opts.contentDigest,
    createHash("blake2b512").update(opts.minisignSignature).digest(),
  ]);
  let verified: boolean;
  try {
    verified = verify(null, message, key.publicKey, parsed.signature);
  } catch {
    verified = false;
  }
  if (!verified) {
    throw countersignatureFailure(
      opts.sourceLabel,
      `signature did not verify against trusted key id '${parsed.keyId}'`,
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
    throw countersignatureFailure(sourceLabel, "malformed signature object");
  }
  const signature = decodeCanonicalBase64(value.sig);
  if (signature === null || signature.length !== SIGNATURE_BYTES) {
    throw countersignatureFailure(
      sourceLabel,
      `sig is not standard base64 of ${SIGNATURE_BYTES} bytes`,
    );
  }
  return { keyId: value.keyId, signature };
}

// Node's base64 decoder skips characters it does not know; only a value that
// re-encodes to itself is standard base64.
function decodeCanonicalBase64(value: string): Buffer | null {
  if (value.length === 0) return null;
  const decoded = Buffer.from(value, "base64");
  return decoded.toString("base64") === value ? decoded : null;
}

function countersignatureFailure(sourceLabel: string, detail: string): Error {
  return cliError({
    code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
    message: `ML-DSA signature at ${sourceLabel}: ${detail}`,
    details: { sourceLabel, detail },
    exitCode: 1,
  });
}
