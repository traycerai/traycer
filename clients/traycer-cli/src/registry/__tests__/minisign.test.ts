import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CliError } from "../../runner/errors";
import { verifyMinisignArchive } from "../minisign";
import { parseMldsaPublicKey } from "../mldsa";
import {
  makeArchiveSignatureFile,
  makeKey,
  type GeneratedKey,
} from "./minisign-test-helpers";
import {
  makeMldsaKey,
  mldsaSidecar,
  withNonUtf8Comment,
  type MldsaKey,
} from "./mldsa-test-helpers";

let tmpRoot: string;

beforeAll(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), "traycer-minisign-test-"));
});

afterAll(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});

describe("verifyMinisignArchive", () => {
  it("accepts a valid pre-hashed signature", async () => {
    const key = makeKey();
    const archivePath = join(tmpRoot, "ok-archive.tar.gz");
    writeFileSync(archivePath, Buffer.from("hello world\n".repeat(100)));
    const signatureText = makeArchiveSignatureFile({
      archivePath,
      key,
      trustedComment: "traycer-host 1.0.0 darwin-arm64",
      prehashed: true,
    });
    const result = await verifyMinisignArchive({
      archivePath,
      signature: Buffer.from(signatureText),
      signatureSourceLabel: "test://ok",
      trustedKeys: [key.trustedPublicKey],
      mldsa: null,
    });
    expect(result.algorithm).toBe("prehashed");
    expect(result.keyId).toBe(key.trustedPublicKey.keyId);
    expect(result.trustedComment).toBe("traycer-host 1.0.0 darwin-arm64");
  });

  it("accepts a valid pure (non-prehashed) signature", async () => {
    const key = makeKey();
    const archivePath = join(tmpRoot, "ok-pure.bin");
    writeFileSync(archivePath, Buffer.from("short payload"));
    const signatureText = makeArchiveSignatureFile({
      archivePath,
      key,
      trustedComment: "pure mode",
      prehashed: false,
    });
    const result = await verifyMinisignArchive({
      archivePath,
      signature: Buffer.from(signatureText),
      signatureSourceLabel: "test://ok-pure",
      trustedKeys: [key.trustedPublicKey],
      mldsa: null,
    });
    expect(result.algorithm).toBe("pure");
  });

  it("rejects a signature whose key id is not in the trusted set", async () => {
    const key = makeKey();
    const otherKey = makeKey();
    const archivePath = join(tmpRoot, "untrusted.tar.gz");
    writeFileSync(archivePath, Buffer.from("payload"));
    const signatureText = makeArchiveSignatureFile({
      archivePath,
      key,
      trustedComment: "untrusted",
      prehashed: true,
    });
    await expect(
      verifyMinisignArchive({
        archivePath,
        signature: Buffer.from(signatureText),
        signatureSourceLabel: "test://untrusted",
        trustedKeys: [otherKey.trustedPublicKey],
        mldsa: null,
      }),
    ).rejects.toThrow(CliError);
  });

  it("rejects a tampered archive", async () => {
    const key = makeKey();
    const archivePath = join(tmpRoot, "tampered.tar.gz");
    writeFileSync(archivePath, Buffer.from("original payload"));
    const signatureText = makeArchiveSignatureFile({
      archivePath,
      key,
      trustedComment: "tampered",
      prehashed: true,
    });
    // Mutate the file after signing.
    writeFileSync(archivePath, Buffer.from("tampered payload"));
    await expect(
      verifyMinisignArchive({
        archivePath,
        signature: Buffer.from(signatureText),
        signatureSourceLabel: "test://tampered",
        trustedKeys: [key.trustedPublicKey],
        mldsa: null,
      }),
    ).rejects.toThrow(/did not verify/);
  });

  it("rejects a tampered trusted comment", async () => {
    const key = makeKey();
    const archivePath = join(tmpRoot, "trusted-comment.bin");
    writeFileSync(archivePath, Buffer.from("payload"));
    const signatureText = makeArchiveSignatureFile({
      archivePath,
      key,
      trustedComment: "original comment",
      prehashed: true,
    });
    const tampered = signatureText.replace(
      "trusted comment: original comment",
      "trusted comment: rewritten comment",
    );
    await expect(
      verifyMinisignArchive({
        archivePath,
        signature: Buffer.from(tampered),
        signatureSourceLabel: "test://tampered-comment",
        trustedKeys: [key.trustedPublicKey],
        mldsa: null,
      }),
    ).rejects.toThrow(/global signature/);
  });

  it("fails closed when no trusted keys are configured", async () => {
    const key = makeKey();
    const archivePath = join(tmpRoot, "empty-trust.bin");
    writeFileSync(archivePath, Buffer.from("payload"));
    const signatureText = makeArchiveSignatureFile({
      archivePath,
      key,
      trustedComment: "empty-trust",
      prehashed: true,
    });
    await expect(
      verifyMinisignArchive({
        archivePath,
        signature: Buffer.from(signatureText),
        signatureSourceLabel: "test://empty",
        trustedKeys: [],
        mldsa: null,
      }),
    ).rejects.toThrow(/no trusted public keys/);
  });

  describe("with an ML-DSA countersignature", () => {
    interface Signed {
      readonly archivePath: string;
      readonly signature: Buffer;
      readonly key: GeneratedKey;
    }

    function signed(name: string, prehashed: boolean, comment: string): Signed {
      const key = makeKey();
      const archivePath = join(tmpRoot, name);
      writeFileSync(archivePath, Buffer.from(`content of ${name}`));
      const signature = Buffer.from(
        makeArchiveSignatureFile({
          archivePath,
          key,
          trustedComment: comment,
          prehashed,
        }),
      );
      return { archivePath, signature, key };
    }

    function verify(
      file: Signed,
      sidecar: string | null,
      mldsaKey: MldsaKey,
      signature: Buffer,
    ) {
      let reads = 0;
      const promise = verifyMinisignArchive({
        archivePath: file.archivePath,
        signature,
        signatureSourceLabel: "test://pq",
        trustedKeys: [file.key.trustedPublicKey],
        mldsa: {
          readSidecar: async () => {
            reads += 1;
            return sidecar;
          },
          sidecarSourceLabel: "test://pq.mldsa",
          keys: [parseMldsaPublicKey(mldsaKey.publicKeyText, "test")],
        },
      });
      return { promise, reads: () => reads };
    }

    it.each([
      ["prehashed", true],
      ["pure", false],
    ])("accepts a sidecar over a %s minisign signature", async (_n, mode) => {
      const file = signed(`pq-ok-${_n}.bin`, mode, "pq");
      const mldsaKey = makeMldsaKey();
      const content = Buffer.from(`content of pq-ok-${_n}.bin`);

      const { promise } = verify(
        file,
        mldsaSidecar(content, file.signature, mldsaKey),
        mldsaKey,
        file.signature,
      );

      await expect(promise).resolves.toMatchObject({
        algorithm: mode ? "prehashed" : "pure",
      });
    });

    it("covers the exact bytes of a .minisig with a non-UTF-8 comment", async () => {
      const file = signed("pq-non-utf8.bin", true, "pq");
      const mldsaKey = makeMldsaKey();
      const exact = withNonUtf8Comment(file.signature.toString("utf8"));
      const content = Buffer.from("content of pq-non-utf8.bin");

      const covered = verify(
        file,
        mldsaSidecar(content, exact, mldsaKey),
        mldsaKey,
        exact,
      );
      await expect(covered.promise).resolves.toMatchObject({
        algorithm: "prehashed",
      });

      // A sidecar over the text decoded from those bytes is not the same
      // message.
      const decoded = verify(
        file,
        mldsaSidecar(content, exact.toString("utf8"), mldsaKey),
        mldsaKey,
        exact,
      );
      await expect(decoded.promise).rejects.toMatchObject({
        code: "E_HOST_VERIFY_FAILED",
      });
    });

    it("rejects a sidecar that covers a different .minisig", async () => {
      const file = signed("pq-other-sig.bin", true, "served");
      const other = signed("pq-other-sig.bin", true, "countersigned");
      const mldsaKey = makeMldsaKey();
      const content = Buffer.from("content of pq-other-sig.bin");

      const { promise } = verify(
        file,
        mldsaSidecar(content, other.signature, mldsaKey),
        mldsaKey,
        file.signature,
      );

      await expect(promise).rejects.toMatchObject({
        code: "E_HOST_VERIFY_FAILED",
      });
    });

    it("rejects a sidecar signed under a key that is not trusted", async () => {
      const file = signed("pq-unknown-key.bin", true, "pq");
      const content = Buffer.from("content of pq-unknown-key.bin");

      const { promise } = verify(
        file,
        mldsaSidecar(content, file.signature, makeMldsaKey()),
        makeMldsaKey(),
        file.signature,
      );

      await expect(promise).rejects.toMatchObject({
        code: "E_HOST_VERIFY_FAILED",
      });
    });

    it("rejects a missing sidecar", async () => {
      const file = signed("pq-missing.bin", true, "pq");

      const { promise } = verify(file, null, makeMldsaKey(), file.signature);

      await expect(promise).rejects.toMatchObject({
        code: "E_HOST_VERIFY_FAILED",
      });
    });

    it("does not read the sidecar when the minisign signature fails", async () => {
      const file = signed("pq-classical-fails.bin", true, "pq");
      writeFileSync(file.archivePath, Buffer.from("tampered after signing"));
      const mldsaKey = makeMldsaKey();

      const { promise, reads } = verify(file, "{}", mldsaKey, file.signature);

      await expect(promise).rejects.toThrow(/did not verify/);
      expect(reads()).toBe(0);
    });

    it("digests the pure-mode archive itself, not its BLAKE2b digest", async () => {
      const file = signed("pq-digest.bin", false, "pq");
      const mldsaKey = makeMldsaKey();
      const wrongContent = createHash("blake2b512")
        .update(Buffer.from("content of pq-digest.bin"))
        .digest();

      const { promise } = verify(
        file,
        mldsaSidecar(wrongContent, file.signature, mldsaKey),
        mldsaKey,
        file.signature,
      );

      await expect(promise).rejects.toMatchObject({
        code: "E_HOST_VERIFY_FAILED",
      });
    });
  });
});
