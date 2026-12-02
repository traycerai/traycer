import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createJsonFileStore } from "../json-file-store";

const durableControl = vi.hoisted(() => ({
  failSync: false,
  failDurableWrite: false,
}));

vi.mock("../durable-file-write", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../durable-file-write")>();
  return {
    ...actual,
    writeFileDurably: async (
      path: string,
      data: string,
      mode: number,
    ): Promise<void> => {
      await actual.writeFileDurably(path, data, mode);
      if (durableControl.failDurableWrite) {
        const error: NodeJS.ErrnoException = new Error("EIO");
        error.code = "EIO";
        throw error;
      }
    },
    syncDirectory: (path: string): Promise<void> => {
      if (durableControl.failSync) {
        const error: NodeJS.ErrnoException = new Error("EIO");
        error.code = "EIO";
        return Promise.reject(error);
      }
      return actual.syncDirectory(path);
    },
  };
});

let directoryPath: string;

beforeEach(() => {
  durableControl.failSync = false;
  durableControl.failDurableWrite = false;
  directoryPath = mkdtempSync(join(tmpdir(), "traycer-json-file-store-"));
});

afterEach(() => {
  rmSync(directoryPath, { recursive: true, force: true });
});

describe("JsonFileStore", () => {
  it("does not rewrite equivalent JSON written with different formatting and key order", async () => {
    const path = join(directoryPath, "prefs.json");
    const value = { enabled: true, retry: 1 };
    const saved = '{"retry":1,"enabled":true}\n';
    writeFileSync(path, saved);
    durableControl.failDurableWrite = true;
    const store = createJsonFileStore(
      path,
      { enabled: false, retry: 1 },
      (raw) => ({
        retry: 1,
        enabled:
          raw !== null &&
          typeof raw === "object" &&
          Reflect.get(raw, "enabled") === true,
      }),
    );

    await expect(store.saveStrict(value)).resolves.toBeUndefined();
    expect(readFileSync(path, "utf8")).toBe(saved);
  });

  it("keeps regular saves best-effort when persistence fails", async () => {
    const occupiedPath = join(directoryPath, "occupied");
    writeFileSync(occupiedPath, "not a directory");
    const store = createJsonFileStore(
      join(occupiedPath, "preferences.json"),
      { enabled: false },
      (value) => {
        if (value !== null && typeof value === "object") {
          return { enabled: Reflect.get(value, "enabled") === true };
        }
        return { enabled: false };
      },
    );

    await expect(store.save({ enabled: true })).resolves.toBeUndefined();
  });

  it("propagates a write failure from strict saves", async () => {
    const oversizedName = "x".repeat(255);
    const store = createJsonFileStore(
      join(directoryPath, oversizedName),
      { enabled: false },
      (value) => ({ enabled: value === true }),
    );

    await expect(store.saveStrict({ enabled: true })).rejects.toMatchObject({
      code: "ENAMETOOLONG",
    });
  });

  it("propagates a rename failure from strict saves", async () => {
    const directoryTarget = join(directoryPath, "preferences.json");
    mkdirSync(directoryTarget);
    const store = createJsonFileStore(
      directoryTarget,
      { enabled: false },
      (value) => ({ enabled: value === true }),
    );

    await expect(store.saveStrict({ enabled: true })).rejects.toMatchObject({
      code: "EISDIR",
    });
    expect(
      readdirSync(directoryPath).some((name) => name.endsWith(".tmp")),
    ).toBe(false);
  });

  it("removes the temp file when the durable write fails after creating it", async () => {
    durableControl.failDurableWrite = true;
    const store = createJsonFileStore(
      join(directoryPath, "preferences.json"),
      { enabled: false },
      (value) => ({ enabled: value === true }),
    );

    await expect(store.saveStrict({ enabled: true })).rejects.toMatchObject({
      code: "EIO",
    });
    expect(
      readdirSync(directoryPath).some((name) => name.endsWith(".tmp")),
    ).toBe(false);
  });

  it("rejects a strict save when the folder sync fails and still resolves a best-effort save", async () => {
    durableControl.failSync = true;
    const store = createJsonFileStore(
      join(directoryPath, "preferences.json"),
      { enabled: false },
      (value) => {
        if (value !== null && typeof value === "object") {
          return { enabled: Reflect.get(value, "enabled") === true };
        }
        return { enabled: false };
      },
    );

    await expect(store.save({ enabled: true })).resolves.toBeUndefined();
    await expect(store.saveStrict({ enabled: false })).rejects.toMatchObject({
      code: "EIO",
    });
  });
});
