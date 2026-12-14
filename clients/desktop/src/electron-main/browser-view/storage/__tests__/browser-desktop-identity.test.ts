import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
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
  generateMlDsa65KeyPair,
  ML_DSA_65_SECRET_KEY_BYTES,
  verifyMlDsa65,
} from "@traycer/protocol/crypto/ml-dsa65";
import {
  attestHybridDesktopIdentity,
  attestDesktopIdentity,
  browserDesktopHybridIdentityFilePath,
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
  /**
   * When a number, `isEncryptionAvailable` answers true that many more times
   * and false afterwards: a keystore that goes away between two reads.
   */
  availableReads: null as number | null,
  encrypt: vi.fn((value: string) => Buffer.from(value, "utf8")),
  decrypt: vi.fn((blob: Buffer) => blob.toString("utf8")),
};

vi.mock("electron", () => ({
  app: { getPath: () => userData.path },
  safeStorage: {
    // As Electron on Linux: `basic_text` is available only once plain-text
    // encryption is switched on.
    isEncryptionAvailable: () => {
      if (keystore.availableReads !== null) {
        if (keystore.availableReads <= 0) return false;
        keystore.availableReads -= 1;
        return true;
      }
      return keystore.backend === "basic_text"
        ? keystore.plainText
        : keystore.encrypting;
    },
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

/**
 * The exclusive first-publication link boundary: injects failures, and can
 * park every sidecar link until the test releases it, so a test decides which
 * contender publishes first.
 */
const linkGate = {
  path: "",
  hold: false,
  parked: [] as Array<{
    readonly target: string;
    readonly release: () => void;
  }>,
  failNext: false,
  errorCode: "EIO",
  attempts: 0,
};

/** Ordered observations of the link and of userData directory syncs. */
const events: string[] = [];

/** Fails one fsync of the userData directory, as an uncertain publication. */
const directorySyncGate = { failNext: false, attempts: 0 };

/** Opens of a hybrid sidecar, so a test can prove recovery adds no standing I/O. */
const hybridSidecarOpens = { count: 0 };
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    link: async (...args: Parameters<typeof actual.link>) => {
      const target = String(args[1]);
      if (linkGate.hold && !target.endsWith("browser-desktop-identity.json")) {
        await new Promise<void>((release) => {
          linkGate.parked.push({ target, release });
        });
      }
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
      try {
        await actual.link(...args);
        events.push("link-won");
      } catch (error) {
        if (
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          error.code === "EEXIST"
        )
          events.push("link-eexist");
        throw error;
      }
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      if (String(args[0]).includes("browser-desktop-hybrid-identity-"))
        hybridSidecarOpens.count += 1;
      const handle = await actual.open(...args);
      if (String(args[0]) !== userData.path) return handle;
      return new Proxy(handle, {
        get(target, property) {
          if (property === "sync") {
            return async () => {
              directorySyncGate.attempts += 1;
              events.push("dir-sync-start");
              if (directorySyncGate.failNext) {
                directorySyncGate.failNext = false;
                events.push("dir-sync-failed");
                throw new Error("simulated userData directory sync failure");
              }
              await target.sync();
              events.push("dir-sync-end");
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
  };
});

/**
 * Creating a symlink needs a privilege a non-elevated Windows account may
 * lack, so the dangling-symlink fixture is gated on a real attempt.
 */
const symlinkSupported = (() => {
  const dir = mkdtempSync(join(tmpdir(), "symlink-probe-"));
  try {
    symlinkSync("missing-target", join(dir, "link"));
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

const HOST_ID = "host-1";
const NONCE = Buffer.alloc(32, 7).toString("base64");

function hybridIdentityFilePath(classicalPublicKey: string): string {
  return browserDesktopHybridIdentityFilePath(classicalPublicKey);
}

/**
 * Every hybrid sidecar currently in userData, found by listing the directory:
 * the tests name no sidecar path, only "an identity file that is not the
 * classical one and not a temporary".
 */
async function hybridSidecarFiles(): Promise<string[]> {
  const classical = browserDesktopIdentityFilePath();
  return (await readdir(dirname(classical)))
    .filter((name) => name !== "browser-desktop-identity.json")
    .filter((name) => name.includes("hybrid") && !name.endsWith(".tmp"))
    .sort();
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
    keystore.availableReads = null;
    keystore.encrypt.mockClear();
    keystore.decrypt.mockClear();
    linkGate.path = "";
    linkGate.failNext = false;
    linkGate.errorCode = "EIO";
    linkGate.attempts = 0;
    linkGate.hold = false;
    linkGate.parked = [];
    events.length = 0;
    directorySyncGate.failNext = false;
    directorySyncGate.attempts = 0;
    hybridSidecarOpens.count = 0;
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

  it.each([
    ["legacy", "ENOTSUP"],
    ["hybrid", "ENOTSUP"],
    ["legacy", "EISDIR"],
    ["hybrid", "EISDIR"],
  ] as const)(
    "uses durable fallback publication when exclusive link is unsupported (%s, %s) for identity creation",
    async (identityKind, errorCode) => {
      let hybridPath = "";
      if (identityKind === "hybrid") {
        const classical = await attestDesktopIdentity({
          hostId: HOST_ID,
          nonce: NONCE,
        });
        if (classical === null) throw new Error("expected classical identity");
        hybridPath = hybridIdentityFilePath(classical.publicKey);
        linkGate.path = hybridPath;
      } else {
        linkGate.path = browserDesktopIdentityFilePath();
      }
      linkGate.errorCode = errorCode;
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
            : hybridPath,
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

  for (const entryKind of ["dangling symlink", "directory"] as const) {
    it.skipIf(entryKind === "dangling symlink" && !symlinkSupported)(
      `does not mistake a ${entryKind} at the classical identity path for absence`,
      async () => {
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
  }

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
      const path = hybridIdentityFilePath(classical.publicKey);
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
      await chmod(hybridIdentityFilePath(first.publicKey), 0o400);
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
      hybridIdentityFilePath(first.publicKey),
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

  // `syncDirectory` does nothing on Windows, so no sync can fail or be observed.
  it.skipIf(process.platform === "win32")(
    "gives no hybrid proof while the userData directory sync fails, then proves once it succeeds",
    async () => {
      const minted = await attestHybridDesktopIdentity({
        hostId: HOST_ID,
        nonce: NONCE,
      });
      if (minted === null) throw new Error("expected a hybrid attestation");
      resetDesktopIdentityForTests();
      directorySyncGate.attempts = 0;
      directorySyncGate.failNext = true;

      expect(
        await attestHybridDesktopIdentity({
          hostId: HOST_ID,
          nonce: Buffer.alloc(32, 8).toString("base64"),
        }),
      ).toBeNull();
      expect(directorySyncGate.attempts).toBe(1);

      const retried = await attestHybridDesktopIdentity({
        hostId: HOST_ID,
        nonce: Buffer.alloc(32, 9).toString("base64"),
      });
      expect(retried?.mlDsaPublicKey).toBe(minted.mlDsaPublicKey);
      expect(directorySyncGate.attempts).toBe(2);

      // A success is remembered: a later proof does not sync the directory again.
      await attestHybridDesktopIdentity({
        hostId: HOST_ID,
        nonce: Buffer.alloc(32, 10).toString("base64"),
      });
      expect(directorySyncGate.attempts).toBe(2);
    },
  );

  it.skipIf(process.platform === "win32")(
    "mints and proves a hybrid identity on top of a read-only classical record",
    async () => {
      const classical = await attestDesktopIdentity({
        hostId: HOST_ID,
        nonce: NONCE,
      });
      if (classical === null) throw new Error("expected a classical identity");
      await chmod(browserDesktopIdentityFilePath(), 0o400);
      resetDesktopIdentityForTests();

      const hybrid = await attestHybridDesktopIdentity({
        hostId: HOST_ID,
        nonce: Buffer.alloc(32, 8).toString("base64"),
      });

      expect(hybrid?.publicKey).toBe(classical.publicKey);
      expect(hybrid?.mlDsaPublicKey).toBeDefined();
      expect((await lstat(browserDesktopIdentityFilePath())).mode & 0o777).toBe(
        0o400,
      );
    },
  );

  describe("a hybrid sidecar that does not hold together", () => {
    async function mintSidecar(): Promise<{
      readonly classicalPublicKey: string;
      readonly mlDsaPublicKey: string;
      readonly path: string;
      readonly original: string;
      readonly record: Record<string, unknown>;
    }> {
      const first = await attestHybridDesktopIdentity({
        hostId: HOST_ID,
        nonce: NONCE,
      });
      if (first === null) throw new Error("expected a hybrid attestation");
      const path = hybridIdentityFilePath(first.publicKey);
      const original = await readFile(path, "utf8");
      const record: unknown = JSON.parse(original);
      if (typeof record !== "object" || record === null)
        throw new Error("expected a hybrid identity record");
      return {
        classicalPublicKey: first.publicKey,
        mlDsaPublicKey: first.mlDsaPublicKey,
        path,
        original,
        record: { ...record },
      };
    }

    it("refuses a sidecar with a different ML-DSA public key, then proves the restored original pair", async () => {
      const sidecar = await mintSidecar();
      const foreign = generateMlDsa65KeyPair();
      await writeFile(
        sidecar.path,
        JSON.stringify({
          ...sidecar.record,
          publicKey: Buffer.from(foreign.publicKey).toString("base64"),
        }),
        "utf8",
      );
      const mismatched = await readFile(sidecar.path, "utf8");
      resetDesktopIdentityForTests();

      expect(
        await attestHybridDesktopIdentity({
          hostId: HOST_ID,
          nonce: Buffer.alloc(32, 9).toString("base64"),
        }),
      ).toBeNull();
      expect(await readFile(sidecar.path, "utf8")).toBe(mismatched);
      expect(await hybridSidecarFiles()).toHaveLength(1);

      await writeFile(sidecar.path, sidecar.original, "utf8");
      resetDesktopIdentityForTests();
      const recovered = await attestHybridDesktopIdentity({
        hostId: HOST_ID,
        nonce: Buffer.alloc(32, 10).toString("base64"),
      });

      expect(recovered?.publicKey).toBe(sidecar.classicalPublicKey);
      expect(recovered?.mlDsaPublicKey).toBe(sidecar.mlDsaPublicKey);
    });

    it("refuses a sidecar named for one classical key but bound to another, leaves it in place, and proves again once it is right", async () => {
      const sidecar = await mintSidecar();
      const otherClassicalKey = generateKeyPairSync("ed25519")
        .publicKey.export({ format: "der", type: "spki" })
        .toString("base64");
      await writeFile(
        sidecar.path,
        JSON.stringify({
          ...sidecar.record,
          classicalPublicKey: otherClassicalKey,
        }),
        "utf8",
      );
      const mismatched = await readFile(sidecar.path, "utf8");
      resetDesktopIdentityForTests();

      expect(
        await attestHybridDesktopIdentity({
          hostId: HOST_ID,
          nonce: Buffer.alloc(32, 9).toString("base64"),
        }),
      ).toBeNull();
      expect(await readFile(sidecar.path, "utf8")).toBe(mismatched);
      expect(await hybridSidecarFiles()).toHaveLength(1);

      // The refusal is not remembered: once the file is whole again, the next
      // challenge in the same process proves with it, without a restart.
      await writeFile(sidecar.path, sidecar.original, "utf8");
      const recovered = await attestHybridDesktopIdentity({
        hostId: HOST_ID,
        nonce: Buffer.alloc(32, 10).toString("base64"),
      });
      expect(recovered?.mlDsaPublicKey).toBe(sidecar.mlDsaPublicKey);
    });

    it.each([
      [
        "a foreign ML-DSA public key",
        (record: Record<string, unknown>) => ({
          ...record,
          publicKey: Buffer.from(generateMlDsa65KeyPair().publicKey).toString(
            "base64",
          ),
        }),
        false,
      ],
      [
        "a wrapped secret that is not an ML-DSA key",
        (record: Record<string, unknown>) => ({
          ...record,
          wrappedPrivateKey: Buffer.from("not-a-secret-key").toString("base64"),
        }),
        false,
      ],
      [
        "a wrapped secret the keystore cannot unwrap",
        (record: Record<string, unknown>) => ({
          ...record,
          wrappedPrivateKey: Buffer.from("unwrap-fails").toString("base64"),
        }),
        true,
      ],
    ] as const)(
      "fails closed on %s, then proves again in the same process once the original sidecar returns",
      async (_name, damage, unwrapThrows) => {
        const sidecar = await mintSidecar();
        const unwrap = (blob: Buffer): string => {
          if (unwrapThrows && blob.toString("utf8") === "unwrap-fails")
            throw new Error("simulated unwrap failure");
          return blob.toString("utf8");
        };
        keystore.decrypt.mockImplementation(unwrap);
        try {
          await writeFile(
            sidecar.path,
            JSON.stringify(damage(sidecar.record)),
            "utf8",
          );
          const damaged = await readFile(sidecar.path, "utf8");
          resetDesktopIdentityForTests();

          for (const fill of [9, 10]) {
            expect(
              await attestHybridDesktopIdentity({
                hostId: HOST_ID,
                nonce: Buffer.alloc(32, fill).toString("base64"),
              }),
            ).toBeNull();
          }
          expect(await readFile(sidecar.path, "utf8")).toBe(damaged);
          expect(await hybridSidecarFiles()).toHaveLength(1);

          // No reset: the damaged record must not stay cached.
          await writeFile(sidecar.path, sidecar.original, "utf8");
          const nonce = Buffer.alloc(32, 11).toString("base64");
          const recovered = await attestHybridDesktopIdentity({
            hostId: HOST_ID,
            nonce,
          });

          expect(recovered?.publicKey).toBe(sidecar.classicalPublicKey);
          expect(recovered?.mlDsaPublicKey).toBe(sidecar.mlDsaPublicKey);
          if (recovered === null) throw new Error("expected recovery");
          expect(
            verifyMlDsa65(
              mlDsaBytes(recovered.mlDsaSignature),
              canonicalHybridDesktopIdentityAttestBytes({
                hostId: HOST_ID,
                nonce,
                publicKey: recovered.publicKey,
                mlDsaPublicKey: recovered.mlDsaPublicKey,
              }),
              mlDsaBytes(recovered.mlDsaPublicKey),
            ),
          ).toBe(true);

          const opensAfterRecovery = hybridSidecarOpens.count;
          expect(
            await attestHybridDesktopIdentity({
              hostId: HOST_ID,
              nonce: Buffer.alloc(32, 12).toString("base64"),
            }),
          ).not.toBeNull();
          expect(hybridSidecarOpens.count).toBe(opensAfterRecovery);
        } finally {
          keystore.decrypt.mockImplementation((blob: Buffer) =>
            blob.toString("utf8"),
          );
        }
      },
    );

    // `syncDirectory` does nothing on Windows, so no sync can fail or be counted.
    it.skipIf(process.platform === "win32")(
      "syncs the directory again for a replacement pair after a mismatched pair synced and failed verification",
      async () => {
        const sidecar = await mintSidecar();
        await writeFile(
          sidecar.path,
          JSON.stringify({
            ...sidecar.record,
            publicKey: Buffer.from(generateMlDsa65KeyPair().publicKey).toString(
              "base64",
            ),
          }),
          "utf8",
        );
        resetDesktopIdentityForTests();
        const beforeMismatch = directorySyncGate.attempts;

        // The mismatched pair is schema-valid, so it is synced before it fails.
        expect(
          await attestHybridDesktopIdentity({
            hostId: HOST_ID,
            nonce: Buffer.alloc(32, 9).toString("base64"),
          }),
        ).toBeNull();
        expect(directorySyncGate.attempts).toBe(beforeMismatch + 1);

        // No reset: the valid replacement needs a sync of its own, and a failed
        // one withholds the proof.
        await writeFile(sidecar.path, sidecar.original, "utf8");
        directorySyncGate.failNext = true;
        expect(
          await attestHybridDesktopIdentity({
            hostId: HOST_ID,
            nonce: Buffer.alloc(32, 10).toString("base64"),
          }),
        ).toBeNull();
        expect(directorySyncGate.attempts).toBe(beforeMismatch + 2);

        const recovered = await attestHybridDesktopIdentity({
          hostId: HOST_ID,
          nonce: Buffer.alloc(32, 11).toString("base64"),
        });
        expect(recovered?.mlDsaPublicKey).toBe(sidecar.mlDsaPublicKey);
        expect(directorySyncGate.attempts).toBe(beforeMismatch + 3);
      },
    );
  });

  it("fails closed on a corrupt hybrid sidecar instead of replacing an unreadable pin", async () => {
    const first = await attestHybridDesktopIdentity({
      hostId: HOST_ID,
      nonce: NONCE,
    });
    if (first === null) throw new Error("expected a hybrid attestation");
    const path = hybridIdentityFilePath(first.publicKey);
    await writeFile(path, "{not-json", "utf8");
    resetDesktopIdentityForTests();

    const refused = await attestHybridDesktopIdentity({
      hostId: HOST_ID,
      nonce: Buffer.alloc(32, 9).toString("base64"),
    }).catch(() => null);

    expect(refused).toBeNull();
    expect(await readFile(path, "utf8")).toBe("{not-json");
  });

  it("re-mints a classical key lost with its record, and attests with a fresh hybrid identity bound to the new key", async () => {
    const first = await attestHybridDesktopIdentity({
      hostId: HOST_ID,
      nonce: NONCE,
    });
    if (first === null) throw new Error("expected a hybrid attestation");
    const orphanPath = hybridIdentityFilePath(first.publicKey);
    const orphanContents = await readFile(orphanPath, "utf8");
    await rm(browserDesktopIdentityFilePath());
    resetDesktopIdentityForTests();

    const nonce = Buffer.alloc(32, 9).toString("base64");
    const reminted = await attestHybridDesktopIdentity({
      hostId: HOST_ID,
      nonce,
    });
    if (reminted === null) throw new Error("expected a hybrid attestation");

    // A new classical key means a new hybrid key: nothing of the old pair
    // carries over, and the new pair signs a transcript naming the new keys.
    expect(reminted.publicKey).not.toBe(first.publicKey);
    expect(reminted.mlDsaPublicKey).not.toBe(first.mlDsaPublicKey);
    const transcript = canonicalHybridDesktopIdentityAttestBytes({
      hostId: HOST_ID,
      nonce,
      publicKey: reminted.publicKey,
      mlDsaPublicKey: reminted.mlDsaPublicKey,
    });
    expect(
      cryptoVerify(
        null,
        transcript,
        createPublicKey({
          key: Buffer.from(reminted.publicKey, "base64"),
          format: "der",
          type: "spki",
        }),
        Buffer.from(reminted.signature, "base64"),
      ),
    ).toBe(true);
    expect(
      verifyMlDsa65(
        mlDsaBytes(reminted.mlDsaSignature),
        transcript,
        mlDsaBytes(reminted.mlDsaPublicKey),
      ),
    ).toBe(true);

    // The orphan is neither read as the new key's pin nor deleted, and the
    // new pair lives in its own file.
    expect(await readFile(orphanPath, "utf8")).toBe(orphanContents);
    const newPath = hybridIdentityFilePath(reminted.publicKey);
    expect(newPath).not.toBe(orphanPath);
    expect(await readFile(newPath, "utf8")).toContain(reminted.mlDsaPublicKey);
    expect(await hybridSidecarFiles()).toHaveLength(2);

    // And the new pair is the one that persists across a restart.
    resetDesktopIdentityForTests();
    const restarted = await attestHybridDesktopIdentity({
      hostId: HOST_ID,
      nonce: Buffer.alloc(32, 3).toString("base64"),
    });
    expect(restarted?.publicKey).toBe(reminted.publicKey);
    expect(restarted?.mlDsaPublicKey).toBe(reminted.mlDsaPublicKey);
  });

  it("mints ONE hybrid key when two hosts challenge in the same tick", async () => {
    const [local, relay] = await Promise.all([
      attestHybridDesktopIdentity({ hostId: HOST_ID, nonce: NONCE }),
      attestHybridDesktopIdentity({ hostId: "host-2", nonce: NONCE }),
    ]);
    if (local === null || relay === null)
      throw new Error("expected two hybrid attestations");
    expect(relay.mlDsaPublicKey).toBe(local.mlDsaPublicKey);
    expect(relay.publicKey).toBe(local.publicKey);
    expect(await hybridSidecarFiles()).toHaveLength(1);
  });

  // `syncDirectory` does nothing on Windows, so no sync can fail or be observed.
  it.skipIf(process.platform === "win32")(
    "makes the contender that loses the exclusive publication load the winner's key, proving only after a directory sync has completed",
    async () => {
      const classical = await attestDesktopIdentity({
        hostId: HOST_ID,
        nonce: NONCE,
      });
      if (classical === null) throw new Error("expected a classical identity");
      events.length = 0;
      linkGate.hold = true;

      // Each contender gets its own memo, as two processes have, once the first
      // is known to have reached exclusive publication.
      const winnerRun = attestHybridDesktopIdentity({
        hostId: HOST_ID,
        nonce: NONCE,
      });
      await vi.waitFor(() => expect(linkGate.parked).toHaveLength(1));
      resetDesktopIdentityForTests();
      const loserRun = attestHybridDesktopIdentity({
        hostId: "host-2",
        nonce: NONCE,
      });
      await vi.waitFor(() => expect(linkGate.parked).toHaveLength(2));

      linkGate.parked[0].release();
      const winner = await winnerRun;
      linkGate.parked[1].release();
      const loser = await loserRun;
      events.push("loser-settled");
      if (winner === null || loser === null)
        throw new Error("expected both contenders to attest");

      // The loser lost the link to the winner's file, and a directory sync
      // that began after that publication had completed before its proof was
      // returned. This process shares one success memo, so the loser need not
      // start a second sync; the two-process test covers a loser with its own.
      const won = events.indexOf("link-won");
      const lost = events.indexOf("link-eexist");
      expect(won).toBeGreaterThanOrEqual(0);
      expect(lost).toBeGreaterThan(won);
      const synced = events.indexOf("dir-sync-end", won);
      expect(synced).toBeGreaterThan(won);
      expect(synced).toBeLessThan(events.indexOf("loser-settled"));

      expect(loser.mlDsaPublicKey).toBe(winner.mlDsaPublicKey);
      expect(await hybridSidecarFiles()).toHaveLength(1);
      expect(
        (await readdir(userData.path)).filter((name) => name.endsWith(".tmp")),
      ).toEqual([]);
      for (const [attestation, hostId] of [
        [winner, HOST_ID],
        [loser, "host-2"],
      ] as const) {
        expect(
          verifyMlDsa65(
            mlDsaBytes(attestation.mlDsaSignature),
            canonicalHybridDesktopIdentityAttestBytes({
              hostId,
              nonce: NONCE,
              publicKey: attestation.publicKey,
              mlDsaPublicKey: attestation.mlDsaPublicKey,
            }),
            mlDsaBytes(attestation.mlDsaPublicKey),
          ),
        ).toBe(true);
      }
    },
  );

  describe("a keystore-wrapped classical identity", () => {
    async function mintWrappedClassical(): Promise<string> {
      const classical = await attestDesktopIdentity({
        hostId: HOST_ID,
        nonce: NONCE,
      });
      if (classical === null) throw new Error("expected a classical identity");
      expect(
        await readFile(browserDesktopIdentityFilePath(), "utf8"),
      ).toContain('"encrypted": true');
      return classical.publicKey;
    }

    function restoreDecrypt(): void {
      keystore.decrypt.mockImplementation((blob: Buffer) =>
        blob.toString("utf8"),
      );
    }

    it.each([
      "the keystore is unavailable",
      "its key cannot be unwrapped",
    ] as const)(
      "gives no hybrid proof and writes no sidecar when %s, then mints a wrapped sidecar once the keystore is back",
      async (outage) => {
        const classicalPublicKey = await mintWrappedClassical();
        resetDesktopIdentityForTests();
        if (outage === "the keystore is unavailable")
          keystore.encrypting = false;
        else
          keystore.decrypt.mockImplementation(() => {
            throw new Error("simulated keystore failure");
          });

        try {
          expect(
            await attestHybridDesktopIdentity({
              hostId: HOST_ID,
              nonce: NONCE,
            }),
          ).toBeNull();
        } finally {
          keystore.encrypting = true;
          restoreDecrypt();
        }
        // Not even a cleartext secret was left behind for a later launch.
        expect(await readdir(userData.path)).toEqual([
          "browser-desktop-identity.json",
        ]);

        // The next launch, with the keystore back.
        resetDesktopIdentityForTests();
        const attestation = await attestHybridDesktopIdentity({
          hostId: HOST_ID,
          nonce: Buffer.alloc(32, 9).toString("base64"),
        });
        expect(attestation?.publicKey).toBe(classicalPublicKey);
        const record: unknown = JSON.parse(
          await readFile(hybridIdentityFilePath(classicalPublicKey), "utf8"),
        );
        expect(record).toMatchObject({ encrypted: true });
        expect(
          keystore.encrypt.mock.calls.some(
            ([value]) =>
              Buffer.from(value, "base64").byteLength ===
              ML_DSA_65_SECRET_KEY_BYTES,
          ),
        ).toBe(true);
      },
    );

    it("ignores an existing cleartext sidecar for it: no proof is made with that key and the file is not rewritten", async () => {
      const classicalPublicKey = await mintWrappedClassical();
      const pair = generateMlDsa65KeyPair();
      const path = hybridIdentityFilePath(classicalPublicKey);
      await writeFile(
        path,
        JSON.stringify({
          version: 1,
          classicalPublicKey,
          publicKey: Buffer.from(pair.publicKey).toString("base64"),
          wrappedPrivateKey: Buffer.from(pair.secretKey).toString("base64"),
          encrypted: false,
        }),
        "utf8",
      );
      const before = await readFile(path, "utf8");
      resetDesktopIdentityForTests();

      expect(
        await attestHybridDesktopIdentity({
          hostId: HOST_ID,
          nonce: Buffer.alloc(32, 9).toString("base64"),
        }),
      ).toBeNull();
      expect(await readFile(path, "utf8")).toBe(before);
      expect(await hybridSidecarFiles()).toHaveLength(1);
    });
  });

  it("mints a hybrid identity with its secret in the clear and jarEligible: false on a machine with no keystore", async () => {
    keystore.encrypting = false;
    const attestation = await attestHybridDesktopIdentity({
      hostId: HOST_ID,
      nonce: NONCE,
    });
    if (attestation === null) throw new Error("expected a hybrid attestation");

    expect(attestation.jarEligible).toBe(false);
    expect(keystore.encrypt).not.toHaveBeenCalled();
    const record: unknown = JSON.parse(
      await readFile(hybridIdentityFilePath(attestation.publicKey), "utf8"),
    );
    expect(record).toMatchObject({ encrypted: false });
    expect(
      verifyMlDsa65(
        mlDsaBytes(attestation.mlDsaSignature),
        canonicalHybridDesktopIdentityAttestBytes({
          hostId: HOST_ID,
          nonce: NONCE,
          publicKey: attestation.publicKey,
          mlDsaPublicKey: attestation.mlDsaPublicKey,
        }),
        mlDsaBytes(attestation.mlDsaPublicKey),
      ),
    ).toBe(true);
  });

  it("wraps the hybrid secret of a wrapped classical key by the answer that admitted the mint, even if the keystore goes away right after", async () => {
    const classical = await attestDesktopIdentity({
      hostId: HOST_ID,
      nonce: NONCE,
    });
    if (classical === null) throw new Error("expected a classical identity");
    resetDesktopIdentityForTests();
    // The keystore answers once, then reports itself unavailable.
    keystore.availableReads = 1;

    const attestation = await attestHybridDesktopIdentity({
      hostId: HOST_ID,
      nonce: Buffer.alloc(32, 9).toString("base64"),
    });

    // The keystore answers true exactly once, to the guard that admits the
    // mint, and false afterwards. A mint that asked again for how to store the
    // secret would see false and write it in the clear; one that acts on the
    // answer it already has wraps it. Nothing else reads availability before
    // the mint, so a failure here means the guard did not get the true answer.
    if (attestation === null) throw new Error("expected a hybrid attestation");
    expect(attestation.publicKey).toBe(classical.publicKey);
    const record: unknown = JSON.parse(
      await readFile(hybridIdentityFilePath(classical.publicKey), "utf8"),
    );
    expect(record).toMatchObject({ encrypted: true });
    expect(
      keystore.encrypt.mock.calls.some(
        ([value]) =>
          Buffer.from(value, "base64").byteLength ===
          ML_DSA_65_SECRET_KEY_BYTES,
      ),
    ).toBe(true);
    expect(await hybridSidecarFiles()).toHaveLength(1);
  });

  it("wraps a hybrid secret minted once the keystore is available, on top of a classical key that was minted without one", async () => {
    keystore.encrypting = false;
    const classical = await attestDesktopIdentity({
      hostId: HOST_ID,
      nonce: NONCE,
    });
    if (classical === null) throw new Error("expected a classical identity");
    const classicalBefore = await readFile(
      browserDesktopIdentityFilePath(),
      "utf8",
    );
    expect(JSON.parse(classicalBefore)).toMatchObject({ encrypted: false });

    // A later launch, with the keystore now there.
    keystore.encrypting = true;
    resetDesktopIdentityForTests();
    const nonce = Buffer.alloc(32, 9).toString("base64");
    const attestation = await attestHybridDesktopIdentity({
      hostId: HOST_ID,
      nonce,
    });
    if (attestation === null) throw new Error("expected a hybrid attestation");

    expect(attestation.publicKey).toBe(classical.publicKey);
    expect(attestation.jarEligible).toBe(true);
    const sidecar: unknown = JSON.parse(
      await readFile(hybridIdentityFilePath(classical.publicKey), "utf8"),
    );
    expect(sidecar).toMatchObject({ encrypted: true });
    expect(
      keystore.encrypt.mock.calls.some(
        ([value]) =>
          Buffer.from(value, "base64").byteLength ===
          ML_DSA_65_SECRET_KEY_BYTES,
      ),
    ).toBe(true);
    // The classical record is left exactly as it was minted.
    expect(await readFile(browserDesktopIdentityFilePath(), "utf8")).toBe(
      classicalBefore,
    );

    const transcript = canonicalHybridDesktopIdentityAttestBytes({
      hostId: HOST_ID,
      nonce,
      publicKey: attestation.publicKey,
      mlDsaPublicKey: attestation.mlDsaPublicKey,
    });
    expect(
      cryptoVerify(
        null,
        transcript,
        createPublicKey({
          key: Buffer.from(attestation.publicKey, "base64"),
          format: "der",
          type: "spki",
        }),
        Buffer.from(attestation.signature, "base64"),
      ),
    ).toBe(true);
    expect(
      verifyMlDsa65(
        mlDsaBytes(attestation.mlDsaSignature),
        transcript,
        mlDsaBytes(attestation.mlDsaPublicKey),
      ),
    ).toBe(true);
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
      readFile(hybridIdentityFilePath(legacy.publicKey), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });

    // No memo reset: the failed wrap must not leave a refusal behind.
    const retry = await attestHybridDesktopIdentity({
      hostId: HOST_ID,
      nonce: Buffer.alloc(32, 9).toString("base64"),
    });
    expect(retry?.publicKey).toBe(legacy.publicKey);
    expect(retry?.mlDsaPublicKey).toBeDefined();
  });
});
