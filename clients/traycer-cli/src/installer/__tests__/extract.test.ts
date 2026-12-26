import { execFile, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import fsPromises, { readdir, readFile, stat } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir, platform as osPlatform } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { c as tarCreate, r as tarAppend } from "tar";
import { extractHostSource } from "../extract";
import { CliError } from "../../runner/errors";

// CRC32 used by buildZip below. Inlined so the test stays
// self-contained (we don't depend on `archiver` or a CRC helper from a
// runtime dep - the zip-write path in production never builds archives,
// only consumes them).
function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc = crc ^ byte;
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface PackedFile {
  readonly name: string;
  readonly data: string;
}

function sha256(data: string): string {
  return createHash("sha256").update(data).digest("hex");
}

// Build a minimal ZIP archive whose entry names are exactly the given ones
// (no normalisation), with the supplied stored (uncompressed) content.
function buildZip(files: readonly PackedFile[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const nameBuf = Buffer.from(file.name, "utf8");
    const dataBuf = Buffer.from(file.data, "utf8");
    const crc = crc32(dataBuf);
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(dataBuf.length, 18);
    lfh.writeUInt32LE(dataBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    const localChunk = Buffer.concat([lfh, nameBuf, dataBuf]);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(dataBuf.length, 20);
    cdh.writeUInt32LE(dataBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(offset, 42);
    locals.push(localChunk);
    centrals.push(Buffer.concat([cdh, nameBuf]));
    offset += localChunk.length;
  }
  const centralChunk = Buffer.concat(centrals);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralChunk.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralChunk, eocd]);
}

// Verifies the in-process tar/zip extraction enforces path-traversal
// protection. The local-file install path (`host install --from
// <archive>`) bypasses minisign verification, so this is the only
// defence against a malicious archive escaping the staging directory.

let scratchRoot: string;

beforeAll(() => {
  scratchRoot = mkdtempSync(join(tmpdir(), "traycer-cli-extract-"));
});

afterAll(() => {
  rmSync(scratchRoot, { recursive: true, force: true });
});

