import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serializeCredentials } from "@traycer/protocol/config/credentials";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import type { BrowserForgetLedger } from "@traycer/protocol/host/browser/contracts";
import {
  keepLegacyBrowserForgetsIn,
  legacyForgetsForHost,
  recordLegacyForgetAck,
  retireLegacyBrowserJarOnce,
  selectLegacyForgetsAccount,
} from "../browser-legacy-jar";

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp/traycer-desktop-test" },
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, readFile: vi.fn(fs.readFile) };
});

let directory = "";
let paths = {
  markerPath: "",
  legacyLedgerPath: "",
  legacyForgetsPath: "",
  credentialsPath: "",
  accountCacheIdentityDirectory: "",
};

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "legacy-jar-"));
  paths = {
    markerPath: join(directory, "browser-legacy-jar-retired"),
    legacyLedgerPath: join(directory, "browser-forget-ledger.json"),
    legacyForgetsPath: join(directory, "browser-legacy-forgets.json"),
    credentialsPath: join(directory, "credentials.json"),
    accountCacheIdentityDirectory: join(directory, "identity"),
  };
});

afterEach(async () => {
  selectLegacyForgetsAccount(null);
  await rm(directory, { recursive: true, force: true });
});

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

/** The shared ledger: host-1 never acked example.com's forget. */
async function writeLegacyLedger(): Promise<void> {
  await writeFile(
    paths.legacyLedgerPath,
    JSON.stringify({
      revision: 2,
      clearedThrough: 2,
      forgetAll: null,
      domains: [{ domain: "example.com", forgottenAt: 10, revision: 2 }],
      ackedByHost: [{ hostId: "host-1", revision: 1 }],
      headlessOriginKeys: [],
    }),
  );
}

/** `userId` had signed in before the update: its account-cache identity is saved. */
async function savedIdentityOf(userId: string): Promise<void> {
  await mkdir(paths.accountCacheIdentityDirectory, { recursive: true });
  await writeFile(
    join(
      paths.accountCacheIdentityDirectory,
      `${credentialAccountHash(userId)}.json`,
    ),
    "{}",
  );
}

describe("retireLegacyBrowserJarOnce", () => {
  it("empties the shared jar and deletes its ledger on the first start only", async () => {
    await writeLegacyLedger();
    const clearLegacyJar = vi.fn(async () => undefined);
    const retirement = { ...paths, clearLegacyJar };
    await keepLegacyBrowserForgetsIn(paths);

    await expect(retireLegacyBrowserJarOnce(retirement)).resolves.toBe(true);
    expect(clearLegacyJar).toHaveBeenCalledTimes(1);
    expect(await exists(paths.legacyLedgerPath)).toBe(false);

    // A later start leaves whatever is there alone.
    await writeFile(paths.legacyLedgerPath, "{}");
    await expect(retireLegacyBrowserJarOnce(retirement)).resolves.toBe(false);
    expect(clearLegacyJar).toHaveBeenCalledTimes(1);
    expect(await exists(paths.legacyLedgerPath)).toBe(true);
  });

  it("preserves pending forgets across a failed clear and a failed read on restart", async () => {
    await writeLegacyLedger();
    await savedIdentityOf("user-a");
    const clearLegacyJar = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("clear failed"))
      .mockResolvedValue(undefined);
    const retirement = { ...paths, clearLegacyJar };
    await keepLegacyBrowserForgetsIn(paths);

    await expect(retireLegacyBrowserJarOnce(retirement)).rejects.toThrow(
      "clear failed",
    );
    expect(await exists(paths.legacyLedgerPath)).toBe(true);

    vi.mocked(readFile).mockRejectedValueOnce(
      Object.assign(new Error("read failed"), { code: "EIO" }),
    );
    await expect(keepLegacyBrowserForgetsIn(paths)).rejects.toMatchObject({
      code: "EIO",
    });

    await keepLegacyBrowserForgetsIn(paths);
    await expect(retireLegacyBrowserJarOnce(retirement)).resolves.toBe(true);
    expect(clearLegacyJar).toHaveBeenCalledTimes(2);
    expect(await exists(paths.legacyLedgerPath)).toBe(false);
    await keepLegacyBrowserForgetsIn(paths);
    selectLegacyForgetsAccount("user-a");
    expect(legacyForgetsForHost("host-1")?.domains).toEqual([
      { domain: "example.com", forgottenAt: 10 },
    ]);
  });

  it("retires the shared jar when the kept forgets file is truncated", async () => {
    await writeLegacyLedger();
    await writeFile(paths.legacyForgetsPath, '{"accounts":[');
    const clearLegacyJar = vi.fn(async () => undefined);

    await keepLegacyBrowserForgetsIn(paths);
    await retireLegacyBrowserJarOnce({ ...paths, clearLegacyJar });

    expect(clearLegacyJar).toHaveBeenCalledTimes(1);
    expect(await exists(paths.markerPath)).toBe(true);
    expect(await exists(paths.legacyForgetsPath)).toBe(false);
  });

  it("refuses to retire anything until each home's unacked forgets are kept", async () => {
    await writeLegacyLedger();
    const clearLegacyJar = vi.fn(async () => undefined);

    await expect(
      retireLegacyBrowserJarOnce({ ...paths, clearLegacyJar }),
    ).rejects.toThrow();
    expect(clearLegacyJar).not.toHaveBeenCalled();
    expect(await exists(paths.legacyLedgerPath)).toBe(true);
    expect(await exists(paths.markerPath)).toBe(false);
  });

  it("keeps only the marker when nothing is owed", async () => {
    // A shared ledger with forgets, but no account this desktop can show
    // browsed on that jar.
    await writeLegacyLedger();
    await keepLegacyBrowserForgetsIn(paths);

    await retireLegacyBrowserJarOnce({
      ...paths,
      clearLegacyJar: () => Promise.resolve(),
    });

    expect(await exists(paths.markerPath)).toBe(true);
    expect(await exists(paths.legacyForgetsPath)).toBe(false);
  });
});

