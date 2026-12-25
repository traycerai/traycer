import type { ArtifactManifest } from "@/lib/sandbox/artifact-serving/artifact-manifest";
import { execFileSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeZip, zipRefusal } from "../zip";

let folder = "";
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "zip-test-"));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

function unzip(args: string[]): Buffer {
  return execFileSync("unzip", args, {
    env: { ...process.env, LC_ALL: "C.UTF-8" },
  });
}

function archiveFile(path: string) {
  const file = openSync(path, "w+");
  const out = {
    offset: 0,
    writeBytes(bytes: Uint8Array) {
      writeSync(file, bytes, 0, bytes.length, out.offset);
      out.offset += bytes.length;
      return Promise.resolve();
    },
  };
  return { out, close: () => closeSync(file) };
}

it("writes an archive a real reader opens, with its names and bytes", async () => {
  const long = Uint8Array.from({ length: 700_001 }, (_, index) => index % 251);
  const files = [
    {
      path: "index.html",
      pieces: [new TextEncoder().encode("<p>hello</p>")],
    },
    { path: "empty.txt", pieces: [] },
    {
      path: "assets/résumé.bin",
      pieces: [long.subarray(0, 300_000), long.subarray(300_000)],
    },
  ];
  const archive = join(folder, "artifact.zip");
  const { out, close } = archiveFile(archive);
  await writeZip(
    out,
    files.map(({ path, pieces }) => ({
      path,
      read: async (take) => {
        for (const piece of pieces) await take(piece);
      },
    })),
  );
  close();
  unzip(["-tqq", archive]);
  expect(unzip(["-Z1", archive]).toString("utf8").trim().split("\n")).toEqual(
    files.map(({ path }) => path),
  );
  expect(unzip(["-p", archive, "index.html"]).toString()).toBe("<p>hello</p>");
  expect(unzip(["-p", archive, "assets/r*.bin"]).equals(long)).toBe(true);
});

function manifest(paths: string[], byteLength: number): ArtifactManifest {
  return {
    files: Object.fromEntries(
      paths.map((path) => [
        path,
        { sha256: "0".repeat(64), byteLength, mediaType: "text/plain" },
      ]),
    ),
  };
}

describe("zipRefusal", () => {
  const limit = 64 * 1024 * 1024;
  const many = Array.from({ length: 4097 }, (_, index) => `${index}.txt`);

  it("allows files up to the size limit", () => {
    expect(zipRefusal(manifest(["a.txt", "b.txt"], limit / 2))).toBeNull();
  });

  it.each([
    ["no files", manifest([], 1), "no files"],
    ["too many files", manifest(many, 1), "too many files"],
    ["a path that climbs out", manifest(["../a.txt"], 1), "file path"],
    ["a drive letter", manifest(["C:/a.txt"], 1), "file path"],
    ["too many bytes", manifest(["a", "b"], limit / 2 + 1), "too large"],
  ])("refuses %s", (_, files, reason) => {
    expect(zipRefusal(files)).toContain(reason);
  });
});
