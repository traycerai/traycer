import { Buffer } from "node:buffer";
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
import { makeMldsaSigner, mldsaSidecarObject } from "./fixtures";

const signer = makeMldsaSigner();
const publicKey = signer.trusted.publicKey;
const message = Buffer.from("m");
const signature = Buffer.alloc(3309);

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
    const err = failure(() =>
      verifyMldsa65(publicKey, message, signature, null),
    );
    expect(err.code).toBe("HOST_VERIFY_FAILED");
    expect(err.message).toContain("cannot verify ML-DSA-65 signatures");
  });

  it("returns the fallback's verdict", () => {
    const fallback = vi.fn(
      (_s: Uint8Array, _m: Uint8Array, _k: Uint8Array) => true,
    );
    expect(verifyMldsa65(publicKey, message, signature, fallback)).toBe(true);
    expect(fallback).toHaveBeenCalledWith(signature, message, publicKey);
    expect(verifyMldsa65(publicKey, message, signature, () => false)).toBe(
      false,
    );
  });

  it("fails a countersignature closed in host mode", () => {
    const sidecar = mldsaSidecarObject({
      signer,
      content: Buffer.from("c"),
      minisignSignature: Buffer.from("s"),
    });
    const err = failure(() =>
      verifyMldsaCountersignature({
        signature: sidecar,
        sourceLabel: "d.mldsa",
        contentDigest: Buffer.alloc(64),
        minisignSignature: Buffer.from("s"),
        keys: [signer.trusted],
        fallback: null,
      }),
    );
    expect(err.code).toBe("HOST_VERIFY_FAILED");
    expect(err.reason).toBe("mldsa-runtime-unsupported");
    expect(err.message).toContain("cannot verify ML-DSA-65 signatures");
  });
});
