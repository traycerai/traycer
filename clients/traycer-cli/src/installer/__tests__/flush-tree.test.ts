import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { PathLike } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  flushDirectory,
  flushFile,
  flushRename,
  flushTree,
} from "../flush-tree";

const disk = vi.hoisted(() => ({
  opened: [] as { path: string; flags: unknown }[],
  synced: [] as string[],
  // The code every `sync` fails with; null lets it through.
  syncFailure: null as string | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (path: PathLike, flags: string) => {
      disk.opened.push({ path: String(path), flags });
      const handle = await actual.open(path, flags);
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        if (disk.syncFailure !== null) {
          throw Object.assign(new Error("simulated sync failure"), {
            code: disk.syncFailure,
          });
        }
        await sync();
        disk.synced.push(String(path));
      };
      return handle;
    },
  };
});

const platform = process.platform;
let root = "";
let nested = "";
let files: string[] = [];

function runAs(value: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", { value, configurable: true });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "traycer-flush-tree-test-"));
  nested = join(root, "lib", "native");
  mkdirSync(nested, { recursive: true });
  files = [join(root, "traycer-host"), join(nested, "addon.node")];
  for (const file of files) writeFileSync(file, "bytes");
  disk.opened = [];
  disk.synced = [];
  disk.syncFailure = null;
});

afterEach(() => {
  runAs(platform);
  rmSync(root, { recursive: true, force: true });
});

describe("flushTree", () => {
  it.skipIf(platform === "win32")(
    "writes every file and folder below the root, and the root, through",
    async () => {
      await flushTree(root);

      expect([...disk.synced].sort()).toEqual(
        [root, join(root, "lib"), nested, ...files].sort(),
      );
    },
  );

  it("throws when a file cannot be written through", async () => {
    disk.syncFailure = "EIO";

    await expect(flushTree(root)).rejects.toThrow("simulated sync failure");
  });

  it.each(["EINVAL", "ENOTSUP", "EOPNOTSUPP"])(
    "goes on where the filesystem answers %s: it has no such flush",
    async (code) => {
      disk.syncFailure = code;

      await expect(flushTree(root)).resolves.toBeUndefined();
    },
  );

  it.each(["EPERM", "EACCES", "EBUSY"])(
    "goes on over a file Windows refuses with %s, and opens no folder",
    async (code) => {
      runAs("win32");
      disk.syncFailure = code;

      await expect(flushTree(root)).resolves.toBeUndefined();

      // Windows flushes only a file it may write to.
      expect(disk.opened.map(({ path }) => path).sort()).toEqual(
        [...files].sort(),
      );
      expect(disk.opened.map(({ flags }) => flags)).toEqual(["r+", "r+"]);
    },
  );

  it("still throws a real write failure on Windows", async () => {
    runAs("win32");
    disk.syncFailure = "EIO";

    await expect(flushFile(files[0])).rejects.toThrow("simulated sync failure");
  });

  it("throws what only Windows forgives everywhere else", async () => {
    runAs("linux");
    disk.syncFailure = "EPERM";

    await expect(flushFile(files[0])).rejects.toThrow("simulated sync failure");
  });
});

describe("flushRename", () => {
  // The rename cannot be taken back, so there is nothing left to refuse.
  it("fails nothing where the folder cannot be written through", async () => {
    disk.syncFailure = "EIO";

    await expect(flushRename(root)).resolves.toBeUndefined();
  });
});

describe("flushDirectory", () => {
  // Windows opens no folder, so there it has nothing to refuse.
  it.skipIf(platform === "win32")(
    "throws where the folder cannot be written through",
    async () => {
      disk.syncFailure = "EIO";

      await expect(flushDirectory(root)).rejects.toThrow(
        "simulated sync failure",
      );
    },
  );

  it("does not open a folder on Windows", async () => {
    runAs("win32");
    disk.syncFailure = "EIO";

    await expect(flushDirectory(root)).resolves.toBeUndefined();
    expect(disk.opened).toEqual([]);
  });
});
