/**
 * Post-quantum key encapsulation: the installation's identity key `K` and the
 * one-time step of a remote session.
 *
 *  - X-Wing (draft-connolly-cfrg-xwing-kem-11): ML-KEM-768 combined with
 *    X25519. The secret key is a 32-byte seed; the public key is 1,216 bytes
 *    and a ciphertext 1,120.
 *  - ML-KEM-768 (FIPS 203) alone, for one-time key pairs.
 *
 * Pure JavaScript (`@noble/post-quantum`) and synchronous, so it runs on every
 * surface, including those with no built-in ML-KEM. An installation that holds
 * a long-lived seed decapsulates with the runtime's built-ins instead and
 * passes that in as a {@link StaticKemDecapsulate}.
 *
 * Refusals, each a {@link PqKeyError} thrown before any key operation it
 * guards:
 *  - any input of the wrong length;
 *  - a public key that fails the FIPS 203 section 7.2 encapsulation key check
 *    ({@link assertMlKem768PublicKey}), checked before every encapsulation;
 *  - an X25519 half of X-Wing whose shared secret is all zero (a low-order
 *    point), on encapsulation and on decapsulation.
 * A ciphertext of the right length is never refused for its ML-KEM part: an
 * ML-KEM ciphertext made for another key decapsulates, by implicit rejection,
 * to an unrelated secret, so the failure shows at the AEAD or MAC that uses
 * it.
 */

import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";

export const XWING_SEED_BYTES = 32;
export const XWING_PUBLIC_KEY_BYTES = 1216;
export const XWING_CIPHERTEXT_BYTES = 1120;
export const MLKEM768_PUBLIC_KEY_BYTES = 1184;
export const MLKEM768_CIPHERTEXT_BYTES = 1088;
export const KEM_SHARED_SECRET_BYTES = 32;

/** ML-KEM-768's 32-byte message followed by the 32-byte X25519 one-time secret. */
const XWING_ENCAPSULATION_RANDOMNESS_BYTES = 64;

/** FIPS 203 `d ‖ z`. */
const MLKEM768_SEED_BYTES = 64;

/** FIPS 203 encapsulation randomness `m`. */
const MLKEM768_MESSAGE_BYTES = 32;

/** FIPS 203 decapsulation key: the encoded secret, `ek`, `H(ek)` and `z`. */
const MLKEM768_SECRET_KEY_BYTES = 2400;

/** The encoded vector `t̂` at the start of `ek`: three polynomials of 384 bytes. */
const MLKEM768_ENCODED_T_BYTES = 1152;

/** The ML-KEM modulus. */
const MLKEM_Q = 3329;

const X25519_PUBLIC_KEY_BYTES = 32;

/** A little-endian X25519 key: `first`, `middle` repeated, then `last`. */
function x25519Key(first: number, middle: number, last: number): Uint8Array {
  const bytes = new Uint8Array(X25519_PUBLIC_KEY_BYTES).fill(middle);
  bytes[0] = first;
  bytes[X25519_PUBLIC_KEY_BYTES - 1] = last;
  return bytes;
}

/**
 * The seven X25519 public keys of small order: 0 and 1, the two points of
 * order 8, `p - 1`, and the non-canonical `p` and `p + 1` (libsodium's list).
 * Every clamped scalar sends them to the all-zero result.
 */
const X25519_LOW_ORDER_KEYS: readonly Uint8Array[] = [
  x25519Key(0x00, 0x00, 0x00),
  x25519Key(0x01, 0x00, 0x00),
  Uint8Array.of(
    0xe0,
    0xeb,
    0x7a,
    0x7c,
    0x3b,
    0x41,
    0xb8,
    0xae,
    0x16,
    0x56,
    0xe3,
    0xfa,
    0xf1,
    0x9f,
    0xc4,
    0x6a,
    0xda,
    0x09,
    0x8d,
    0xeb,
    0x9c,
    0x32,
    0xb1,
    0xfd,
    0x86,
    0x62,
    0x05,
    0x16,
    0x5f,
    0x49,
    0xb8,
    0x00,
  ),
  Uint8Array.of(
    0x5f,
    0x9c,
    0x95,
    0xbc,
    0xa3,
    0x50,
    0x8c,
    0x24,
    0xb1,
    0xd0,
    0xb1,
    0x55,
    0x9c,
    0x83,
    0xef,
    0x5b,
    0x04,
    0x44,
    0x5c,
    0xc4,
    0x58,
    0x1c,
    0x8e,
    0x86,
    0xd8,
    0x22,
    0x4e,
    0xdd,
    0xd0,
    0x9f,
    0x11,
    0x57,
  ),
  // p - 1, p and p + 1, for p = 2^255 - 19.
  x25519Key(0xec, 0xff, 0x7f),
  x25519Key(0xed, 0xff, 0x7f),
  x25519Key(0xee, 0xff, 0x7f),
];

