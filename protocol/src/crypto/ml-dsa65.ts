import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

/** Raw FIPS 204 encoded keys and signatures, not DER or PEM. */
export const ML_DSA_65_PUBLIC_KEY_BYTES = 1952;
export const ML_DSA_65_SECRET_KEY_BYTES = 4032;
export const ML_DSA_65_SIGNATURE_BYTES = 3309;

export interface MlDsa65KeyPair {
  readonly publicKey: Uint8Array;
  readonly secretKey: Uint8Array;
}

/** Generate raw ML-DSA-65 keys using the runtime's secure random source. */
export function generateMlDsa65KeyPair(): MlDsa65KeyPair {
  return ml_dsa65.keygen();
}

/**
 * Sign caller-domain-separated bytes with an encoded ML-DSA-65 secret key.
 * The library uses fresh randomness for each signature and rejects keys of
 * the wrong length. This does not check that a secret key matches a public key.
 */
export function signMlDsa65(
  message: Uint8Array,
  secretKey: Uint8Array,
): Uint8Array {
  return ml_dsa65.sign(message, secretKey);
}

/** Reject malformed keys and signatures as well as signatures that do not verify. */
export function verifyMlDsa65(
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
): boolean {
  try {
    return ml_dsa65.verify(signature, message, publicKey);
  } catch {
    return false;
  }
}
