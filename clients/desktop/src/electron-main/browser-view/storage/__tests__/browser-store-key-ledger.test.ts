import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acceptKeyringlessKeystore,
  initBrowserSavedLogins,
  unwrapStoreKey,
  wrapStoreKey,
} from "../browser-saved-logins";
import {
  flushBrowserStoreKeyLedgerForTests,
  resetBrowserStoreKeyLedgerForTests,
} from "../browser-store-key-ledger";

/**
 * A stand-in for `safeStorage` that is reversible without being secret, so the
 * tests can tell "this desktop refused" from "the keystore failed": every
 * refusal below must happen with `decryptString` never reaching the keystore
 * at all, which is the whole point of the ledger - the oracle is the CALL, not
 * its answer.
 */
const keystore = vi.hoisted(() => ({
  available: true,
  backend: "gnome_libsecret",
  plainText: false,
  encrypt: vi.fn((value: string) => Buffer.from(`sealed:${value}`)),
  decrypt: vi.fn((blob: Buffer) => {
    const text = blob.toString("utf8");
    if (!text.startsWith("sealed:")) throw new Error("not ours");
    return text.slice("sealed:".length);
  }),
}));

vi.mock("electron", () => ({
  app: { getPath: () => tmpdir() },
  safeStorage: {
    // As Electron on Linux: `basic_text` is available only once plain-text
    // encryption is switched on.
    isEncryptionAvailable: () =>
      keystore.backend === "basic_text"
        ? keystore.plainText
        : keystore.available,
    setUsePlainTextEncryption: (on: boolean) => {
      keystore.plainText = on;
    },
    getSelectedStorageBackend: () => keystore.backend,
    encryptString: (value: string) => keystore.encrypt(value),
    decryptString: (blob: Buffer) => keystore.decrypt(blob),
  },
}));

vi.mock("../../../app/logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  describeLogError: (error: unknown) => String(error),
}));

const USER_A = "user-a";
const USER_B = "user-b";
const HOST_A = "host-a";
const HOST_B = "host-b";
const RAW_KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString(
  "base64",
);

