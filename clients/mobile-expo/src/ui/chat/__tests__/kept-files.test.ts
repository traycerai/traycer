import { beforeEach, describe, expect, it, vi } from "vitest";
import { KeptFiles } from "../kept-files";

const disk = vi.hoisted(() => ({
  files: new Set<string>(),
  deleted: new Array<string>(),
}));

vi.mock("expo-file-system", () => ({
  File: class {
    constructor(readonly uri: string) {}
    get exists() {
      return disk.files.has(this.uri);
    }
    get parentDirectory() {
      const folder = this.uri.slice(0, this.uri.lastIndexOf("/"));
      return {
        delete: () => {
          disk.deleted.push(folder);
          disk.files.delete(this.uri);
        },
      };
    }
  },
}));

function write(name: string): string {
  const uri = `file:///cache/${name}/file.bin`;
  disk.files.add(uri);
  return uri;
}

describe("KeptFiles", () => {
  beforeEach(() => {
    disk.files.clear();
    disk.deleted.length = 0;
  });

  it("deletes the oldest used folders once the budget is passed", () => {
    const kept = new KeptFiles(30);
    kept.keep("a", write("a"), 10);
    kept.keep("b", write("b"), 10);
    kept.keep("c", write("c"), 10);
    expect(disk.deleted).toEqual([]);

    kept.keep("d", write("d"), 20);

    expect(disk.deleted).toEqual(["file:///cache/a", "file:///cache/b"]);
    expect(kept.get("a")).toBeNull();
    expect(kept.get("c")).toBe("file:///cache/c/file.bin");
  });

  it("counts a read as a use", () => {
    const kept = new KeptFiles(20);
    kept.keep("a", write("a"), 10);
    kept.keep("b", write("b"), 10);
    kept.get("a");

    kept.keep("c", write("c"), 10);

    expect(disk.deleted).toEqual(["file:///cache/b"]);
  });

  it("replaces the size of a key kept again", () => {
    const kept = new KeptFiles(20);
    const a = write("a");
    kept.keep("a", a, 10);
    kept.keep("b", write("b"), 10);

    kept.keep("a", a, 10);

    expect(disk.deleted).toEqual([]);
  });

  it("keeps the newest file even when it alone is over the budget", () => {
    const kept = new KeptFiles(10);
    kept.keep("a", write("a"), 5);

    kept.keep("big", write("big"), 50);

    expect(disk.deleted).toEqual(["file:///cache/a"]);
    expect(kept.get("big")).toBe("file:///cache/big/file.bin");
  });

  it("forgets a file the system removed and frees its bytes", () => {
    const kept = new KeptFiles(20);
    const a = write("a");
    kept.keep("a", a, 10);
    kept.keep("b", write("b"), 10);
    disk.files.delete(a);

    expect(kept.get("a")).toBeNull();
    kept.keep("c", write("c"), 10);

    expect(disk.deleted).toEqual([]);
  });
});
