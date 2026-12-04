import {
  createHash,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from "node:crypto";

// Builds countersignatures from the wire contract, independently of the
// checker under test.

export interface MldsaKey {
  readonly privateKey: KeyObject;
  readonly publicKeyText: string;
  readonly keyId: string;
}

export interface MldsaSignatureObject {
  readonly v: number;
  readonly alg: string;
  readonly keyId: string;
  readonly sig: string;
}

export function makeMldsaKey(): MldsaKey {
  const { publicKey, privateKey } = generateKeyPairSync("ml-dsa-65");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-1952);
  return {
    privateKey,
    publicKeyText: raw.toString("base64"),
    keyId: createHash("sha256").update(raw).digest("hex").slice(0, 16),
  };
}

export function mldsaSignature(
  content: Uint8Array,
  minisignText: string,
  key: MldsaKey,
): MldsaSignatureObject {
  const message = Buffer.concat([
    Buffer.from("traycer-release-pq-v1\0", "ascii"),
    createHash("blake2b512").update(content).digest(),
    createHash("blake2b512").update(minisignText, "utf8").digest(),
  ]);
  return {
    v: 1,
    alg: "ML-DSA-65",
    keyId: key.keyId,
    sig: sign(null, message, key.privateKey).toString("base64"),
  };
}

export function mldsaSidecar(
  content: Uint8Array,
  minisignText: string,
  key: MldsaKey,
): string {
  return `${JSON.stringify(mldsaSignature(content, minisignText, key))}\n`;
}

// Each entry spoils exactly one property of an otherwise valid object.
export const MALFORMED_OBJECTS: ReadonlyArray<
  readonly [string, (valid: MldsaSignatureObject) => unknown]
> = [
  ["an extra key", (valid) => ({ ...valid, extra: true })],
  ["the wrong alg", (valid) => ({ ...valid, alg: "ML-DSA-87" })],
  ["the wrong v", (valid) => ({ ...valid, v: 2 })],
  [
    "a sig that is not standard base64",
    (valid) => ({
      ...valid,
      sig: Buffer.from(valid.sig, "base64").toString("base64url"),
    }),
  ],
  [
    "a sig that is not 3309 bytes",
    (valid) => ({
      ...valid,
      sig: Buffer.from(valid.sig, "base64").subarray(1).toString("base64"),
    }),
  ],
];