describe("desktop store-key custody", () => {
  let directory = "";

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "store-key-ledger-"));
    keystore.available = true;
    keystore.backend = "gnome_libsecret";
    keystore.plainText = false;
    keystore.encrypt.mockClear();
    keystore.decrypt.mockClear();
    await initBrowserSavedLogins(join(directory, "browser-saved-logins.json"));
  });

  afterEach(async () => {
    // Settled, not polled: the wrap deliberately does not await its own
    // durable write, so a temp file would otherwise still be landing here.
    await flushBrowserStoreKeyLedgerForTests();
    resetBrowserStoreKeyLedgerForTests();
    await rm(directory, { recursive: true, force: true });
  });

  it("unwraps a blob it wrapped", async () => {
    const wrapped = wrapStoreKey(RAW_KEY, USER_A, HOST_A);
    if (wrapped === null) throw new Error("expected a wrap");

    expect(unwrapStoreKey(wrapped, USER_A)).toBe(RAW_KEY);
  });

  it("refuses a blob it did not wrap, without asking the keystore", async () => {
    // The refused input is a blob this stand-in COULD open. A desktop that
    // decrypts whatever an attached host names is a padding oracle against its
    // own cookie database (OSCrypt is AES-CBC, fixed IV, no MAC), and a forged
    // blob that decrypted would install a host-chosen store key. So the pin is
    // that the keystore is never reached, not that the answer was null.
    const foreign = Buffer.from("sealed:someone-elses-key").toString("base64");

    expect(unwrapStoreKey(foreign, USER_A)).toBeNull();
    expect(keystore.decrypt).not.toHaveBeenCalled();
  });

  it("wraps on a Linux desktop with no keyring, as Chrome keeps cookies there, and unwraps it", async () => {
    const platform = process.platform;
    Object.defineProperty(process, "platform", { value: "linux" });
    keystore.backend = "basic_text";
    try {
      acceptKeyringlessKeystore();

      const wrapped = wrapStoreKey(RAW_KEY, USER_A, HOST_A);
      if (wrapped === null) throw new Error("expected a wrap");

      expect(unwrapStoreKey(wrapped, USER_A)).toBe(RAW_KEY);
    } finally {
      Object.defineProperty(process, "platform", { value: platform });
    }
  });

  it("refuses to wrap when this machine has no keystore at all", async () => {
    // `null` leaves the host sealed, which is the honest state for a machine
    // with nothing to keep the key under.
    keystore.available = false;

    expect(wrapStoreKey(RAW_KEY, USER_A, HOST_A)).toBeNull();
    expect(keystore.encrypt).not.toHaveBeenCalled();
  });

  it("keeps the ledger across a restart", async () => {
    const wrapped = wrapStoreKey(RAW_KEY, USER_A, HOST_A);
    if (wrapped === null) throw new Error("expected a wrap");
    await flushBrowserStoreKeyLedgerForTests();
    expect(
      await readFile(join(directory, "browser-store-key-ledger.json"), "utf8"),
    ).toContain("digests");

    // A fresh process: the durable ledger is the only thing that can still
    // recognise a blob this machine produced before the restart.
    resetBrowserStoreKeyLedgerForTests();
    await initBrowserSavedLogins(join(directory, "browser-saved-logins.json"));

    expect(unwrapStoreKey(wrapped, USER_A)).toBe(RAW_KEY);
  });

  it("bounds the ledger by (user, host) pair, not by blob count - another host's digest survives a busy host filling its own pair", async () => {
    // The cap is a file-size bound over PAIRS, not a shared FIFO over blobs:
    // one busy host wrapping 65 times for its own pair must not spend the
    // room of a DIFFERENT host's single digest - that was the old shared
    // 64-entry FIFO's bug (64 re-wraps from one host evicted every other
    // host).
    const otherHostBlob = wrapStoreKey(`${RAW_KEY}-other-host`, USER_A, HOST_B);
    if (otherHostBlob === null) throw new Error("expected a wrap");

    for (let index = 0; index < 65; index += 1) {
      const wrapped = wrapStoreKey(`${RAW_KEY}-${index}`, USER_A, HOST_A);
      if (wrapped === null) throw new Error("expected a wrap");
    }
    await flushBrowserStoreKeyLedgerForTests();

    expect(unwrapStoreKey(otherHostBlob, USER_A)).not.toBeNull();
  });

  it("replaces a pair's blob on re-wrap rather than appending - the old blob no longer unwraps", async () => {
    // Deliberate: a pair only ever holds its newest blob, because the host it
    // was minted for keeps only the newest too.
    const first = wrapStoreKey(RAW_KEY, USER_A, HOST_A);
    if (first === null) throw new Error("expected a wrap");
    const second = wrapStoreKey(`${RAW_KEY}-replacement`, USER_A, HOST_A);
    if (second === null) throw new Error("expected a wrap");
    await flushBrowserStoreKeyLedgerForTests();

    expect(unwrapStoreKey(first, USER_A)).toBeNull();
    expect(unwrapStoreKey(second, USER_A)).toBe(`${RAW_KEY}-replacement`);
  });

  it("refuses this machine's own blob when another account names it", async () => {
    // A store key is per USER. Without the account in the entry, one signed-in
    // account's host could name another account's blob and this machine would
    // open it - handing a slice of someone else's jar to a host that was never
    // given custody of it.
    const wrapped = wrapStoreKey(RAW_KEY, USER_A, HOST_A);
    if (wrapped === null) throw new Error("expected a wrap");
    keystore.decrypt.mockClear();

    expect(unwrapStoreKey(wrapped, USER_B)).toBeNull();
    expect(keystore.decrypt).not.toHaveBeenCalled();
    // ...and the rightful account is unaffected.
    expect(unwrapStoreKey(wrapped, USER_A)).toBe(RAW_KEY);
  });
});
