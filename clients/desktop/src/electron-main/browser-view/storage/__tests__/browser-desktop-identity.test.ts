import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { execFileSync } from "node:child_process";
import {
  createPublicKey,
  generateKeyPairSync,
  verify as cryptoVerify,
} from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  canonicalDesktopIdentityAttestBytes,
  canonicalHybridDesktopIdentityAttestBytes,
} from "@traycer/protocol/host/browser/contracts";
import {
  ML_DSA_65_SECRET_KEY_BYTES,
  verifyMlDsa65,
} from "@traycer/protocol/crypto/ml-dsa65";
import {
  attestHybridDesktopIdentity,
  attestDesktopIdentity,
  browserDesktopIdentityFilePath,
  resetDesktopIdentityForTests,
} from "../browser-desktop-identity";
import { acceptKeyringlessKeystore } from "../browser-saved-logins";

/**
 * The desktop half of H09. Nothing here is stubbed below the keystore: the
 * signature is produced by the real `node:crypto` and verified the way the host
 * verifies it, through the contract's own canonical-bytes helper - a stub in
 * between would let the two sides drift and still pass.
 */
const userData = { path: "" };
const keystore = {
  encrypting: true,
  backend: "gnome_libsecret",
  plainText: false,
  encrypt: vi.fn((value: string) => Buffer.from(value, "utf8")),
  decrypt: vi.fn((blob: Buffer) => blob.toString("utf8")),
};

vi.mock("electron", () => ({
  app: { getPath: () => userData.path },
  safeStorage: {
    // As Electron on Linux: `basic_text` is available only once plain-text
    // encryption is switched on.
    isEncryptionAvailable: () =>
      keystore.backend === "basic_text"
        ? keystore.plainText
        : keystore.encrypting,
    setUsePlainTextEncryption: (on: boolean) => {
      keystore.plainText = on;
    },
    getSelectedStorageBackend: () => keystore.backend,
    // The real keystore is opaque; a reversible stand-in is enough, and the
    // test never asserts on its bytes - only that the private half stays here.
    encryptString: (value: string) => keystore.encrypt(value),
    decryptString: (blob: Buffer) => keystore.decrypt(blob),
  },
}));

vi.mock("../../../app/logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  describeLogError: (error: unknown) => String(error),
}));

/** Injects failures at the exclusive first-publication link boundary. */
const linkGate = {
  path: "",
  failNext: false,
  errorCode: "EIO",
  attempts: 0,
};

