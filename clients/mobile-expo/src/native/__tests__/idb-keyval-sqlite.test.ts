import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SQLInputValue } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const device = vi.hoisted(() => ({ file: "", close: new Array<() => void>() }));

vi.mock("expo-sqlite", () => {
  // Vite cannot resolve an import of `node:sqlite`.
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  // Yields before each statement, so that unqueued callers would interleave.
  const later = () => new Promise<void>((resolve) => setImmediate(resolve));
  return {
    openDatabaseAsync: async () => {
      const sqlite = new DatabaseSync(device.file);
      device.close.push(() => sqlite.close());
      const execAsync = async (sql: string) => {
        await later();
        sqlite.exec(sql);
      };
      return {
        execAsync,
        getFirstAsync: async (sql: string, params: SQLInputValue[]) => {
          await later();
          return sqlite.prepare(sql).get(...params) ?? null;
        },
        getAllAsync: async (sql: string, params: SQLInputValue[]) => {
          await later();
          return sqlite.prepare(sql).all(...params);
        },
        runAsync: async (sql: string, params: SQLInputValue[]) => {
          await later();
          return sqlite.prepare(sql).run(...params);
        },
        withTransactionAsync: async (task: () => Promise<void>) => {
          await execAsync("BEGIN");
          try {
            await task();
            await execAsync("COMMIT");
          } catch (error) {
            await execAsync("ROLLBACK");
            throw error;
          }
        },
      };
    },
  };
});

/** Loads the module afresh, as a relaunch of the app does. */
function launch() {
  vi.resetModules();
  // By path: the bare name `idb-keyval` is the test stand-in.
  return import("../plugins/idb-keyval");
}

describe("idb-keyval over SQLite", () => {
  let directory = "";

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "idb-keyval-"));
    device.file = join(directory, "stores.db");
  });

  afterEach(() => {
    device.close.splice(0).forEach((close) => close());
    rmSync(directory, { recursive: true, force: true });
  });

  test("returns bytes, objects, numbers and array keys after a relaunch", async () => {
    const before = await launch();
    const written = before.createStore("db", "store");
    const bytes = new Uint8Array([0, 1, 128, 255]);
    const object = { title: "draft", tags: ["a"], meta: { pinned: true } };
    await before.set("bytes", bytes, written);
    await before.set("object", object, written);
    await before.set(7, 42, written);
    await before.set(["user", 1], "by array", written);

    const after = await launch();
    const read = after.createStore("db", "store");
    await expect(after.get("bytes", read)).resolves.toEqual(bytes);
    await expect(after.get("object", read)).resolves.toEqual(object);
    await expect(after.get(7, read)).resolves.toBe(42);
    await expect(after.get(["user", 1], read)).resolves.toBe("by array");
    await expect(after.keys(read)).resolves.toEqual(
      expect.arrayContaining(["bytes", "object", 7, ["user", 1]]),
    );
  });

  test("keeps the same key apart in two stores", async () => {
    const idb = await launch();
    const first = idb.createStore("db", "first");
    const second = idb.createStore("db", "second");
    await idb.set("key", "one", first);
    await idb.set("key", "two", second);
    await expect(idb.entries(first)).resolves.toEqual([["key", "one"]]);
    await idb.del("key", first);
    await expect(idb.get("key", second)).resolves.toBe("two");
  });

  test("leaves nothing behind when a read-write callback throws", async () => {
    const idb = await launch();
    const store = idb.createStore("db", "store");
    await idb.set("kept", 1, store);
    await expect(
      store("readwrite", async (entries) => {
        await entries.put(2, "kept");
        await entries.put(3, "added");
        throw new Error("callback failed");
      }),
    ).rejects.toThrow("callback failed");
    await expect(idb.entries(store)).resolves.toEqual([["kept", 1]]);
    await idb.set("kept", 4, store);
    await expect(idb.get("kept", store)).resolves.toBe(4);
  });

  test("runs concurrent read-then-write callbacks one at a time", async () => {
    const idb = await launch();
    const store = idb.createStore("db", "store");
    await idb.set("count", 0, store);
    await Promise.all(
      Array.from({ length: 20 }, () =>
        store("readwrite", async (entries) => {
          const count = Number(await entries.get("count"));
          await entries.put(count + 1, "count");
        }),
      ),
    );
    await expect(idb.get("count", store)).resolves.toBe(20);
  });

  test("refuses bytes nested inside an object", async () => {
    const idb = await launch();
    const store = idb.createStore("db", "store");
    await expect(
      idb.set("key", { inner: new Uint8Array([1]) }, store),
    ).rejects.toThrow(TypeError);
    await expect(idb.keys(store)).resolves.toEqual([]);
  });
});
