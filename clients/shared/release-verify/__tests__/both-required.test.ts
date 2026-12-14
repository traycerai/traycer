import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { ReleaseVerifyError } from "../errors";
import { parseMldsaSidecar, verifyMldsaCountersignature } from "../mldsa";
import { verifyMinisignBytes } from "../minisign";
import type { ReleaseTrustRoots } from "../keys";
import {
  blake2b512,
  makeMinisignSigner,
  makeMldsaSigner,
  minisignSignatureText,
  mldsaSidecarObject,
} from "./fixtures";

const minisignSigner = makeMinisignSigner();
const mldsaSigner = makeMldsaSigner();
const roots: ReleaseTrustRoots = {
  keys: [minisignSigner.trusted],
  mldsaKeys: [mldsaSigner.trusted],
};

const bytes = Buffer.from('{"version":"1.2.3"}');

function release(overrides: {
  readonly minisig?: string;
  readonly sidecar?: string | null;
  readonly sidecarMinisig?: string;
}) {
  const minisig =
    overrides.minisig ??
    minisignSignatureText({
      bytes,
      signer: minisignSigner,
      trustedComment: "c",
      prehashed: true,
    });
  const sidecar =
    overrides.sidecar === undefined
      ? `${JSON.stringify(
          mldsaSidecarObject({
            signer: mldsaSigner,
            content: bytes,
            minisignSignature: Buffer.from(overrides.sidecarMinisig ?? minisig),
          }),
        )}\n`
      : overrides.sidecar;
  return { minisig, sidecar };
}

// The host's composition: both checks, minisign first.
function verifyRelease(r: {
  readonly minisig: string;
  readonly sidecar: string | null;
}): void {
  verifyMinisignBytes(bytes, r.minisig, "d.minisig", roots.keys);
  if (roots.mldsaKeys === null) return;
  verifyMldsaCountersignature({
    signature:
      r.sidecar === null ? null : parseMldsaSidecar(r.sidecar, "d.mldsa"),
    sourceLabel: "d.mldsa",
    contentDigest: blake2b512(bytes),
    minisignSignature: Buffer.from(r.minisig),
    keys: roots.mldsaKeys,
    fallback: null,
  });
}

function reasonOf(fn: () => void): string | null {
  try {
    fn();
  } catch (err) {
    if (err instanceof ReleaseVerifyError) return err.reason;
    throw err;
  }
  return "passed";
}

describe("a release needs minisign and ML-DSA", () => {
  it("passes with both", () => {
    expect(reasonOf(() => verifyRelease(release({})))).toBe("passed");
  });

  it("is refused without a sidecar", () => {
    expect(reasonOf(() => verifyRelease(release({ sidecar: null })))).toBe(
      "mldsa-missing",
    );
  });

  it("is refused when the countersignature covers another minisig", () => {
    const other = minisignSignatureText({
      bytes,
      signer: minisignSigner,
      trustedComment: "other",
      prehashed: true,
    });
    expect(
      reasonOf(() => verifyRelease(release({ sidecarMinisig: other }))),
    ).toBe("mldsa-signature-invalid");
  });

  it("is refused for an untrusted ML-DSA key id", () => {
    const stranger = makeMldsaSigner();
    const minisig = release({}).minisig;
    const sidecar = JSON.stringify(
      mldsaSidecarObject({
        signer: stranger,
        content: bytes,
        minisignSignature: Buffer.from(minisig),
      }),
    );
    expect(reasonOf(() => verifyRelease({ minisig, sidecar }))).toBe(
      "mldsa-key-untrusted",
    );
  });

  it("is refused for a bad minisign signature", () => {
    const minisig = minisignSignatureText({
      bytes: Buffer.from("different"),
      signer: minisignSigner,
      trustedComment: "c",
      prehashed: true,
    });
    expect(reasonOf(() => verifyRelease(release({ minisig })))).toBe(
      "minisign-signature-invalid",
    );
  });
});
