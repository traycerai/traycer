import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { describe, expect, it } from "vitest";
import {
  generateMlDsa65KeyPair,
  ML_DSA_65_PUBLIC_KEY_BYTES,
  ML_DSA_65_SECRET_KEY_BYTES,
  ML_DSA_65_SIGNATURE_BYTES,
  signMlDsa65,
  verifyMlDsa65,
} from "../ml-dsa65";

const TEST_SEED = new Uint8Array(32).fill(0x65);
const TEST_KEYS = ml_dsa65.keygen(TEST_SEED);
const MESSAGE = new TextEncoder().encode(
  "protocol ML-DSA-65 synthetic interoperability fixture v1",
);

describe("ML-DSA-65", () => {
  it("verifies a noble signature with the protocol wrapper", () => {
    const signature = ml_dsa65.sign(MESSAGE, TEST_KEYS.secretKey);

    expect(verifyMlDsa65(signature, MESSAGE, TEST_KEYS.publicKey)).toBe(true);
  });

  it("produces signatures noble verifies", () => {
    const signature = signMlDsa65(MESSAGE, TEST_KEYS.secretKey);

    expect(signature).toHaveLength(ML_DSA_65_SIGNATURE_BYTES);
    expect(ml_dsa65.verify(signature, MESSAGE, TEST_KEYS.publicKey)).toBe(true);
  });

  it("rejects changed messages, signatures, and public keys", () => {
    const signature = ml_dsa65.sign(MESSAGE, TEST_KEYS.secretKey);
    const changedMessage = Uint8Array.from(MESSAGE);
    changedMessage[0] = changedMessage[0]! ^ 0x01;
    const changedSignature = Uint8Array.from(signature);
    changedSignature[0] = changedSignature[0]! ^ 0x01;
    const changedPublicKey = Uint8Array.from(TEST_KEYS.publicKey);
    changedPublicKey[0] = changedPublicKey[0]! ^ 0x01;

    expect(verifyMlDsa65(signature, changedMessage, TEST_KEYS.publicKey)).toBe(
      false,
    );
    expect(verifyMlDsa65(changedSignature, MESSAGE, TEST_KEYS.publicKey)).toBe(
      false,
    );
    expect(verifyMlDsa65(signature, MESSAGE, changedPublicKey)).toBe(false);
  });

  it("rejects malformed signature and public key lengths", () => {
    const signature = ml_dsa65.sign(MESSAGE, TEST_KEYS.secretKey);

    expect(
      verifyMlDsa65(signature.slice(0, -1), MESSAGE, TEST_KEYS.publicKey),
    ).toBe(false);
    expect(verifyMlDsa65(new Uint8Array(0), MESSAGE, TEST_KEYS.publicKey)).toBe(
      false,
    );
    expect(
      verifyMlDsa65(signature, MESSAGE, TEST_KEYS.publicKey.slice(1)),
    ).toBe(false);
    expect(verifyMlDsa65(signature, MESSAGE, new Uint8Array(0))).toBe(false);
  });

  it("throws on a malformed secret key length", () => {
    expect(() => signMlDsa65(MESSAGE, TEST_KEYS.secretKey.slice(1))).toThrow();
    expect(() => signMlDsa65(MESSAGE, new Uint8Array(0))).toThrow();
  });

  it("generates correctly sized keys that interoperate with noble", () => {
    const generated = generateMlDsa65KeyPair();

    expect(generated.publicKey).toHaveLength(ML_DSA_65_PUBLIC_KEY_BYTES);
    expect(generated.secretKey).toHaveLength(ML_DSA_65_SECRET_KEY_BYTES);

    const protocolSignature = signMlDsa65(MESSAGE, generated.secretKey);
    expect(protocolSignature).toHaveLength(ML_DSA_65_SIGNATURE_BYTES);
    expect(
      ml_dsa65.verify(protocolSignature, MESSAGE, generated.publicKey),
    ).toBe(true);

    const nobleSignature = ml_dsa65.sign(MESSAGE, generated.secretKey);
    expect(verifyMlDsa65(nobleSignature, MESSAGE, generated.publicKey)).toBe(
      true,
    );
  });
});
