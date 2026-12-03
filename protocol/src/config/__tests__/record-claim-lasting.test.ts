import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readRegularFileNoFollowProvingAbsence } from "../host-update-attempt-fs";

const root = "/home/hardikshingala/.traycer/t34c";
let workDir: string;

beforeEach(() => {
  mkdirSync(root, { recursive: true });
  workDir = mkdtempSync(join(root, "record-claim-lasting-"));
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe("lasting unreadable record evidence", () => {
  it("treats a symlink and a directory as unreadable records", async () => {
    const symlink = join(workDir, "symlink.json");
    const directory = join(workDir, "directory.json");
    symlinkSync("missing-target", symlink);
    mkdirSync(directory);

    await expect(
      readRegularFileNoFollowProvingAbsence(symlink),
    ).resolves.toMatchObject({
      kind: "unreadable",
      cause: "attempt-record-is-symlink",
    });
    await expect(
      readRegularFileNoFollowProvingAbsence(directory),
    ).resolves.toMatchObject({
      kind: "unreadable",
      cause: "attempt-record-not-a-regular-file",
    });
  });

  it.skipIf(process.platform === "win32")(
    "treats a FIFO as an unreadable record",
    async () => {
      const fifo = join(workDir, "fifo.json");
      execFileSync("mkfifo", [fifo]);

      await expect(
        readRegularFileNoFollowProvingAbsence(fifo),
      ).resolves.toMatchObject({
        kind: "unreadable",
        cause: "attempt-record-not-a-regular-file",
      });
    },
  );

  it.skipIf(typeof process.getuid !== "function" || process.getuid() === 0)(
    "treats an unreadable regular file as an unreadable record",
    async () => {
      const path = join(workDir, "unreadable.json");
      writeFileSync(path, "record");
      chmodSync(path, 0);

      const read = await readRegularFileNoFollowProvingAbsence(path);
      expect(read.kind).toBe("unreadable");
      if (read.kind === "unreadable") expect(read.cause).toBe("EACCES");
      chmodSync(path, 0o600);
    },
  );
});
