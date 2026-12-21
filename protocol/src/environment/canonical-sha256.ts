/**
 * Pure, synchronous, browser-safe canonical JSON serialization and FIPS 180-4
 * SHA-256 digest (`[0-9a-f]{64}`).
 *
 * Intentionally imports zero Node built-ins (`node:crypto`) so OSS renderer
 * bundles (`clients/gui-app`, `clients/shared`), `traycer-host`, and `authn-v3`
 * compute identical `snapshotHash` and `planHash` values across runtimes.
 */

const SHA256_K: readonly number[] = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const UTF8_ENCODER = new TextEncoder();

function rotr32(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function hex32(word: number): string {
  return (word >>> 0).toString(16).padStart(8, "0");
}

/** Computes a lowercase 64-character hex SHA-256 digest over raw bytes. */
export function sha256BytesHex(input: Uint8Array): string {
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const byteLen = input.length;
  const totalLen = Math.ceil((byteLen + 9) / 64) * 64;
  const padded = new Uint8Array(totalLen);
  padded.set(input);
  padded[byteLen] = 0x80;

  const bitLenHi = Math.floor(byteLen / 0x20000000);
  const bitLenLo = (byteLen << 3) >>> 0;
  const view = new DataView(padded.buffer);
  view.setUint32(totalLen - 8, bitLenHi, false);
  view.setUint32(totalLen - 4, bitLenLo, false);

  const w = new Uint32Array(64);
  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const w16 = w[i - 16] ?? 0;
      const w7 = w[i - 7] ?? 0;
      const s0 = rotr32(w15, 7) ^ rotr32(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr32(w2, 17) ^ rotr32(w2, 19) ^ (w2 >>> 10);
      w[i] = (w16 + s0 + w7 + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const ki = SHA256_K[i] ?? 0;
      const wi = w[i] ?? 0;
      const temp1 = (h + s1 + ch + ki + wi) >>> 0;
      const s0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return (
    hex32(h0) +
    hex32(h1) +
    hex32(h2) +
    hex32(h3) +
    hex32(h4) +
    hex32(h5) +
    hex32(h6) +
    hex32(h7)
  );
}

/** Computes a lowercase 64-character hex SHA-256 digest over a UTF-8 string. */
export function sha256Utf8Hex(text: string): string {
  return sha256BytesHex(UTF8_ENCODER.encode(text));
}

/**
 * Deterministic canonical JSON stringification:
 * - Object keys are sorted lexicographically by UTF-16 code units; keys whose
 *   value is `undefined` are omitted (matching `JSON.stringify`).
 * - Array order is preserved (`undefined` elements serialize as `null`).
 * - Numbers normalize `-0` to `0` and reject non-finite values.
 */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError("Cannot canonicalize non-finite number");
    }
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      parts.push(item === undefined ? "null" : canonicalJsonStringify(item));
    }
    return `[${parts.join(",")}]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    const parts: string[] = [];
    for (const [key, entry] of entries) {
      if (entry === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${canonicalJsonStringify(entry)}`);
    }
    return `{${parts.join(",")}}`;
  }
  throw new TypeError(
    `Unsupported value in canonicalJsonStringify: ${typeof value}`,
  );
}

/** Computes a deterministic 64-hex SHA-256 digest over canonicalized JSON. */
export function canonicalJsonSha256(value: unknown): string {
  return sha256Utf8Hex(canonicalJsonStringify(value));
}
