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
  writeErrorCode: "EIO",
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
        const error: NodeJS.ErrnoException = new Error(
          durableControl.writeErrorCode,
        );
        error.code = durableControl.writeErrorCode;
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
  durableControl.writeErrorCode = "EIO";
  directoryPath = mkdtempSync(join(tmpdir(), "traycer-json-file-store-"));
});

afterEach(() => {
  rmSync(directoryPath, { recursive: true, force: true });
});

describe("JsonFileStore", () => {
  it("loadStrict uses the fallback only when the file is missing", async () => {
    const path = join(directoryPath, "missing.json");
    const fallback = { pins: {} };
    const store = createJsonFileStore(path, fallback, (raw) => {
      if (raw !== null && typeof raw === "object") {
        const pins = Reflect.get(raw, "pins");
        if (pins !== null && typeof pins === "object") return { pins };
      }
      throw new Error("invalid JSON store payload");
    });

    await expect(store.loadStrict()).resolves.toEqual(fallback);
  });

  it("loadStrict propagates malformed JSON and malformed parsed payloads", async () => {
    const path = join(directoryPath, "malformed.json");
    const store = createJsonFileStore(path, { pins: {} }, (raw) => {
      if (raw !== null && typeof raw === "object") {
        const pins = Reflect.get(raw, "pins");
        if (pins !== null && typeof pins === "object") return { pins };
      }
      throw new Error("invalid JSON store payload");
    });

    writeFileSync(path, "{");
    await expect(store.loadStrict()).rejects.toBeInstanceOf(SyntaxError);

    writeFileSync(path, JSON.stringify({ pins: null }));
    await expect(store.loadStrict()).rejects.toThrow(
      "invalid JSON store payload",
    );
  });

  it("loadStrict propagates a read failure instead of replacing the file with the fallback", async () => {
    const path = join(directoryPath, "not-a-file.json");
    mkdirSync(path);
    const store = createJsonFileStore(path, { pins: {} }, () => ({ pins: {} }));

    await expect(store.loadStrict()).rejects.toMatchObject({ code: "EISDIR" });
  });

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

  it.each(["EIO", "ENOSPC"] as const)(
    "control: preserves the complete old JSON and removes the temp file after a strict %s write failure",
    async (code) => {
      const path = join(directoryPath, "preserved.json");
      const before = JSON.stringify({ marker: "incumbent", value: 7 });
      writeFileSync(path, before);
      durableControl.failDurableWrite = true;
      durableControl.writeErrorCode = code;
      const store = createJsonFileStore(
        path,
        { marker: "fallback", value: 0 },
        (value) => {
          if (value !== null && typeof value === "object")
            return {
              marker: String(Reflect.get(value, "marker")),
              value: Number(Reflect.get(value, "value")),
            };
          throw new Error("invalid JSON store payload");
        },
      );

      await expect(
        store.saveStrict({ marker: "replacement", value: 15 }),
      ).rejects.toMatchObject({ code });
      expect(readFileSync(path, "utf8")).toBe(before);
      expect(
        readdirSync(directoryPath).some((name) => name.endsWith(".tmp")),
      ).toBe(false);
    },
  );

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
