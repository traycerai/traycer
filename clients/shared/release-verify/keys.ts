import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { decodeCanonicalBase64 } from "./canonical-base64";
import { ReleaseVerifyError } from "./errors";

const MLDSA_PUBLIC_KEY_BYTES = 1952;

// A minisign public key: base64 of the standard payload, the `Ed` algorithm
// tag (2 bytes), the 8-byte key id and the 32-byte Ed25519 public key.
export interface ParsedMinisignPublicKey {
  readonly raw: string;
  // 8-byte key id, hex-encoded (lowercase, 16 chars). Matches the
  // identifier embedded in the signature.
  readonly keyId: string;
  // 32-byte Ed25519 public key.
  readonly publicKey: Uint8Array;
}

export interface ParsedMldsaPublicKey {
  // First 8 bytes of SHA-256 over the raw public key, lowercase hex.
  readonly keyId: string;
  // The raw 1952-byte public key.
  readonly publicKey: Buffer;
}

export interface ReleaseTrustRoots {
  readonly keys: readonly ParsedMinisignPublicKey[];
  // ML-DSA-65 keys, one of which must countersign every minisign signature.
  // Null when this build bakes none: such a build looks for no
  // countersignature at all.
  readonly mldsaKeys: readonly ParsedMldsaPublicKey[] | null;
}

// Parse a minisign public key string. Accepts either a bare base64
// payload (one line) or the standard `minisign -G` two-line format:
//
//   untrusted comment: minisign public key XXXX
//   <base64 payload>
//
// We tolerate either form so operators can paste straight from
// `minisign.pub` or stash just the payload in env vars.
export function parseMinisignPublicKey(
  raw: string,
  sourceLabel: string,
): ParsedMinisignPublicKey {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const payloadLine =
    lines.find((line) => !line.startsWith("untrusted comment:")) ?? "";
  if (payloadLine.length === 0) {
    throw minisignKeyInvalid(sourceLabel, "payload line is empty", {
      sourceLabel,
    });
  }
  let decoded: Buffer;
  try {
    decoded = Buffer.from(payloadLine, "base64");
  } catch (err) {
    throw minisignKeyInvalid(sourceLabel, "payload is not valid base64", {
      sourceLabel,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  if (decoded.length !== 42) {
    throw minisignKeyInvalid(
      sourceLabel,
      `decoded length=${decoded.length}, expected 42 (2 algo + 8 keyId + 32 pubkey)`,
      { sourceLabel, length: decoded.length },
    );
  }
  const algo = decoded.subarray(0, 2).toString("ascii");
  if (algo !== "Ed") {
    throw minisignKeyInvalid(
      sourceLabel,
      `unsupported algorithm tag '${algo}' (expected 'Ed')`,
      { sourceLabel, algo },
    );
  }
  const keyId = decoded.subarray(2, 10).toString("hex");
  const publicKey = new Uint8Array(decoded.subarray(10, 42));
  return { raw: payloadLine, keyId, publicKey };
}

// `raw` is standard base64 of the raw 1952-byte ML-DSA-65 public key.
export function parseMldsaPublicKey(
  raw: string,
  sourceLabel: string,
): ParsedMldsaPublicKey {
  const decoded = decodeCanonicalBase64(raw.trim());
  if (decoded === null || decoded.length !== MLDSA_PUBLIC_KEY_BYTES) {
    throw new ReleaseVerifyError({
      code: "CONFIG_INVALID",
      message: `host trusted ML-DSA key (${sourceLabel}): expected standard base64 of a ${MLDSA_PUBLIC_KEY_BYTES}-byte ML-DSA-65 public key`,
      reason: "mldsa-key-invalid",
      details: { sourceLabel },
    });
  }
  return {
    keyId: createHash("sha256")
      .update(decoded)
      .digest()
      .subarray(0, 8)
      .toString("hex"),
    publicKey: decoded,
  };
}

function minisignKeyInvalid(
  sourceLabel: string,
  detail: string,
  details: Record<string, unknown>,
): ReleaseVerifyError {
  return new ReleaseVerifyError({
    code: "CONFIG_INVALID",
    message: `host trusted pubkey (${sourceLabel}): ${detail}`,
    reason: "minisign-key-invalid",
    details,
  });
}
