import { execFile } from "node:child_process";
import { mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  __setBeforeRecordOpenHookForTest,
  __setRecordOpenPlatformForTest,
  readRegularFileNoFollow,
  readRegularFileNoFollowObservingPublication,
} from "../host-update-attempt-fs";

const execFileAsync = promisify(execFile);
const isWindows = process.platform === "win32";
const dirs: string[] = [];

async function freshDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "host-update-fs-publication-test-"));
  dirs.push(dir);
  return dir;
}

async function publishRegularFile(path: string): Promise<void> {
  const temporary = `${path}.tmp`;
  await writeFile(temporary, '{"nonce":"published"}', {
    encoding: "utf8",
    mode: 0o600,
    flag: "wx",
  });
  await rename(temporary, path);
}

afterEach(async () => {
  __setBeforeRecordOpenHookForTest(null);
  __setRecordOpenPlatformForTest(null);
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("readRegularFileNoFollowObservingPublication", () => {
  it.skipIf(isWindows)(
    "recognizes a regular file atomically published after open saw ENOENT",
    async () => {
      const path = join(await freshDir(), "nonce.ack");
      let afterOpenMiss = 0;
      __setBeforeRecordOpenHookForTest(async (edge, observedPath) => {
        if (edge !== "after-enoent" || observedPath !== path) return;
        afterOpenMiss += 1;
        await publishRegularFile(path);
      });

      const result = await readRegularFileNoFollowObservingPublication(path);

      expect(result).toEqual({ kind: "absent-at-open-regular-after" });
      expect(afterOpenMiss).toBe(1);
    },
  );

  it.skipIf(isWindows)(
    "keeps the default reader's conservative mapping for a published file",
    async () => {
      const path = join(await freshDir(), "nonce.ack");
      __setBeforeRecordOpenHookForTest(async (edge, observedPath) => {
        if (edge === "after-enoent" && observedPath === path) {
          await publishRegularFile(path);
        }
      });

      await expect(readRegularFileNoFollow(path)).resolves.toEqual({
        kind: "unreadable",
        cause: "attempt-record-swapped-at-open",
      });
    },
  );

  it.skipIf(isWindows)(
    "does not classify a published symlink as absent",
    async () => {
      const dir = await freshDir();
      const path = join(dir, "nonce.ack");
      const target = join(dir, "target.ack");
      await writeFile(target, '{"nonce":"published"}', "utf8");
      __setBeforeRecordOpenHookForTest(async (edge, observedPath) => {
        if (edge === "after-enoent" && observedPath === path) {
          await symlink(target, path);
        }
      });

      await expect(
        readRegularFileNoFollowObservingPublication(path),
      ).resolves.toEqual({
        kind: "unreadable",
        cause: "attempt-record-is-symlink",
      });
    },
  );

  it.skipIf(isWindows)(
    "does not classify a published FIFO as absent",
    async () => {
      const path = join(await freshDir(), "nonce.ack");
      __setBeforeRecordOpenHookForTest(async (edge, observedPath) => {
        if (edge === "after-enoent" && observedPath === path) {
          await execFileAsync("mkfifo", [path]);
        }
      });

      await expect(
        readRegularFileNoFollowObservingPublication(path),
      ).resolves.toEqual({
        kind: "unreadable",
        cause: "attempt-record-not-a-regular-file",
      });
    },
  );

  it.skipIf(isWindows)(
    "fails closed when the fallback opens a replacement object",
    async () => {
      __setRecordOpenPlatformForTest({ noFollow: 0, nonBlock: 0 });
      const dir = await freshDir();
      const path = join(dir, "nonce.ack");
      const moved = join(dir, "original.ack");
      await writeFile(path, '{"nonce":"original"}', "utf8");
      __setBeforeRecordOpenHookForTest(async (edge, observedPath) => {
        if (edge !== "before-open" || observedPath !== path) return;
        await rename(path, moved);
        await publishRegularFile(path);
      });

      await expect(
        readRegularFileNoFollowObservingPublication(path),
      ).resolves.toEqual({
        kind: "unreadable",
        cause: "attempt-record-swapped-at-open",
      });
    },
  );
});