/**
 * Whether `publicKey` (32 bytes) is one of {@link X25519_LOW_ORDER_KEYS}. The
 * top bit is ignored, as X25519 ignores it.
 */
function isLowOrderX25519PublicKey(publicKey: Uint8Array): boolean {
  const view = new DataView(
    publicKey.buffer,
    publicKey.byteOffset,
    publicKey.byteLength,
  );
  const last = X25519_PUBLIC_KEY_BYTES - 1;
  return X25519_LOW_ORDER_KEYS.some((lowOrder) =>
    lowOrder.every((byte, index) => {
      const keyByte = view.getUint8(index);
      return byte === (index === last ? keyByte & 0x7f : keyByte);
    }),
  );
}

/** A key or ciphertext of the wrong length, or one the key checks refuse. */
export class PqKeyError extends Error {
  override name = "PqKeyError";
}

export interface KemEncapsulation {
  readonly ciphertext: Uint8Array;
  readonly sharedSecret: Uint8Array;
}

export interface XWingKeyPair {
  readonly seed: Uint8Array;
  readonly publicKey: Uint8Array;
}

export interface MlKem768KeyPair {
  readonly publicKey: Uint8Array;
  readonly secretKey: Uint8Array;
}

/** The responder's static-key step. The installation passes one backed by built-ins. */
export type StaticKemDecapsulate = (
  ciphertext: Uint8Array,
) => Promise<Uint8Array>;

function requireLength(
  bytes: Uint8Array,
  expected: number,
  name: string,
): void {
  if (bytes.length !== expected) {
    throw new PqKeyError(
      `${name} must be ${expected} bytes, got ${bytes.length}`,
    );
  }
}

/**
 * Runs one library operation whose inputs have passed their checks, reporting
 * the library's own refusal (an all-zero X25519 result, a secret key whose
 * embedded hash does not match) as a {@link PqKeyError}. The library's message
 * is not carried: it can quote key bytes.
 */
function keyOperation<T>(refusal: string, run: () => T): T {
  try {
    return run();
  } catch {
    throw new PqKeyError(refusal);
  }
}

/**
 * FIPS 203 section 7.2's encapsulation key check: 1,184 bytes, and every
 * 12-bit coefficient of the encoded `t̂` below the modulus (equivalently,
 * `ByteEncode12(ByteDecode12(t̂))` reproduces it). The last 32 bytes, `ρ`, are
 * any value.
 */
export function assertMlKem768PublicKey(publicKey: Uint8Array): void {
  requireLength(
    publicKey,
    MLKEM768_PUBLIC_KEY_BYTES,
    "an ML-KEM-768 public key",
  );
  const view = new DataView(
    publicKey.buffer,
    publicKey.byteOffset,
    publicKey.byteLength,
  );
  for (let offset = 0; offset < MLKEM768_ENCODED_T_BYTES; offset += 3) {
    // Two 12-bit coefficients, little-endian, in three bytes.
    const pair =
      view.getUint16(offset, true) | (view.getUint8(offset + 2) << 16);
    if ((pair & 0xfff) >= MLKEM_Q || pair >>> 12 >= MLKEM_Q) {
      throw new PqKeyError(
        "an ML-KEM-768 public key has a coefficient at or above the modulus",
      );
    }
  }
}

/**
 * The X-Wing public key check: 1,216 bytes, {@link assertMlKem768PublicKey} on
 * its ML-KEM half, and an X25519 half of more than small order. A low-order
 * half gives every encapsulation an all-zero X25519 result, so no session
 * could use the key.
 */
export function assertXWingPublicKey(publicKey: Uint8Array): void {
  requireLength(publicKey, XWING_PUBLIC_KEY_BYTES, "an X-Wing public key");
  assertMlKem768PublicKey(publicKey.subarray(0, MLKEM768_PUBLIC_KEY_BYTES));
  if (
    isLowOrderX25519PublicKey(publicKey.subarray(MLKEM768_PUBLIC_KEY_BYTES))
  ) {
    throw new PqKeyError("an X-Wing public key has a low-order X25519 half");
  }
}