/** Fails one fsync of the classical identity to cover uncertain prior durability. */
const classicalSyncGate = { path: "", failNext: false, attempts: 0 };
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    link: async (...args: Parameters<typeof actual.link>) => {
      const target = String(args[1]);
      if (target === linkGate.path) {
        linkGate.attempts += 1;
        if (linkGate.failNext) {
          linkGate.failNext = false;
          const error = new Error(
            "simulated exclusive publication failure",
          ) as NodeJS.ErrnoException;
          error.code = linkGate.errorCode;
          throw error;
        }
      }
      return actual.link(...args);
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      if (String(args[0]) !== classicalSyncGate.path) return handle;
      return new Proxy(handle, {
        get(target, property) {
          if (property === "sync") {
            return async () => {
              classicalSyncGate.attempts += 1;
              if (classicalSyncGate.failNext) {
                classicalSyncGate.failNext = false;
                throw new Error("simulated classical identity sync failure");
              }
              return target.sync();
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
  };
});

const HOST_ID = "host-1";
const NONCE = Buffer.alloc(32, 7).toString("base64");

function hybridIdentityFilePath(): string {
  return join(
    dirname(browserDesktopIdentityFilePath()),
    "browser-desktop-hybrid-identity.json",
  );
}

function mlDsaBytes(value: string): Uint8Array {
  return Uint8Array.from(Buffer.from(value, "base64"));
}

describe("this installation's browser identity", () => {
  const platform = process.platform;

  beforeEach(async () => {
    userData.path = await mkdtemp(join(tmpdir(), "desktop-identity-"));
    keystore.encrypting = true;
    keystore.backend = "gnome_libsecret";
    keystore.plainText = false;
    keystore.encrypt.mockClear();
    keystore.decrypt.mockClear();
    linkGate.path = "";
    linkGate.failNext = false;
    linkGate.errorCode = "EIO";
    linkGate.attempts = 0;
    classicalSyncGate.path = "";
    classicalSyncGate.failNext = false;
    classicalSyncGate.attempts = 0;
    resetDesktopIdentityForTests();
  });

  afterEach(async () => {
    Object.defineProperty(process, "platform", { value: platform });
    await rm(userData.path, { recursive: true, force: true });
  });

  it("mints one identity, signs the host's canonical bytes with it, and reuses it", async () => {
    const first = await attestDesktopIdentity({
      hostId: HOST_ID,
      nonce: NONCE,
    });
    if (first === null) throw new Error("expected an attestation");

    // Verified exactly as the host verifies it.
    expect(
      cryptoVerify(
        null,
        canonicalDesktopIdentityAttestBytes({
          hostId: HOST_ID,
          nonce: NONCE,
          publicKey: first.publicKey,
        }),
        createPublicKey({
          key: Buffer.from(first.publicKey, "base64"),
          format: "der",
          type: "spki",
        }),
        Buffer.from(first.signature, "base64"),
      ),
    ).toBe(true);

    // A second challenge is answered by the SAME machine: a fresh key each
    // time would be refused by every host that had already enrolled this one.
    resetDesktopIdentityForTests();
    const second = await attestDesktopIdentity({
      hostId: HOST_ID,
      nonce: Buffer.alloc(32, 9).toString("base64"),
    });
    expect(second?.publicKey).toBe(first.publicKey);
    expect(second?.keystoreId).toBe(first.keystoreId);
    expect(second?.signature).not.toBe(first.signature);
  });

  it("mints ONE key when two hosts challenge in the same tick", async () => {
    // A co-located host and a relay host both challenge on attach. Memoising
    // only the settled record would let both find nothing, both mint, and the
    // second write win - leaving the two hosts holding different keys for one
    // machine, and the loser refusing this desktop over the relay for good.
    const [local, relay] = await Promise.all([
      attestDesktopIdentity({ hostId: HOST_ID, nonce: NONCE }),
      attestDesktopIdentity({ hostId: "host-2", nonce: NONCE }),
    ]);
    expect(local?.publicKey).toBeDefined();
    expect(relay?.publicKey).toBe(local?.publicKey);
    expect(relay?.keystoreId).toBe(local?.keystoreId);
    // And that one key is the one on disk.
    const stored: unknown = JSON.parse(
      await readFile(browserDesktopIdentityFilePath(), "utf8"),
    );
    expect((stored as { readonly publicKey: string }).publicKey).toBe(
      local?.publicKey,
    );
  });

  it("signs the challenge it was given, not some other host's", async () => {
    const attestation = await attestDesktopIdentity({
      hostId: HOST_ID,
      nonce: NONCE,
    });
    if (attestation === null) throw new Error("expected an attestation");
    const key = createPublicKey({
      key: Buffer.from(attestation.publicKey, "base64"),
      format: "der",
      type: "spki",
    });
    for (const forged of [
      { hostId: "host-elsewhere", nonce: NONCE },
      { hostId: HOST_ID, nonce: Buffer.alloc(32, 1).toString("base64") },
    ]) {
      expect(
        cryptoVerify(
          null,
          canonicalDesktopIdentityAttestBytes({
            ...forged,
            publicKey: attestation.publicKey,
          }),
          key,
          Buffer.from(attestation.signature, "base64"),
        ),
      ).toBe(false);
    }
  });

  it("V-9: is jarEligible on an encrypting keystore, with the private half wrapped by safeStorage", async () => {
    const attestation = await attestDesktopIdentity({
      hostId: HOST_ID,
      nonce: NONCE,
    });
    if (attestation === null) throw new Error("expected an attestation");

    expect(attestation.jarEligible).toBe(true);
    expect(keystore.encrypt).toHaveBeenCalled();
  });

  it("is jarEligible on a Linux desktop with no keyring, with the private half wrapped as Chrome keeps cookies there", async () => {
    // `basic_text` is a Linux-only backend.
    Object.defineProperty(process, "platform", { value: "linux" });
    keystore.backend = "basic_text";
    acceptKeyringlessKeystore();

    const attestation = await attestDesktopIdentity({
      hostId: HOST_ID,
      nonce: NONCE,
    });
    if (attestation === null) throw new Error("expected an attestation");
    expect(attestation.jarEligible).toBe(true);
    expect(keystore.encrypt).toHaveBeenCalled();

    // Durable across a restart: the same key comes back, still eligible.
    resetDesktopIdentityForTests();
    const second = await attestDesktopIdentity({
      hostId: HOST_ID,
      nonce: Buffer.alloc(32, 9).toString("base64"),
    });
    expect(second?.publicKey).toBe(attestation.publicKey);
    expect(second?.jarEligible).toBe(true);
  });

  it("V-9: still attests on a machine with no keystore at all, with jarEligible: false and no wrap call", async () => {
    // Tying placement to the wrapped key would refuse such a machine a native
    // tab entirely, so it must still mint and attest - just never claim
    // eligibility for the encrypted jar slice.
    keystore.encrypting = false;
    const attestation = await attestDesktopIdentity({
      hostId: HOST_ID,
      nonce: NONCE,
    });
    if (attestation === null) throw new Error("expected an attestation");

    expect(attestation.jarEligible).toBe(false);
    expect(keystore.encrypt).not.toHaveBeenCalled();
    // Still a valid signature over the same canonical bytes as the
    // encrypting case - the downgrade is only in `jarEligible`.
    expect(
      cryptoVerify(
        null,
        canonicalDesktopIdentityAttestBytes({
          hostId: HOST_ID,
          nonce: NONCE,
          publicKey: attestation.publicKey,
        }),
        createPublicKey({
          key: Buffer.from(attestation.publicKey, "base64"),
          format: "der",
          type: "spki",
        }),
        Buffer.from(attestation.signature, "base64"),
      ),
    ).toBe(true);
  });

  it("becomes jarEligible once a keyring-less keystore is accepted, keeping the identity it minted in the clear before", async () => {
    // `basic_text` is a Linux-only backend.
    Object.defineProperty(process, "platform", { value: "linux" });
    keystore.backend = "basic_text";
    const before = await attestDesktopIdentity({
      hostId: HOST_ID,
      nonce: NONCE,
    });
    if (before === null) throw new Error("expected an attestation");
    expect(before.jarEligible).toBe(false);

    // The update's first start.
    acceptKeyringlessKeystore();
    resetDesktopIdentityForTests();
    const after = await attestDesktopIdentity({
      hostId: HOST_ID,
      nonce: Buffer.alloc(32, 9).toString("base64"),
    });

    expect(after?.publicKey).toBe(before.publicKey);
    expect(after?.jarEligible).toBe(true);
  });

  it("clears the mint memo when exclusive publication fails, so recovery can retry", async () => {
    // resetDesktopIdentityForTests() is teardown-only and must not be used
    // here to paper over the rejection - the pin is that the module clears
    // its OWN memo when the mint's write rejects.
    linkGate.path = browserDesktopIdentityFilePath();
    linkGate.failNext = true;

    await expect(
      attestDesktopIdentity({ hostId: HOST_ID, nonce: NONCE }),
    ).rejects.toThrow();
    expect(linkGate.attempts).toBe(1);

    // The next exclusive publication succeeds; a cached rejection would keep
    // refusing forever.
    const attestation = await attestDesktopIdentity({
      hostId: HOST_ID,
      nonce: NONCE,
    });
    expect(attestation).not.toBeNull();
    expect(linkGate.attempts).toBe(2);
  });

  it.each(["legacy", "hybrid"] as const)(
    "uses durable fallback publication when exclusive link is unsupported for %s identity creation",
    async (identityKind) => {
      if (identityKind === "hybrid") {
        const classical = await attestDesktopIdentity({
          hostId: HOST_ID,
          nonce: NONCE,
        });
        if (classical === null) throw new Error("expected classical identity");
        linkGate.path = hybridIdentityFilePath();
      } else {
        linkGate.path = browserDesktopIdentityFilePath();
      }
      linkGate.errorCode = "ENOTSUP";
      linkGate.failNext = true;

      const attestation =
        identityKind === "legacy"
          ? await attestDesktopIdentity({ hostId: HOST_ID, nonce: NONCE })
          : await attestHybridDesktopIdentity({
              hostId: HOST_ID,
              nonce: NONCE,
            });

      expect(attestation).not.toBeNull();
      expect(linkGate.attempts).toBe(1);
      await expect(
        readFile(
          identityKind === "legacy"
            ? browserDesktopIdentityFilePath()
            : hybridIdentityFilePath(),
          "utf8",
        ),
      ).resolves.toBeTruthy();
    },
  );

  it("does not use the compatibility fallback for unrelated exclusive-link errors", async () => {
    linkGate.path = browserDesktopIdentityFilePath();
    linkGate.errorCode = "EACCES";
    linkGate.failNext = true;

    await expect(
      attestDesktopIdentity({ hostId: HOST_ID, nonce: NONCE }),
    ).rejects.toMatchObject({ code: "EACCES" });
    expect(linkGate.attempts).toBe(1);
    await expect(
      readFile(browserDesktopIdentityFilePath(), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });

    expect(
      await attestDesktopIdentity({
        hostId: HOST_ID,
        nonce: Buffer.alloc(32, 8).toString("base64"),
      }),
    ).not.toBeNull();
    expect(linkGate.attempts).toBe(2);
  });

  it.each(["dangling symlink", "directory"] as const)(
    "does not mistake a %s at the classical identity path for absence",
    async (entryKind) => {
      const path = browserDesktopIdentityFilePath();
      if (entryKind === "dangling symlink") {
        await symlink(join(userData.path, "missing-target"), path);
      } else {
        await mkdir(path);
      }

      expect(
        await attestDesktopIdentity({ hostId: HOST_ID, nonce: NONCE }),
      ).toBeNull();
      expect((await lstat(path)).isSymbolicLink()).toBe(
        entryKind === "dangling symlink",
      );
      if (entryKind === "directory")
        expect((await lstat(path)).isDirectory()).toBe(true);
    },
  );

  it.skipIf(process.platform === "win32")(
    "refuses a FIFO at the classical identity path without blocking or replacing it",
    async () => {
      const path = browserDesktopIdentityFilePath();
      execFileSync("mkfifo", [path]);

      expect(
        await attestDesktopIdentity({ hostId: HOST_ID, nonce: NONCE }),
      ).toBeNull();
      expect((await lstat(path)).isFIFO()).toBe(true);
    },
  );

  it.skipIf(process.platform === "win32")(
    "refuses a FIFO hybrid sidecar without blocking or replacing it",
    async () => {
      const classical = await attestDesktopIdentity({
        hostId: HOST_ID,
        nonce: NONCE,
      });
      if (classical === null) throw new Error("expected classical identity");
      const path = hybridIdentityFilePath();
      execFileSync("mkfifo", [path]);

      expect(
        await attestHybridDesktopIdentity({
          hostId: HOST_ID,
          nonce: Buffer.alloc(32, 8).toString("base64"),
        }),
      ).toBeNull();
      expect((await lstat(path)).isFIFO()).toBe(true);
    },
  );

  it.skipIf(process.platform === "win32")(
    "can reattest from existing POSIX read-only classical and hybrid records",
    async () => {
      const first = await attestHybridDesktopIdentity({
        hostId: HOST_ID,
        nonce: NONCE,
      });
      if (first === null) throw new Error("expected a hybrid attestation");
      await chmod(browserDesktopIdentityFilePath(), 0o400);
      await chmod(hybridIdentityFilePath(), 0o400);
      resetDesktopIdentityForTests();

      const reread = await attestHybridDesktopIdentity({
        hostId: HOST_ID,
        nonce: Buffer.alloc(32, 10).toString("base64"),
      });
      expect(reread?.publicKey).toBe(first.publicKey);
      expect(reread?.mlDsaPublicKey).toBe(first.mlDsaPublicKey);
    },
  );

  it("keeps the private half wrapped, and never puts it in the attestation", async () => {
    const attestation = await attestDesktopIdentity({
      hostId: HOST_ID,
      nonce: NONCE,
    });
    if (attestation === null) throw new Error("expected an attestation");
    const record: unknown = JSON.parse(
      await readFile(browserDesktopIdentityFilePath(), "utf8"),
    );
    const stored = record as { readonly wrappedPrivateKey: string };
    expect(stored.wrappedPrivateKey.length).toBeGreaterThan(0);
    // The wire shape carries four fields, and the wrapped key is not one of
    // them - nor is the PKCS8 the wrap opens.
    expect(Object.keys(attestation).sort()).toEqual([
      "jarEligible",
      "keystoreId",
      "publicKey",
      "signature",
    ]);
    expect(JSON.stringify(attestation)).not.toContain(stored.wrappedPrivateKey);
  });

  it("persists one hybrid keypair across restarts and signs the same fresh transcript with both algorithms", async () => {
    const first = await attestHybridDesktopIdentity({
      hostId: HOST_ID,
      nonce: NONCE,
    });
    if (first === null) throw new Error("expected a hybrid attestation");

    const transcript = canonicalHybridDesktopIdentityAttestBytes({
      hostId: HOST_ID,
      nonce: NONCE,
      publicKey: first.publicKey,
      mlDsaPublicKey: first.mlDsaPublicKey,
    });
    expect(
      cryptoVerify(
        null,
        transcript,
        createPublicKey({
          key: Buffer.from(first.publicKey, "base64"),
          format: "der",
          type: "spki",
        }),
        Buffer.from(first.signature, "base64"),
      ),
    ).toBe(true);
    expect(
      verifyMlDsa65(
        mlDsaBytes(first.mlDsaSignature),
        transcript,
        mlDsaBytes(first.mlDsaPublicKey),
      ),
    ).toBe(true);

    const sidecarBeforeRestart = await readFile(
      hybridIdentityFilePath(),
      "utf8",
    );
    expect(sidecarBeforeRestart).toContain(first.publicKey);
    expect(sidecarBeforeRestart).toContain(first.mlDsaPublicKey);
    const mlDsaSecret = keystore.encrypt.mock.calls
      .map(([value]) => value)
      .find(
        (value) =>
          Buffer.from(value, "base64").byteLength ===
          ML_DSA_65_SECRET_KEY_BYTES,
      );
    expect(mlDsaSecret).toBeDefined();
    expect(sidecarBeforeRestart).not.toContain(mlDsaSecret);
    expect(JSON.stringify(first)).not.toContain(mlDsaSecret);
    expect(Object.keys(first).sort()).toEqual([
      "jarEligible",
      "keystoreId",
      "mlDsaPublicKey",
      "mlDsaSignature",
      "publicKey",
      "signature",
    ]);

    resetDesktopIdentityForTests();
    const nextNonce = Buffer.alloc(32, 9).toString("base64");
    const afterRestart = await attestHybridDesktopIdentity({
      hostId: HOST_ID,
      nonce: nextNonce,
    });
    expect(afterRestart?.publicKey).toBe(first.publicKey);
    expect(afterRestart?.mlDsaPublicKey).toBe(first.mlDsaPublicKey);
    expect(afterRestart?.keystoreId).toBe(first.keystoreId);
    expect(afterRestart?.signature).not.toBe(first.signature);
    expect(afterRestart?.mlDsaSignature).not.toBe(first.mlDsaSignature);
  });

  it("retries a failed classical identity sync before producing a hybrid proof", async () => {
    const classical = await attestDesktopIdentity({
      hostId: HOST_ID,
      nonce: NONCE,
    });
    if (classical === null) throw new Error("expected a classical identity");

    classicalSyncGate.path = browserDesktopIdentityFilePath();
    classicalSyncGate.failNext = true;
    expect(
      await attestHybridDesktopIdentity({ hostId: HOST_ID, nonce: NONCE }),
    ).toBeNull();
    expect(classicalSyncGate.attempts).toBe(1);

    const retried = await attestHybridDesktopIdentity({
      hostId: HOST_ID,
      nonce: Buffer.alloc(32, 8).toString("base64"),
    });
    expect(retried).not.toBeNull();
    expect(classicalSyncGate.attempts).toBe(2);
  });

  it("fails closed on a corrupt hybrid sidecar instead of replacing an unreadable pin", async () => {
    const first = await attestHybridDesktopIdentity({
      hostId: HOST_ID,
      nonce: NONCE,
    });
    if (first === null) throw new Error("expected a hybrid attestation");
    const path = hybridIdentityFilePath();
    await writeFile(path, "{not-json", "utf8");
    resetDesktopIdentityForTests();

    const refused = await attestHybridDesktopIdentity({
      hostId: HOST_ID,
      nonce: Buffer.alloc(32, 9).toString("base64"),
    }).catch(() => null);

    expect(refused).toBeNull();
    expect(await readFile(path, "utf8")).toBe("{not-json");
  });

  it("fails closed when the existing hybrid sidecar is bound to a different classical key", async () => {
    const first = await attestHybridDesktopIdentity({
      hostId: HOST_ID,
      nonce: NONCE,
    });
    if (first === null) throw new Error("expected a hybrid attestation");

    const path = hybridIdentityFilePath();
    const sidecar: unknown = JSON.parse(await readFile(path, "utf8"));
    if (typeof sidecar !== "object" || sidecar === null) {
      throw new Error("expected a hybrid identity record");
    }
    const differentPublicKey = generateKeyPairSync("ed25519")
      .publicKey.export({ format: "der", type: "spki" })
      .toString("base64");
    const mismatched = {
      ...(sidecar as Record<string, unknown>),
      classicalPublicKey: differentPublicKey,
    };
    await writeFile(path, JSON.stringify(mismatched), "utf8");
    const before = await readFile(path, "utf8");
    resetDesktopIdentityForTests();

    const refused = await attestHybridDesktopIdentity({
      hostId: HOST_ID,
      nonce: Buffer.alloc(32, 9).toString("base64"),
    }).catch(() => null);

    expect(refused).toBeNull();
    expect(await readFile(path, "utf8")).toBe(before);
  });

  it("does not publish a hybrid identity when the keystore cannot wrap its ML-DSA secret", async () => {
    const legacy = await attestDesktopIdentity({
      hostId: HOST_ID,
      nonce: NONCE,
    });
    if (legacy === null) throw new Error("expected the existing identity");

    keystore.encrypt.mockImplementationOnce(() => {
      throw new Error("simulated keystore failure");
    });
    const refused = await attestHybridDesktopIdentity({
      hostId: HOST_ID,
      nonce: NONCE,
    });
    expect(refused).toBeNull();
    await expect(
      readFile(hybridIdentityFilePath(), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });

    resetDesktopIdentityForTests();
    const retry = await attestHybridDesktopIdentity({
      hostId: HOST_ID,
      nonce: Buffer.alloc(32, 9).toString("base64"),
    });
    expect(retry?.publicKey).toBe(legacy.publicKey);
    expect(retry?.mlDsaPublicKey).toBeDefined();
  });
});
