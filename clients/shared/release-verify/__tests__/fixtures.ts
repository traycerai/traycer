import { Buffer } from "node:buffer";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
  type KeyObject,
} from "node:crypto";
import type { ParsedMinisignPublicKey, ParsedMldsaPublicKey } from "../keys";
import { parseMldsaPublicKey, parseMinisignPublicKey } from "../keys";

const MESSAGE_PREFIX = Buffer.from("traycer-release-pq-v1\0", "ascii");

export interface MinisignSigner {
  readonly trusted: ParsedMinisignPublicKey;
  readonly keyIdBuf: Buffer;
  readonly privateKey: KeyObject;
}

export function makeMinisignSigner(): MinisignSigner {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const keyIdBuf = randomBytes(8);
  const raw = Buffer.concat([
    Buffer.from("Ed", "ascii"),
    keyIdBuf,
    Buffer.from(publicKey.export({ format: "der", type: "spki" }).subarray(12)),
  ]).toString("base64");
  return {
    trusted: parseMinisignPublicKey(
      `untrusted comment: fixture\n${raw}`,
      "test",
    ),
    keyIdBuf,
    privateKey,
  };
}

export function minisignSignatureText(opts: {
  readonly bytes: Uint8Array;
  readonly signer: MinisignSigner;
  readonly trustedComment: string;
  readonly prehashed: boolean;
}): string {
  const message = opts.prehashed
    ? createHash("blake2b512").update(opts.bytes).digest()
    : Buffer.from(opts.bytes);
  const signature = sign(null, message, opts.signer.privateKey);
  const payload = Buffer.concat([
    Buffer.from(opts.prehashed ? "ED" : "Ed", "ascii"),
    opts.signer.keyIdBuf,
    signature,
  ]);
  const global = sign(
    null,
    Buffer.concat([signature, Buffer.from(opts.trustedComment, "utf8")]),
    opts.signer.privateKey,
  );
  return [
    "untrusted comment: fixture",
    payload.toString("base64"),
    `trusted comment: ${opts.trustedComment}`,
    global.toString("base64"),
    "",
  ].join("\n");
}

export interface MldsaSigner {
  readonly trusted: ParsedMldsaPublicKey;
  readonly publicKey: KeyObject;
  readonly privateKey: KeyObject;
}

export function makeMldsaSigner(): MldsaSigner {
  const { publicKey, privateKey } = generateKeyPairSync("ml-dsa-65");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-1952);
  return {
    trusted: parseMldsaPublicKey(Buffer.from(raw).toString("base64"), "test"),
    publicKey,
    privateKey,
  };
}

export function mldsaSidecarObject(opts: {
  readonly signer: MldsaSigner;
  readonly content: Uint8Array;
  readonly minisignSignature: Uint8Array;
}): Record<string, unknown> {
  const message = Buffer.concat([
    MESSAGE_PREFIX,
    createHash("blake2b512").update(opts.content).digest(),
    createHash("blake2b512").update(opts.minisignSignature).digest(),
  ]);
  return {
    v: 1,
    alg: "ML-DSA-65",
    keyId: opts.signer.trusted.keyId,
    sig: sign(null, message, opts.signer.privateKey).toString("base64"),
  };
}

export function blake2b512(bytes: Uint8Array): Buffer {
  return createHash("blake2b512").update(bytes).digest();
}
