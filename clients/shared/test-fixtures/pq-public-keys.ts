import { createHash } from "node:crypto";
import { xwingKeyPairFromSeed } from "@traycer/protocol/crypto/pq";

const cache = new Map<string, string>();

/**
 * A valid X-Wing public key in its wire form (canonical base64 of 1,216
 * bytes), derived from `name` so the same name is the same key in every file
 * and two names are two different keys. For rows a key check must accept.
 */
export function pqKeyWire(name: string): string {
  const known = cache.get(name);
  if (known !== undefined) return known;
  const seed = Uint8Array.from(
    createHash("sha256").update(`pq-fixture:${name}`).digest(),
  );
  const wire = Buffer.from(xwingKeyPairFromSeed(seed).publicKey).toString(
    "base64",
  );
  cache.set(name, wire);
  return wire;
}

/** A valid 32-byte host static key S in hex, derived from `name`. */
export function staticKeyHex(name: string): string {
  return createHash("sha256").update(`s-fixture:${name}`).digest("hex");
}

function validKeyBytes(name: string): Uint8Array {
  return Uint8Array.from(Buffer.from(pqKeyWire(name), "base64"));
}

/** 1,216 bytes in canonical base64 whose ML-KEM part has a coefficient of 4095, at or above 3329. */
export function invalidMlKemPqKeyWire(): string {
  const bytes = validKeyBytes("invalid-ml-kem");
  bytes[0] = 0xff;
  bytes[1] = (bytes[1] ?? 0) | 0x0f;
  return Buffer.from(bytes).toString("base64");
}

/** A valid ML-KEM part with an all-zero X25519 part: a low-order point that can only give an all-zero secret. */
export function lowOrderX25519PqKeyWire(): string {
  const bytes = validKeyBytes("low-order");
  bytes.fill(0, bytes.length - 32);
  return Buffer.from(bytes).toString("base64");
}

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** The bytes of a valid key, but spelled with non-zero padding bits in the last character. */
export function nonCanonicalPaddingBitsPqKeyWire(): string {
  const canonical = pqKeyWire("non-canonical");
  const body = canonical.slice(0, -2);
  const last = body.slice(-1);
  const index = BASE64_ALPHABET.indexOf(last);
  const changed = BASE64_ALPHABET[(index + 1) % 64] ?? "A";
  return `${body.slice(0, -1)}${changed}==`;
}

/** The bytes of a valid key with its `=` padding removed. */
export function unpaddedPqKeyWire(): string {
  return pqKeyWire("unpadded").replace(/=+$/u, "");
}

/** Strings that are present but are not a usable key: invalid lengths, malformed encodings, and invalid ML-KEM coefficients. */
export const MALFORMED_PQ_KEYS: readonly string[] = [
  "",
  "not-base64!!",
  Buffer.from(new Uint8Array(1215)).toString("base64"),
  Buffer.from(new Uint8Array(1217)).toString("base64"),
  invalidMlKemPqKeyWire(),
  lowOrderX25519PqKeyWire(),
  nonCanonicalPaddingBitsPqKeyWire(),
  unpaddedPqKeyWire(),
];
