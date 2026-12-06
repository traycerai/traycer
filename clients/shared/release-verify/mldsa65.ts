import { Buffer } from "node:buffer";
import { createPublicKey, verify } from "node:crypto";
import { ReleaseVerifyError } from "./errors";

// SubjectPublicKeyInfo envelope (id-ml-dsa-65, 2.16.840.1.101.3.4.3.18)
// around the raw key, so Node imports it as DER.
const MLDSA_65_SPKI_PREFIX = Buffer.from(
  "308207b2300b0609608648016503040312038207a100",
  "hex",
);

// Another ML-DSA-65 verifier for a runtime whose crypto has none, in the
// argument order of `@noble/post-quantum`'s `ml_dsa65.verify`.
export type Mldsa65Fallback = (
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
) => boolean;

// Pure ML-DSA-65 (FIPS 204) verify with an empty context, of a raw 1952-byte
// public key and a 3309-byte signature. Node's own ML-DSA where the running
// Node's crypto has it, else `fallback`; both give the same answer. Decided per
// call by whether Node can do it, never by its version string. Without a
// fallback, a runtime that cannot verify fails closed.
export function verifyMldsa65(
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
  fallback: Mldsa65Fallback | null,
): boolean {
  const nodeVerdict = verifyWithNodeCrypto(publicKey, message, signature);
  if (nodeVerdict !== null) return nodeVerdict;
  if (fallback !== null) return fallback(signature, message, publicKey);
  throw new ReleaseVerifyError({
    code: "HOST_VERIFY_FAILED",
    message: `this runtime (Node ${process.version}) cannot verify ML-DSA-65 signatures and this build carries no other verifier`,
    reason: "mldsa-runtime-unsupported",
    details: { nodeVersion: process.version },
  });
}

// Null when this runtime's crypto cannot do ML-DSA-65. Every 1952-byte string
// is a valid key encoding and the caller checks the signature's length, so the
// key import or the verify throws only on such a runtime.
function verifyWithNodeCrypto(
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
): boolean | null {
  try {
    const key = createPublicKey({
      key: Buffer.concat([MLDSA_65_SPKI_PREFIX, publicKey]),
      format: "der",
      type: "spki",
    });
    return verify(null, message, key, signature);
  } catch {
    return null;
  }
}