describe("keepLegacyBrowserForgetsIn", () => {
  it("owes only the accounts it can show used the shared jar, and keeps no account id", async () => {
    await writeLegacyLedger();
    await writeFile(
      paths.credentialsPath,
      serializeCredentials({
        token: "token-a",
        refreshToken: "refresh-a",
        savedAt: "2026-12-09T00:00:00.000Z",
        user: { id: "user-a", email: "a@example.com", name: "A" },
      }),
    );
    await savedIdentityOf("user-b");

    await keepLegacyBrowserForgetsIn(paths);

    const owedTo = (userId: string): BrowserForgetLedger | null => {
      selectLegacyForgetsAccount(userId);
      return legacyForgetsForHost("host-1");
    };
    const owed = {
      forgetAllAt: null,
      domains: [{ domain: "example.com", forgottenAt: 10 }],
      revision: 2,
    };
    // The one signed in at the update, and one with a saved identity.
    expect(owedTo("user-a")).toEqual(owed);
    expect(owedTo("user-b")).toEqual(owed);
    expect(owedTo("user-c")).toBeNull();
    const kept = await readFile(paths.legacyForgetsPath, "utf8");
    expect(kept).not.toContain("user-a");
    expect(kept).not.toContain("user-b");
  });

  it("does not hand a home back the forgets it acked when the retirement is retried", async () => {
    await writeLegacyLedger();
    await savedIdentityOf("user-a");
    await keepLegacyBrowserForgetsIn(paths);
    selectLegacyForgetsAccount("user-a");
    expect(legacyForgetsForHost("host-1")).not.toBeNull();
    await recordLegacyForgetAck("host-1");
    await expect(
      retireLegacyBrowserJarOnce({
        ...paths,
        clearLegacyJar: () => Promise.reject(new Error("clear failed")),
      }),
    ).rejects.toThrow("clear failed");

    // The next start: the shared ledger is still there, the marker is not.
    await keepLegacyBrowserForgetsIn(paths);

    expect(legacyForgetsForHost("host-1")).toBeNull();
  });

  it("keeps saved-identity accounts before deleting only hash-named identity files", async () => {
    await writeLegacyLedger();
    await savedIdentityOf("user-a");
    await mkdir(paths.accountCacheIdentityDirectory, { recursive: true });
    const accountHash = credentialAccountHash("user-a");
    const temporaryOnlyHash = credentialAccountHash("user-temp");
    await writeFile(
      join(paths.accountCacheIdentityDirectory, `${accountHash}.json.tmp`),
      "stale copy",
    );
    await writeFile(
      join(
        paths.accountCacheIdentityDirectory,
        `${temporaryOnlyHash}.json.tmp`,
      ),
      "temporary only",
    );
    const retainedNames = [
      "notes.json",
      "1234567890abcdef.txt",
      "ABCDEF0123456789.json",
    ];
    for (const name of retainedNames) {
      await writeFile(join(paths.accountCacheIdentityDirectory, name), "kept");
    }

    await keepLegacyBrowserForgetsIn(paths);

    selectLegacyForgetsAccount("user-a");
    expect(legacyForgetsForHost("host-1")).toEqual({
      forgetAllAt: null,
      domains: [{ domain: "example.com", forgottenAt: 10 }],
      revision: 2,
    });
    selectLegacyForgetsAccount("user-temp");
    expect(legacyForgetsForHost("host-1")).toBeNull();
    const savedIdentityPath = join(
      paths.accountCacheIdentityDirectory,
      `${accountHash}.json`,
    );
    const savedIdentityCopyPath = `${savedIdentityPath}.tmp`;
    const temporaryOnlyPath = join(
      paths.accountCacheIdentityDirectory,
      `${temporaryOnlyHash}.json.tmp`,
    );
    expect(await exists(savedIdentityPath)).toBe(false);
    expect(await exists(savedIdentityCopyPath)).toBe(false);
    expect(await exists(temporaryOnlyPath)).toBe(false);
    for (const name of retainedNames) {
      expect(
        await exists(join(paths.accountCacheIdentityDirectory, name)),
      ).toBe(true);
    }
  });

  it("continues removing other identity files when one staged copy cannot be removed", async () => {
    await writeLegacyLedger();
    await savedIdentityOf("user-a");
    const accountHash = credentialAccountHash("user-a");
    const failedCopyPath = join(
      paths.accountCacheIdentityDirectory,
      `${accountHash}.json.tmp`,
    );
    await mkdir(failedCopyPath, { recursive: true });
    await writeFile(join(failedCopyPath, "still-open"), "keep");

    await keepLegacyBrowserForgetsIn(paths);

    const completedIdentityPath = join(
      paths.accountCacheIdentityDirectory,
      `${accountHash}.json`,
    );
    expect(await exists(completedIdentityPath)).toBe(false);
    expect(await exists(failedCopyPath)).toBe(true);
    expect(await exists(join(failedCopyPath, "still-open"))).toBe(true);
    selectLegacyForgetsAccount("user-a");
    expect(legacyForgetsForHost("host-1")).not.toBeNull();
  });
});
