import { renameSync, symlinkSync } from "node:fs";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __setBeforeRecordOpenHookForTest,
  __setRecordOpenPlatformForTest,
  readRegularFileBytesNoFollow,
  readRegularFileBytesNoFollowProvingAbsence,
  readRegularFileBytesNoFollowSync,
  readRegularFileNoFollowProvingAbsence,
  readUpdateAttemptRecordAtPath,
  readUpdateAttemptRecordProvingAbsence,
} from "../host-update-attempt-fs";
import {
  readRecordProvingAbsence,
  unreadableRecordVerdict,
} from "../record-claim";

const openGap = vi.hoisted(() => {
  // The shared worker may already have loaded host-update-attempt-fs with the
  // real `open` and `openSync`, and the steps below would never run.
  vi.resetModules();
  return {
    sync: null as { readonly path: string; readonly step: () => void } | null,
    async: null as {
      readonly path: string;
      readonly step: () => Promise<void>;
    } | null,
  };
});

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const openSync = (...args: Parameters<typeof actual.openSync>): number => {
    try {
      return actual.openSync(...args);
    } catch (error) {
      const armed = openGap.sync;
      if (
        armed !== null &&
        String(args[0]) === armed.path &&
        (error as NodeJS.ErrnoException).code === "ENOENT"
      ) {
        openGap.sync = null;
        armed.step();
      }
      throw error;
    }
  };
  return { ...actual, openSync };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const open = async (
    ...args: Parameters<typeof actual.open>
  ): Promise<FileHandle> => {
    try {
      return await actual.open(...args);
    } catch (error) {
      const armed = openGap.async;
      if (
        armed !== null &&
        String(args[0]) === armed.path &&
        (error as NodeJS.ErrnoException).code === "ENOENT"
      ) {
        openGap.async = null;
        await armed.step();
      }
      throw error;
    }
  };
  return { ...actual, open };
});

const isWindows = process.platform === "win32";
const roots: string[] = [];

async function freshDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "host-update-missing-at-open-"));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  openGap.sync = null;
  openGap.async = null;
  __setBeforeRecordOpenHookForTest(null);
  __setRecordOpenPlatformForTest(null);
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("record readers when the open sees ENOENT", () => {
  it.skipIf(isWindows)(
    "reports a regular file renamed in after a sync open miss as absent",
    async () => {
      const dir = await freshDir();
      const path = join(dir, "record.json");
      const staged = join(dir, "staged.json");
      await writeFile(staged, "record");
      openGap.sync = {
        path,
        step: () => renameSync(staged, path),
      };

      const read = readRegularFileBytesNoFollowSync(path, undefined);

      expect(openGap.sync).toBeNull();
      expect(read).toEqual({ kind: "absent" });
    },
  );

  it.skipIf(isWindows)(
    "still refuses a symlink that appears after a sync open miss",
    async () => {
      const dir = await freshDir();
      const target = join(dir, "target.json");
      const path = join(dir, "record.json");
      await writeFile(target, "record");
      openGap.sync = {
        path,
        step: () => symlinkSync(target, path),
      };

      const read = readRegularFileBytesNoFollowSync(path, undefined);

      expect(openGap.sync).toBeNull();
      expect(read).toEqual({ kind: "not-regular" });
    },
  );

  it("refuses a regular file replaced around the flagless async open", async () => {
    __setRecordOpenPlatformForTest({ noFollow: 0, nonBlock: 0 });
    const dir = await freshDir();
    const path = join(dir, "record.json");
    const staged = join(dir, "staged.json");
    await writeFile(path, "prior record");
    await writeFile(staged, "new record");
    __setBeforeRecordOpenHookForTest(async () => {
      await rm(path);
    });
    openGap.async = {
      path,
      step: () => rename(staged, path),
    };

    const read = await readRegularFileBytesNoFollow(path);

    expect(openGap.async).toBeNull();
    expect(read).toEqual({ kind: "not-regular" });
  });

  it.skipIf(isWindows)(
    "decodes a regular file landing in the async open gap as a missing record",
    async () => {
      const dir = await freshDir();
      const path = join(dir, "record.json");
      const staged = join(dir, "staged.json");
      await writeFile(staged, "record");
      openGap.async = {
        path,
        step: () => rename(staged, path),
      };

      const read = await readUpdateAttemptRecordAtPath(path);

      expect(openGap.async).toBeNull();
      expect(read).toEqual({ kind: "absent" });
    },
  );

  it.skipIf(isWindows)(
    "proves a file appearing in the async open gap is present for absence decisions",
    async () => {
      const dir = await freshDir();
      const path = join(dir, "record.json");
      const staged = join(dir, "staged.json");
      await writeFile(staged, "record text");
      openGap.async = { path, step: () => rename(staged, path) };

      const read = await readRegularFileNoFollowProvingAbsence(path);

      expect(openGap.async).toBeNull();
      expect(read).toEqual({
        kind: "unreadable",
        cause: "attempt-record-appeared-at-open",
      });
    },
  );

  it.skipIf(isWindows)(
    "classifies a record appearing in the async open gap as in motion",
    async () => {
      const dir = await freshDir();
      const path = join(dir, "supervisor.json");
      const staged = join(dir, "staged.json");
      await writeFile(staged, "record text");
      openGap.async = { path, step: () => rename(staged, path) };

      const read = await readRecordProvingAbsence(path, async () => true);

      expect(openGap.async).toBeNull();
      expect(read).toEqual({
        kind: "unreadable",
        cause: "attempt-record-appeared-at-open",
      });
      if (read.kind === "unreadable") {
        expect(unreadableRecordVerdict(read.cause)).toBe("in-motion");
      }
    },
  );

  it.skipIf(isWindows)(
    "reads an attempt record appearing in the async open gap as unreadable for absence decisions",
    async () => {
      const dir = await freshDir();
      const path = join(dir, "update-attempt.json");
      const staged = join(dir, "staged.json");
      await writeFile(staged, "record text");
      openGap.async = { path, step: () => rename(staged, path) };

      const read = await readUpdateAttemptRecordProvingAbsence(dir);

      expect(openGap.async).toBeNull();
      expect(read).toEqual({
        kind: "unreadable",
        cause: "attempt-record-appeared-at-open",
      });
    },
  );

  it.skipIf(isWindows)(
    "refuses a regular file appearing in the async bytes open gap for absence decisions",
    async () => {
      const dir = await freshDir();
      const path = join(dir, "record.json");
      const staged = join(dir, "staged.json");
      await writeFile(staged, "record bytes");
      openGap.async = { path, step: () => rename(staged, path) };

      const read = await readRegularFileBytesNoFollowProvingAbsence(path);

      expect(openGap.async).toBeNull();
      expect(read).toEqual({ kind: "not-regular" });
    },
  );

  it("proves a genuinely missing path absent", async () => {
    const dir = await freshDir();
    expect(
      await readRegularFileNoFollowProvingAbsence(join(dir, "missing.json")),
    ).toEqual({ kind: "absent" });
  });

  it("reads a regular file as text", async () => {
    const dir = await freshDir();
    const path = join(dir, "record.json");
    await writeFile(path, "record text");
    expect(await readRegularFileNoFollowProvingAbsence(path)).toEqual({
      kind: "text",
      text: "record text",
    });
  });
});
