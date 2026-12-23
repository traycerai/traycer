/**
 * Inputs the X-Wing and ML-KEM-768 key checks must refuse. Shared with
 * `@traycerai/common`'s X-Wing tests, which hold the built-in path to the same
 * refusals.
 */
import {
  MLKEM768_CIPHERTEXT_BYTES,
  MLKEM768_PUBLIC_KEY_BYTES,
  mlKem768KeyPairFromSeed,
} from "@traycer/protocol/crypto/pq";
import { xwingDraft11Vectors as draftVectors } from "./fixtures/xwing-draft-11";

const vector = draftVectors[0];

function fromHex(hex: string): Uint8Array {
  return new Uint8Array(Buffer.from(hex, "hex"));
}

/** A copy of `publicKey` with 12-bit coefficient `index` of `t̂` set to `value`. */
export function withCoefficient(
  publicKey: Uint8Array,
  index: number,
  value: number,
): Uint8Array {
  const out = Uint8Array.from(publicKey);
  const offset = 3 * Math.floor(index / 2);
  if (index % 2 === 0) {
    out[offset] = value & 0xff;
    out[offset + 1] = (out[offset + 1] & 0xf0) | (value >> 8);
  } else {
    out[offset + 1] = (out[offset + 1] & 0x0f) | ((value & 0x0f) << 4);
    out[offset + 2] = value >> 4;
  }
  return out;
}

/** A valid ML-KEM-768 public key, the one the coefficient cases alter. */
export const coefficientBaseKey = mlKem768KeyPairFromSeed(
  new Uint8Array(64).fill(0x03),
).publicKey;

/** An X-Wing public key: `mlKemHalf` followed by draft vector 0's X25519 half. */
export function xwingKeyWithMlKemHalf(mlKemHalf: Uint8Array): Uint8Array {
  const out = fromHex(vector.pk);
  out.set(mlKemHalf);
  return out;
}

/** Keys with exactly one coefficient at or above the modulus, 3329. */
export const outOfRangeCoefficientKeys = [
  { index: 0, value: 3329 },
  { index: 767, value: 3329 },
  { index: 5, value: 4095 },
].map(({ index, value }) => ({
  name: `coefficient ${index} = ${value}`,
  publicKey: withCoefficient(coefficientBaseKey, index, value),
}));

/**
 * X25519 u-coordinates (little-endian) of low-order points, whose shared secret
 * is all zero. Each is placed in draft vector 0, which is otherwise valid.
 */
export const lowOrderX25519Cases = [
  { name: "zero", point: "00".repeat(32) },
  { name: "one", point: `01${"00".repeat(31)}` },
  {
    name: "order 8, first",
    point: "e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800",
  },
  {
    name: "order 8, second",
    point: "5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157",
  },
  { name: "p - 1", point: `ec${"ff".repeat(30)}7f` },
  { name: "p", point: `ed${"ff".repeat(30)}7f` },
  { name: "p + 1", point: `ee${"ff".repeat(30)}7f` },
  {
    name: "order 8, first, high bit set",
    point: "e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b880",
  },
  { name: "one, high bit set", point: `01${"00".repeat(30)}80` },
].map(({ name, point }) => {
  const publicKey = fromHex(vector.pk);
  publicKey.set(fromHex(point), MLKEM768_PUBLIC_KEY_BYTES);
  const ciphertext = fromHex(vector.ct);
  ciphertext.set(fromHex(point), MLKEM768_CIPHERTEXT_BYTES);
  return { name, seed: fromHex(vector.seed), publicKey, ciphertext };
});
