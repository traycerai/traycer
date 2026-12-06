import { Buffer } from "node:buffer";
import { sign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { verifyMldsa65 } from "../mldsa65";
import { makeMldsaSigner } from "./fixtures";

const signer = makeMldsaSigner();
const message = Buffer.from("countersigned");
const signature = sign(null, message, signer.privateKey);
const flipped = Buffer.from(signature);
flipped[100] ^= 1;

describe("verifyMldsa65 with native ML-DSA", () => {
  it("verifies and refuses natively, never calling the fallback", () => {
    const fallback = vi.fn(() => true);
    expect(
      verifyMldsa65(signer.trusted.publicKey, message, signature, fallback),
    ).toBe(true);
    expect(
      verifyMldsa65(signer.trusted.publicKey, message, flipped, fallback),
    ).toBe(false);
    expect(fallback).not.toHaveBeenCalled();
  });
});
