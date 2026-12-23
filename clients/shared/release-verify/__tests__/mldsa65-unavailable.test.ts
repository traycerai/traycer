import { Buffer } from "node:buffer";
import { verify } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

// A runtime whose crypto cannot import an ML-DSA key.
vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return {
    ...actual,
    createPublicKey: (...args: Parameters<typeof actual.createPublicKey>) => {
      const options = args[0];
      if (
        typeof options === "object" &&
        "format" in options &&
        options.format === "der" &&
        Buffer.isBuffer(options.key) &&
        options.key.length > 1000
      ) {
        throw new Error("unsupported key");
      }
      return actual.createPublicKey(...args);
    },
  };
});

import { ReleaseVerifyError } from "../errors";
import { verifyMldsaCountersignature } from "../mldsa";
import { verifyMldsa65 } from "../mldsa65";
import { blake2b512, makeMldsaSigner, mldsaSidecarObject } from "./fixtures";

function failure(fn: () => unknown): ReleaseVerifyError {
  try {
    fn();
  } catch (err) {
    if (err instanceof ReleaseVerifyError) return err;
    throw err;
  }
  throw new Error("expected a refusal");
}

describe("ML-DSA-65 on a runtime that cannot verify it", () => {
  it("fails closed in host mode", () => {
    const signer = makeMldsaSigner();
    const message = Buffer.from("m");
    const signature = Buffer.alloc(3309);
    const err = failure(() =>
      verifyMldsa65(signer.trusted.publicKey, message, signature, null),
    );
    expect(err.code).toBe("HOST_VERIFY_FAILED");
    expect(err.message).toContain("cannot verify ML-DSA-65 signatures");
  });

  it("returns the fallback's verdict", () => {
    const signer = makeMldsaSigner();
    const message = Buffer.from("m");
    const signature = Buffer.alloc(3309);
    const fallback = vi.fn(
      (_s: Uint8Array, _m: Uint8Array, _k: Uint8Array) => true,
    );
    expect(
      verifyMldsa65(signer.trusted.publicKey, message, signature, fallback),
    ).toBe(true);
    expect(fallback).toHaveBeenCalledWith(
      signature,
      message,
      signer.trusted.publicKey,
    );
    expect(
      verifyMldsa65(signer.trusted.publicKey, message, signature, () => false),
    ).toBe(false);
  });

  it("fails a countersignature closed in host mode", () => {
    const signer = makeMldsaSigner();
    const content = Buffer.from("actual release contents");
    const minisignSignature = Buffer.from("real minisign signature bytes");
    const sidecar = mldsaSidecarObject({
      signer,
      content,
      minisignSignature,
    });
    const err = failure(() =>
      verifyMldsaCountersignature({
        signature: sidecar,
        sourceLabel: "d.mldsa",
        contentDigest: blake2b512(content),
        minisignSignature,
        keys: [signer.trusted],
        fallback: null,
      }),
    );
    expect(err.code).toBe("HOST_VERIFY_FAILED");
    expect(err.reason).toBe("mldsa-runtime-unsupported");
    expect(err.message).toContain("cannot verify ML-DSA-65 signatures");
  });

  it("accepts a valid countersignature through the injected verifier", () => {
    const signer = makeMldsaSigner();
    const content = Buffer.from("actual release contents");
    const minisignSignature = Buffer.from("real minisign signature bytes");
    const signature = mldsaSidecarObject({
      signer,
      content,
      minisignSignature,
    });
    const fallback = vi.fn((sig: Uint8Array, message: Uint8Array) =>
      verify(null, message, signer.publicKey, sig),
    );
    expect(
      verifyMldsaCountersignature({
        signature,
        sourceLabel: "d.mldsa",
        contentDigest: blake2b512(content),
        minisignSignature,
        keys: [signer.trusted],
        fallback,
      }),
    ).toBeUndefined();
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it("does not treat an empty non-null trusted list as an unsigned build", () => {
    const signer = makeMldsaSigner();
    const content = Buffer.from("release contents");
    const minisignSignature = Buffer.from("minisign signature bytes");
    const sidecar = mldsaSidecarObject({ signer, content, minisignSignature });
    const err = failure(() =>
      verifyMldsaCountersignature({
        signature: sidecar,
        sourceLabel: "d.mldsa",
        contentDigest: blake2b512(content),
        minisignSignature,
        keys: [],
        fallback: null,
      }),
    );
    expect(err.reason).toBe("mldsa-key-untrusted");
  });
});
