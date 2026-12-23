import { appendFileSync, renameSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __setRecordOpenPlatformForTest,
  readRegularFileBytesNoFollow,
  readRegularFileBytesNoFollowSync,
} from "../host-update-attempt-fs";

const fileRead = vi.hoisted(() => ({
  beforeRead: null as (() => void) | null,
}));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    readSync: (
      fd: number,
      buffer: Uint8Array,
      offset: number,
      length: number,
      position: number | null,
    ) => {
      const beforeRead = fileRead.beforeRead;
      fileRead.beforeRead = null;
      beforeRead?.();
      return actual.readSync(fd, buffer, offset, length, position);
    },
  };
});

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "host-update-fs-bounded-test-"));
});

afterEach(async () => {
  fileRead.beforeRead = null;
  __setRecordOpenPlatformForTest(null);
  await rm(dir, { recursive: true, force: true });
});

describe("bounded synchronous descriptor reads", () => {
  it("reads the opened record when its path is replaced before the read", async () => {
    __setRecordOpenPlatformForTest({ noFollow: 0, nonBlock: 0 });
    const path = join(dir, "record");
    const replacement = join(dir, "replacement");
    const bytes = Buffer.from("original");
    await writeFile(path, bytes);
    await writeFile(replacement, "replacement");
    fileRead.beforeRead = () => {
      renameSync(path, join(dir, "opened"));
      renameSync(replacement, path);
    };

    expect(readRegularFileBytesNoFollowSync(path, bytes.length)).toEqual({
      kind: "bytes",
      bytes,
    });
    expect(await readRegularFileBytesNoFollow(path)).toEqual({
      kind: "bytes",
      bytes: Buffer.from("replacement"),
    });
  });

  it("rejects a record that grows past the size limit after opening", async () => {
    const path = join(dir, "record");
    await writeFile(path, "{}");
    fileRead.beforeRead = () => appendFileSync(path, " ");

    expect(() => readRegularFileBytesNoFollowSync(path, 2)).toThrow(
      "Record exceeds its byte limit",
    );
  });
});
