import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { retireLegacyBrowserJarOnce } from "../browser-legacy-jar";

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp/traycer-desktop-test" },
}));

let directory = "";

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "legacy-jar-"));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

describe("retireLegacyBrowserJarOnce", () => {
  it("empties the shared jar and deletes its ledger on the first start only", async () => {
    const legacyLedgerPath = join(directory, "browser-forget-ledger.json");
    await writeFile(legacyLedgerPath, "{}");
    const clearLegacyJar = vi.fn(async () => undefined);
    const retirement = {
      markerPath: join(directory, "browser-legacy-jar-retired"),
      legacyLedgerPath,
      clearLegacyJar,
    };

    await expect(retireLegacyBrowserJarOnce(retirement)).resolves.toBe(true);
    expect(clearLegacyJar).toHaveBeenCalledTimes(1);
    expect(await exists(legacyLedgerPath)).toBe(false);

    // A later start leaves whatever is there alone.
    await writeFile(legacyLedgerPath, "{}");
    await expect(retireLegacyBrowserJarOnce(retirement)).resolves.toBe(false);
    expect(clearLegacyJar).toHaveBeenCalledTimes(1);
    expect(await exists(legacyLedgerPath)).toBe(true);
  });

  it("tries again on the next start when the clear fails, keeping the ledger until then", async () => {
    const legacyLedgerPath = join(directory, "browser-forget-ledger.json");
    await writeFile(legacyLedgerPath, "{}");
    const clearLegacyJar = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("clear failed"))
      .mockResolvedValue(undefined);
    const retirement = {
      markerPath: join(directory, "browser-legacy-jar-retired"),
      legacyLedgerPath,
      clearLegacyJar,
    };

    await expect(retireLegacyBrowserJarOnce(retirement)).rejects.toThrow(
      "clear failed",
    );
    expect(await exists(legacyLedgerPath)).toBe(true);

    await expect(retireLegacyBrowserJarOnce(retirement)).resolves.toBe(true);
    expect(clearLegacyJar).toHaveBeenCalledTimes(2);
    expect(await exists(legacyLedgerPath)).toBe(false);
  });
});