export function generateXWingKeyPair(): XWingKeyPair {
  const seed = globalThis.crypto.getRandomValues(
    new Uint8Array(XWING_SEED_BYTES),
  );
  return { seed, publicKey: ml_kem768_x25519.getPublicKey(seed) };
}

export function xwingKeyPairFromSeed(seed: Uint8Array): XWingKeyPair {
  requireLength(seed, XWING_SEED_BYTES, "an X-Wing seed");
  const publicKey = ml_kem768_x25519.getPublicKey(seed);
  return { seed: Uint8Array.from(seed), publicKey };
}

export function xwingEncapsulate(publicKey: Uint8Array): KemEncapsulation {
  assertXWingPublicKey(publicKey);
  const { cipherText, sharedSecret } = keyOperation(
    "the X-Wing public key's X25519 half gave no shared secret",
    () => ml_kem768_x25519.encapsulate(publicKey),
  );
  return { ciphertext: cipherText, sharedSecret };
}

/**
 * {@link xwingEncapsulate} with the caller's 64 bytes of randomness: the first
 * 32 are ML-KEM-768's message, the last 32 the X25519 one-time secret
 * (the draft's `EncapsulateDerand`). For a party that must bind or reproduce
 * the randomness; anyone else uses {@link xwingEncapsulate}.
 */
export function xwingEncapsulateDerand(
  publicKey: Uint8Array,
  randomness: Uint8Array,
): KemEncapsulation {
  assertXWingPublicKey(publicKey);
  requireLength(
    randomness,
    XWING_ENCAPSULATION_RANDOMNESS_BYTES,
    "X-Wing encapsulation randomness",
  );
  const { cipherText, sharedSecret } = keyOperation(
    "the X-Wing public key's X25519 half gave no shared secret",
    () => ml_kem768_x25519.encapsulate(publicKey, randomness),
  );
  return { ciphertext: cipherText, sharedSecret };
}

export function xwingDecapsulate(
  seed: Uint8Array,
  ciphertext: Uint8Array,
): Uint8Array {
  requireLength(seed, XWING_SEED_BYTES, "an X-Wing seed");
  requireLength(ciphertext, XWING_CIPHERTEXT_BYTES, "an X-Wing ciphertext");
  return keyOperation(
    "the X-Wing ciphertext's X25519 half gave no shared secret",
    () => ml_kem768_x25519.decapsulate(ciphertext, seed),
  );
}

export function generateMlKem768KeyPair(): MlKem768KeyPair {
  const { publicKey, secretKey } = ml_kem768.keygen();
  return { publicKey, secretKey };
}

/** FIPS 203 `ML-KEM.KeyGen_internal(d, z)` from the 64 bytes `d ‖ z`. */
export function mlKem768KeyPairFromSeed(seed: Uint8Array): MlKem768KeyPair {
  requireLength(seed, MLKEM768_SEED_BYTES, "an ML-KEM-768 seed");
  const { publicKey, secretKey } = ml_kem768.keygen(seed);
  return { publicKey, secretKey };
}

export function mlKem768Encapsulate(publicKey: Uint8Array): KemEncapsulation {
  assertMlKem768PublicKey(publicKey);
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(publicKey);
  return { ciphertext: cipherText, sharedSecret };
}

/** {@link mlKem768Encapsulate} with the caller's 32-byte message `m`. */
export function mlKem768EncapsulateDerand(
  publicKey: Uint8Array,
  message: Uint8Array,
): KemEncapsulation {
  assertMlKem768PublicKey(publicKey);
  requireLength(
    message,
    MLKEM768_MESSAGE_BYTES,
    "ML-KEM-768 encapsulation randomness",
  );
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(
    publicKey,
    message,
  );
  return { ciphertext: cipherText, sharedSecret };
}

export function mlKem768Decapsulate(
  secretKey: Uint8Array,
  ciphertext: Uint8Array,
): Uint8Array {
  requireLength(
    secretKey,
    MLKEM768_SECRET_KEY_BYTES,
    "an ML-KEM-768 secret key",
  );
  requireLength(
    ciphertext,
    MLKEM768_CIPHERTEXT_BYTES,
    "an ML-KEM-768 ciphertext",
  );
  return keyOperation(
    "the ML-KEM-768 secret key does not match its embedded hash",
    () => ml_kem768.decapsulate(ciphertext, secretKey),
  );
}