describe("extractHostSource (tar)", () => {
  it("extracts a benign archive into the target dir", async () => {
    const sourceDir = mkdtempSync(join(scratchRoot, "src-"));
    writeFileSync(join(sourceDir, "ok.txt"), "ok\n");
    const archive = join(scratchRoot, "benign.tar");
    await tarCreate({ file: archive, cwd: sourceDir }, ["ok.txt"]);
    const targetDir = mkdtempSync(join(scratchRoot, "tgt-"));
    await extractHostSource({
      source: archive,
      targetDir,
      onEntry: () => undefined,
    });
    const contents = await readFile(join(targetDir, "ok.txt"), "utf8");
    expect(contents).toBe("ok\n");
  });

  it("rejects a tar entry that escapes the target dir with a leading ..", async () => {
    // Build a tarball whose single entry is named `../escape`. We can
    // express this via the tar package's `add` API only with a literal
    // file path that survives `path.normalize`, so we generate the
    // archive bytes manually via tar's create stream with an explicit
    // entry name override.
    const sourceDir = mkdtempSync(join(scratchRoot, "src-"));
    // Create a file literally named `escape` and then re-tar it with a
    // header `prefix` of `..` so the resulting entry name is `../escape`.
    writeFileSync(join(sourceDir, "escape"), "evil");
    const archive = join(scratchRoot, "evil.tar");
    await tarCreate(
      {
        file: archive,
        cwd: sourceDir,
        prefix: "..",
      },
      ["escape"],
    );
    const targetDir = mkdtempSync(join(scratchRoot, "tgt-"));
    let caught: unknown = null;
    try {
      await extractHostSource({
        source: archive,
        targetDir,
        onEntry: () => undefined,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(CliError);
    if (caught instanceof CliError) {
      expect(caught.code).toBe("E_HOST_INSTALL_FAILED");
      expect(caught.message).toMatch(/refused unsafe tar entry/);
    }
    // And nothing was extracted outside the target dir.
    const targetEntries = await readdir(targetDir);
    expect(targetEntries).toEqual([]);
  });

  it("tolerates plain leading-dot entries (e.g. .traycer-marker)", async () => {
    const sourceDir = mkdtempSync(join(scratchRoot, "src-"));
    writeFileSync(join(sourceDir, ".marker"), "hi");
    const archive = join(scratchRoot, "dotfile.tar");
    await tarCreate({ file: archive, cwd: sourceDir }, [".marker"]);
    const targetDir = mkdtempSync(join(scratchRoot, "tgt-"));
    await extractHostSource({
      source: archive,
      targetDir,
      onEntry: () => undefined,
    });
    const markerStat = await stat(join(targetDir, ".marker"));
    expect(markerStat.isFile()).toBe(true);
  });

  it("rejects tar archive with absolute-path entry", async () => {
    // Build a tarball whose single entry name is `/etc/foo` (absolute).
    // The `prefix` create option is concatenated as `<prefix>/<name>`, so
    // a prefix of `/etc` and an entry name of `foo` yields an absolute
    // entry. Verified via tar's list API: see scripts in repo history.
    const sourceDir = mkdtempSync(join(scratchRoot, "src-"));
    writeFileSync(join(sourceDir, "foo"), "data");
    const archive = join(scratchRoot, "absolute.tar");
    await tarCreate({ file: archive, cwd: sourceDir, prefix: "/etc" }, ["foo"]);
    const targetDir = mkdtempSync(join(scratchRoot, "tgt-"));
    let caught: unknown = null;
    try {
      await extractHostSource({
        source: archive,
        targetDir,
        onEntry: () => undefined,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(CliError);
    if (caught instanceof CliError) {
      expect(caught.code).toBe("E_HOST_INSTALL_FAILED");
      expect(caught.message).toMatch(/refused unsafe tar entry/);
    }
    // Nothing was extracted under the target dir, and (critically) the
    // extractor did NOT write to /etc/foo on the host.
    const targetEntries = await readdir(targetDir);
    expect(targetEntries).toEqual([]);
  });

  it("rejects tar archive with symlink target traversal", async () => {
    // The `tar` package packs a symlink entry as a SymbolicLink whose
    // `linkpath` is the symlink target. Our extract guard inspects
    // `linkpath` and rejects anything containing a `..` segment.
    if (osPlatform() === "win32") {
      // Symlink creation on Windows usually requires elevation. Skip
      // rather than fail in unprivileged CI; the unit test asserting
      // unsafeEntryReason() already covers the pure-logic branch.
      return;
    }
    const sourceDir = mkdtempSync(join(scratchRoot, "src-"));
    symlinkSync("../../etc/passwd", join(sourceDir, "link"));
    const archive = join(scratchRoot, "symlink-traversal.tar");
    await tarCreate({ file: archive, cwd: sourceDir }, ["link"]);
    const targetDir = mkdtempSync(join(scratchRoot, "tgt-"));
    let caught: unknown = null;
    try {
      await extractHostSource({
        source: archive,
        targetDir,
        onEntry: () => undefined,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(CliError);
    if (caught instanceof CliError) {
      expect(caught.code).toBe("E_HOST_INSTALL_FAILED");
      expect(caught.message).toMatch(/refused unsafe tar entry/);
    }
    const targetEntries = await readdir(targetDir);
    expect(targetEntries).toEqual([]);
  });

  it("rejects zip archive with traversal entry name", async () => {
    // Build a raw ZIP with a single entry named `../escape`. Both our
    // pre-flight scan in extractZipArchive() and the `node-stream-zip`
    // library's own `validateName()` reject such names - either path is
    // an acceptable failure mode (the install path is closed in both).
    const archive = join(scratchRoot, "evil.zip");
    writeFileSync(archive, buildZip([{ name: "../escape", data: "evil" }]));
    const targetDir = mkdtempSync(join(scratchRoot, "tgt-"));
    let caught: unknown = null;
    try {
      await extractHostSource({
        source: archive,
        targetDir,
        onEntry: () => undefined,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).not.toBeNull();
    // Accept either our HOST_INSTALL_FAILED CliError or the upstream
    // library's "Malicious entry" Error - both close the install path.
    if (caught instanceof CliError) {
      expect(caught.code).toBe("E_HOST_INSTALL_FAILED");
      expect(caught.message).toMatch(/refused unsafe zip entry/);
    } else if (caught instanceof Error) {
      expect(caught.message).toMatch(/Malicious entry|refused unsafe/);
    }
    const targetEntries = await readdir(targetDir);
    expect(targetEntries).toEqual([]);
  });
});

// `onEntry` is the only liveness signal during an extract that can run for
// minutes: Desktop SIGKILLs a CLI whose NDJSON stream goes quiet, and the
// download cache hands a slot whose archive stopped being touched to another
// process. A callback that silently never fires restores both failures with
// every other test still green, so each unpack shape asserts it directly.
describe("extractHostSource (onEntry liveness)", () => {
  it("fires once per entry while unpacking a tar", async () => {
    const sourceDir = mkdtempSync(join(scratchRoot, "src-"));
    writeFileSync(join(sourceDir, "a.txt"), "a\n");
    writeFileSync(join(sourceDir, "b.txt"), "b\n");
    writeFileSync(join(sourceDir, "c.txt"), "c\n");
    const archive = join(scratchRoot, "ticks.tar");
    await tarCreate({ file: archive, cwd: sourceDir }, [
      "a.txt",
      "b.txt",
      "c.txt",
    ]);
    const targetDir = mkdtempSync(join(scratchRoot, "tgt-"));
    let ticks = 0;
    await extractHostSource({
      source: archive,
      targetDir,
      onEntry: () => {
        ticks += 1;
      },
    });
    expect(ticks).toBe(3);
    expect((await readdir(targetDir)).sort()).toEqual([
      "a.txt",
      "b.txt",
      "c.txt",
    ]);
  });

  it("fires while unpacking a zip", async () => {
    const archive = join(scratchRoot, "ticks.zip");
    writeFileSync(archive, buildZip([{ name: "host.txt", data: "host\n" }]));
    const targetDir = mkdtempSync(join(scratchRoot, "tgt-"));
    let ticks = 0;
    await extractHostSource({
      source: archive,
      targetDir,
      onEntry: () => {
        ticks += 1;
      },
    });
    expect(ticks).toBe(1);
    expect(await readFile(join(targetDir, "host.txt"), "utf8")).toBe("host\n");
  });

  it("fires per top-level entry while copying a source directory", async () => {
    const sourceDir = mkdtempSync(join(scratchRoot, "src-"));
    writeFileSync(join(sourceDir, "host"), "binary\n");
    mkdirSync(join(sourceDir, "resources"));
    writeFileSync(join(sourceDir, "resources", "nested.txt"), "nested\n");
    const targetDir = mkdtempSync(join(scratchRoot, "tgt-"));
    let ticks = 0;
    await extractHostSource({
      source: sourceDir,
      targetDir,
      onEntry: () => {
        ticks += 1;
      },
    });
    expect(ticks).toBe(2);
    // Per-entry copying must still reproduce the tree, subdirectories and
    // all - it replaced a single recursive `cp` of the whole directory.
    expect(await readFile(join(targetDir, "host"), "utf8")).toBe("binary\n");
    expect(
      await readFile(join(targetDir, "resources", "nested.txt"), "utf8"),
    ).toBe("nested\n");
  });

  it("fires while copying a bare executable", async () => {
    const sourceDir = mkdtempSync(join(scratchRoot, "src-"));
    const source = join(sourceDir, "traycer-host");
    writeFileSync(source, "binary\n");
    const targetDir = mkdtempSync(join(scratchRoot, "tgt-"));
    let ticks = 0;
    await extractHostSource({
      source,
      targetDir,
      onEntry: () => {
        ticks += 1;
      },
    });
    expect(ticks).toBe(1);
    expect(await readFile(join(targetDir, "traycer-host"), "utf8")).toBe(
      "binary\n",
    );
  });
});

// A folder with something in it lies where the archive has a file, so the
// library really fails to write it.
function targetWithFolderInTheWay(): string {
  const targetDir = mkdtempSync(join(scratchRoot, "tgt-"));
  mkdirSync(join(targetDir, "traycer-host", "kept"), { recursive: true });
  return targetDir;
}

describe("extractHostSource (files that were not written)", () => {
  it("rejects a tar with a file the library could not write, and names it", async () => {
    const sourceDir = mkdtempSync(join(scratchRoot, "src-"));
    writeFileSync(join(sourceDir, "traycer-host"), "binary\n");
    const archive = join(scratchRoot, "in-the-way.tar");
    await tarCreate({ file: archive, cwd: sourceDir }, ["traycer-host"]);

    await expect(
      extractHostSource({
        source: archive,
        targetDir: targetWithFolderInTheWay(),
        onEntry: () => undefined,
      }),
    ).rejects.toMatchObject({
      code: "E_HOST_INSTALL_FAILED",
      message: expect.stringContaining("'traycer-host'"),
    });
  });

  it("holds a path that is in a tar twice to the later size", async () => {
    const sourceDir = mkdtempSync(join(scratchRoot, "src-"));
    const file = join(sourceDir, "traycer-host");
    writeFileSync(file, "the earlier, longer one\n");
    const archive = join(scratchRoot, "twice.tar");
    await tarCreate({ file: archive, cwd: sourceDir }, ["traycer-host"]);
    writeFileSync(file, "later\n");
    await tarAppend({ file: archive, cwd: sourceDir }, ["traycer-host"]);
    const targetDir = mkdtempSync(join(scratchRoot, "tgt-"));

    const checksums = await extractHostSource({
      source: archive,
      targetDir,
      onEntry: () => undefined,
    });

    const program = join(targetDir, "traycer-host");
    expect(await readFile(program, "utf8")).toBe("later\n");
    expect(checksums).toEqual(new Map([[program, sha256("later\n")]]));
  });

  // Longer than one read, so that the order of the parts counts.
  it.each([
    {
      format: "tar",
      pack: async (folder: string, files: readonly PackedFile[]) => {
        const archive = join(folder, "programs.tar.gz");
        await tarCreate(
          { file: archive, cwd: folder, gzip: true },
          files.map(({ name }) => name),
        );
        return archive;
      },
    },
    {
      format: "zip",
      pack: async (folder: string, files: readonly PackedFile[]) => {
        const archive = join(folder, "programs.zip");
        writeFileSync(archive, buildZip(files));
        return archive;
      },
    },
  ])(
    "takes the checksum of each host program from the $format",
    async ({ pack }) => {
      const folder = mkdtempSync(join(scratchRoot, "src-"));
      const files = [
        { name: "traycer-host", data: randomBytes(2_000_000).toString("hex") },
        { name: "release/traycer-host.exe", data: "for Windows" },
        { name: "release/addon.node", data: "addon" },
      ];
      mkdirSync(join(folder, "release"));
      for (const { name, data } of files)
        writeFileSync(join(folder, name), data);
      const targetDir = mkdtempSync(join(scratchRoot, "tgt-"));

      const checksums = await extractHostSource({
        source: await pack(folder, files),
        targetDir,
        onEntry: () => undefined,
      });

      expect(checksums).toEqual(
        new Map(
          files
            .slice(0, 2)
            .map(({ name, data }) => [join(targetDir, name), sha256(data)]),
        ),
      );
    },
  );

  it("accepts a complete zip with folders and files", async () => {
    const archive = join(scratchRoot, "complete.zip");
    writeFileSync(
      archive,
      buildZip([
        { name: "lib/", data: "" },
        { name: "lib/addon.node", data: "addon" },
        { name: "traycer-host", data: "binary\n" },
      ]),
    );
    const targetDir = mkdtempSync(join(scratchRoot, "tgt-"));

    await extractHostSource({
      source: archive,
      targetDir,
      onEntry: () => undefined,
    });

    expect(await readFile(join(targetDir, "lib", "addon.node"), "utf8")).toBe(
      "addon",
    );
  });

  it("rejects a zip with a folder in the way of a file", async () => {
    const archive = join(scratchRoot, "in-the-way.zip");
    writeFileSync(
      archive,
      buildZip([{ name: "traycer-host", data: "binary\n" }]),
    );

    await expect(
      extractHostSource({
        source: archive,
        targetDir: targetWithFolderInTheWay(),
        onEntry: () => undefined,
      }),
    ).rejects.toThrow("traycer-host");
  });

  it("rejects a zip with a file shorter than its header says", async () => {
    const name = "traycer-host";
    const bytes = buildZip([{ name, data: "binary\n" }]);
    // A header that announces its sizes afterwards (bit 3) is one the library
    // does not check, so only the comparison after the unpacking is left.
    const central = bytes.length - 22 - 46 - name.length;
    bytes.writeUInt32LE(0, 22);
    bytes.writeUInt16LE(8, central + 8);
    bytes.writeUInt32LE("binary\n".length + 1, central + 24);
    const archive = join(scratchRoot, "short.zip");
    writeFileSync(archive, bytes);

    await expect(
      extractHostSource({
        source: archive,
        targetDir: mkdtempSync(join(scratchRoot, "tgt-")),
        onEntry: () => undefined,
      }),
    ).rejects.toMatchObject({
      code: "E_HOST_INSTALL_FAILED",
      message: expect.stringContaining("7 of 8 bytes"),
    });
  });

  // Every write to /dev/full fails with ENOSPC.
  it.skipIf(process.platform !== "linux")(
    "rejects a zip with a file the disk has no room for",
    async () => {
      const archive = join(scratchRoot, "no-room.zip");
      writeFileSync(
        archive,
        buildZip([{ name: "traycer-host", data: "binary\n" }]),
      );
      const targetDir = mkdtempSync(join(scratchRoot, "tgt-"));
      symlinkSync("/dev/full", join(targetDir, "traycer-host"));

      await expect(
        extractHostSource({
          source: archive,
          targetDir,
          onEntry: () => undefined,
        }),
      ).rejects.toMatchObject({ code: "ENOSPC" });
    },
  );

  it("rejects a tar with ENOSPC when a write of the library finds no room", async () => {
    const sourceDir = mkdtempSync(join(scratchRoot, "src-"));
    writeFileSync(join(sourceDir, "traycer-host"), "binary\n");
    const archive = join(scratchRoot, "no-room.tar");
    await tarCreate({ file: archive, cwd: sourceDir }, ["traycer-host"]);
    const targetDir = mkdtempSync(join(scratchRoot, "tgt-"));
    const realOpen = fsPromises.open;
    const open = vi
      .spyOn(fsPromises, "open")
      .mockImplementation(async (path, flags, mode) => {
        const handle = await realOpen(path, flags, mode);
        if (String(path).startsWith(targetDir)) {
          vi.spyOn(handle, "write").mockRejectedValue(
            Object.assign(new Error("ENOSPC: simulated"), { code: "ENOSPC" }),
          );
        }
        return handle;
      });
    // The library imports `open` by name; this hands it the stand-in.
    syncBuiltinESMExports();

    try {
      await expect(
        extractHostSource({
          source: archive,
          targetDir,
          onEntry: () => undefined,
        }),
      ).rejects.toMatchObject({ code: "ENOSPC" });
    } finally {
      open.mockRestore();
      syncBuiltinESMExports();
    }
  });
});

// Mounting a disk needs a user namespace of one's own. Where the system gives
// none (every system but Linux, and Linux with them turned off) this skips.
const canMountSmallDisk =
  process.platform === "linux" &&
  spawnSync("unshare", ["-rm", "mount", "-t", "tmpfs", "tmpfs", tmpdir()])
    .status === 0;

describe.skipIf(!canMountSmallDisk)("extractHostSource (a full disk)", () => {
  const FILE_BYTES = 4_000_000;

  async function tooBigTar(): Promise<string> {
    const sourceDir = mkdtempSync(join(scratchRoot, "src-"));
    writeFileSync(join(sourceDir, "traycer-host"), randomBytes(FILE_BYTES));
    const archive = join(scratchRoot, "too-big.tar");
    await tarCreate({ file: archive, cwd: sourceDir }, ["traycer-host"]);
    return archive;
  }

  function tooBigZip(): string {
    const archive = join(scratchRoot, "too-big.zip");
    writeFileSync(
      archive,
      buildZip([{ name: "traycer-host", data: "x".repeat(FILE_BYTES) }]),
    );
    return archive;
  }

  it.each([
    { kind: "tar", makeArchive: tooBigTar },
    { kind: "zip", makeArchive: tooBigZip },
  ])(
    "rejects a $kind with ENOSPC when the disk really fills up",
    async ({ makeArchive }) => {
      const worker = join(scratchRoot, "extract-worker.cjs");
      await build({
        entryPoints: [
          join(import.meta.dirname, "fixtures", "extract-worker.ts"),
        ],
        outfile: worker,
        bundle: true,
        platform: "node",
        format: "cjs",
        logLevel: "silent",
      });
      const archive = await makeArchive();
      const disk = mkdtempSync(join(scratchRoot, "disk-"));

      const { stdout } = await promisify(execFile)("unshare", [
        "-rm",
        "sh",
        "-c",
        'mount -t tmpfs -o size=1m tmpfs "$1" && exec "$2" "$3" "$4" "$1"',
        "sh",
        disk,
        process.execPath,
        worker,
        archive,
      ]);

      expect(JSON.parse(stdout)).toEqual({ rejected: true, code: "ENOSPC" });
    },
    60_000,
  );
});
