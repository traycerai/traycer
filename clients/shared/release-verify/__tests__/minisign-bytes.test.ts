import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { ReleaseVerifyError } from "../errors";
import { verifyMinisignBytes, verifyMinisignPayload } from "../minisign";
import { makeMinisignSigner, minisignSignatureText } from "./fixtures";

// Not valid UTF-8: a text round trip would change it.
const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x80, 0xc3, 0x28, 0x41, 0x42]);

function reasonOf(fn: () => unknown): string | null {
  try {
    fn();
  } catch (err) {
    if (err instanceof ReleaseVerifyError) return err.reason;
    throw err;
  }
  return "passed";
}

describe("verifyMinisignBytes", () => {
  it("verifies UTF-8 payload strings", () => {
    const signer = makeMinisignSigner();
    const payload = '{"version":"1.2.3"}';
    const text = minisignSignatureText({
      bytes: Buffer.from(payload, "utf8"),
      signer,
      trustedComment: "release",
      prehashed: true,
    });
    expect(
      verifyMinisignPayload(payload, text, "x", [signer.trusted]).keyId,
    ).toBe(signer.trusted.keyId);
  });

  it("rejects a malformed payload signature", () => {
    expect(
      reasonOf(() =>
        verifyMinisignPayload("payload", "not a signature", "x", []),
      ),
    ).toBe("minisign-malformed");
  });

  it("rejects an untrusted payload key", () => {
    const signer = makeMinisignSigner();
    const text = minisignSignatureText({
      bytes: Buffer.from("payload"),
      signer,
      trustedComment: "c",
      prehashed: true,
    });
    expect(
      reasonOf(() => verifyMinisignPayload("payload", text, "x", [])),
    ).toBe("minisign-key-untrusted");
  });

  it.each([
    ["pure", false],
    ["prehashed", true],
  ] as const)(
    "verifies a %s signature over exact bytes",
    (algorithm, prehashed) => {
      const signer = makeMinisignSigner();
      const text = minisignSignatureText({
        bytes,
        signer,
        trustedComment: "ts=1 ünï",
        prehashed,
      });
      expect(verifyMinisignBytes(bytes, text, "x", [signer.trusted])).toEqual({
        keyId: signer.trusted.keyId,
        trustedComment: "ts=1 ünï",
        algorithm,
      });
    },
  );

  it.each([false, true])(
    "refuses a flipped content byte (prehashed=%s)",
    (prehashed) => {
      const signer = makeMinisignSigner();
      const text = minisignSignatureText({
        bytes,
        signer,
        trustedComment: "c",
        prehashed,
      });
      const flipped = Buffer.from(bytes);
      flipped[3] ^= 1;
      expect(
        reasonOf(() =>
          verifyMinisignBytes(flipped, text, "x", [signer.trusted]),
        ),
      ).toBe("minisign-signature-invalid");
    },
  );

  it("refuses a tampered trusted comment", () => {
    const signer = makeMinisignSigner();
    const text = minisignSignatureText({
      bytes,
      signer,
      trustedComment: "version=1",
      prehashed: true,
    });
    const tampered = text.replace(
      "trusted comment: version=1",
      "trusted comment: version=2",
    );
    expect(
      reasonOf(() =>
        verifyMinisignBytes(bytes, tampered, "x", [signer.trusted]),
      ),
    ).toBe("minisign-trusted-comment-invalid");
  });

  it("refuses an untrusted key", () => {
    const signer = makeMinisignSigner();
    const text = minisignSignatureText({
      bytes,
      signer,
      trustedComment: "c",
      prehashed: true,
    });
    expect(
      reasonOf(() =>
        verifyMinisignBytes(bytes, text, "x", [makeMinisignSigner().trusted]),
      ),
    ).toBe("minisign-key-untrusted");
  });
});
