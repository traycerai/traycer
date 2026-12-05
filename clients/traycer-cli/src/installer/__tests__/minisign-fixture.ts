import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
  type KeyObject,
} from "node:crypto";
import { readFileSync } from "node:fs";
import type { ParsedMinisignPublicKey } from "../../registry/trusted-keys";

export interface SigningKey {
  readonly trusted: ParsedMinisignPublicKey;
  readonly keyId: Buffer;
  readonly privateKey: KeyObject;
}

export function makeKey(): SigningKey {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" }) as Buffer;
  const keyId = randomBytes(8);
  return {
    trusted: {
      raw: "test signing key",
      keyId: keyId.toString("hex"),
      publicKey: new Uint8Array(spki.subarray(12)),
    },
    keyId,
    privateKey,
  };
}

export function signBytes(path: string, key: SigningKey): string {
  const bytes = readFileSync(path);
  const digest = createHash("blake2b512").update(bytes).digest();
  const archiveSignature = sign(null, digest, key.privateKey);
  const trustedComment = "traycer-host descriptor fixture";
  const globalSignature = sign(
    null,
    Buffer.concat([archiveSignature, Buffer.from(trustedComment)]),
    key.privateKey,
  );
  const payload = Buffer.concat([
    Buffer.from("ED", "ascii"),
    key.keyId,
    archiveSignature,
  ]);
  return [
    "untrusted comment: signature from test fixture",
    payload.toString("base64"),
    `trusted comment: ${trustedComment}`,
    globalSignature.toString("base64"),
    "",
  ].join("\n");
}
