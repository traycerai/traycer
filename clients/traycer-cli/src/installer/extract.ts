import { createHash, type Hash } from "node:crypto";
import { createWriteStream } from "node:fs";
import * as fs from "node:fs/promises";
import { copyFile, cp, lstat, mkdir, readdir, stat } from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  normalize,
  resolve,
  sep,
} from "node:path";
import { pipeline } from "node:stream/promises";
import { x as tarExtract, type ReadEntry } from "tar";
import StreamZip from "node-stream-zip";
import { CLI_ERROR_CODES, type CliError, cliError } from "../runner/errors";
import { isDiskFullError } from "../store/disk-room";

// Stage a host archive into `targetDir`. Supports:
//   - `.tar`, `.tar.gz`, `.tgz`, `.tar.xz`, `.txz` via the in-process `tar` package.
//   - `.zip` via `node-stream-zip`.
//   - bare directory or single executable: copied/linked as-is.
//
// Bare-file/dir support is what makes the local-file install path
// usable today: a developer can point `--from` at a freshly built
// host directory in the working tree and the installer treats it as
// a pre-staged install. The registry path (NP-4) will always produce
// a real archive.
//
// Both archive code paths fail closed on path traversal - any entry
// whose name is absolute, contains a `..` segment, or escapes the
// target dir through a symlink target is rejected with
// HOST_INSTALL_FAILED before any bytes are written. Registry installs
// are already covered by minisign verification; the
// `host install --from <archive>` path bypasses minisign, so this is
// the only line of defence against a malicious local archive.

export interface ExtractOptions {
  readonly source: string;
  readonly targetDir: string;
  // Called once per entry as the source is unpacked - for tar from the
  // `filter`, i.e. just BEFORE that entry is written, and for zip just
  // after. The exact side of the write does not matter; what matters is
  // that something fires while the work is running.
  //
  // Extraction of a ~800MB archive can run for minutes with nothing else to
  // show for it, and two separate mechanisms treat that silence as death:
  // Desktop's inactivity timer SIGKILLs a CLI that emits no NDJSON, and the
  // download cache's idle rule lets another process take over a slot whose
  // archive has stopped being touched (extraction only READS it, so its
  // mtime stops advancing). Callers throttle.
  readonly onEntry: () => void;
}

/** Whether unpacking `source` takes more room than `source` itself. */
export function isCompressedArchive(source: string): boolean {
  return /\.(tgz|txz|tar\.gz|tar\.xz|zip)$/i.test(source);
}

// Production ships a real `traycer-host.exe` SEA binary; the `make
// dev-desktop` orchestrator stages a `traycer-host.cmd` wrapper that execs
// `node <bundle>` (Windows has no shebang, so a script wrapper is a `.cmd`,
// not the extensionless file the POSIX dev wrapper uses). Accept both, exe
// first.
const WINDOWS_PROGRAM_NAMES: readonly string[] = [
  "traycer-host.exe",
  "traycer-host.cmd",
  "traycer-host.bat",
];
const POSIX_PROGRAM_NAMES: readonly string[] = ["traycer-host"];
const HOST_PROGRAM_NAMES: ReadonlySet<string> = new Set([
  ...WINDOWS_PROGRAM_NAMES,
  ...POSIX_PROGRAM_NAMES,
]);

/**
 * SHA-256 of each file in an archive that can be the host's program, by the
 * absolute path it is unpacked to. Taken from the archive's own bytes on their
 * way to the disk, so it holds whatever became of the file there.
 */
export type ArchivedProgramSha256 = ReadonlyMap<string, string>;

/** Resolves to `null` for a source that is no archive. */
export async function extractHostSource(
  opts: ExtractOptions,
): Promise<ArchivedProgramSha256 | null> {
  const sourceStat = await stat(opts.source);
  if (sourceStat.isDirectory()) {
    await copyDirectoryShallow(opts.source, opts.targetDir, opts.onEntry);
    return null;
  }
  const ext = extname(opts.source).toLowerCase();
  const lower = opts.source.toLowerCase();
  await mkdir(opts.targetDir, { recursive: true });
  if (
    ext === ".tar" ||
    ext === ".tgz" ||
    ext === ".txz" ||
    lower.endsWith(".tar.gz") ||
    lower.endsWith(".tar.xz")
  ) {
    return extractTarArchive(opts.source, opts.targetDir, opts.onEntry);
  }
  if (ext === ".zip") {
    return extractZipArchive(opts.source, opts.targetDir, opts.onEntry);
  }
  // Bare executable. Copy into the target dir keeping the basename so
  // resolveExecutable() can find it.
  //
  // A single `copyFile` has no interior to report from, so the one tick
  // goes out before it starts rather than after: a ~100MB host binary onto
  // a slow disk is the case worth covering, and a tick that lands after the
  // copy is a tick the watchers never needed.
  opts.onEntry();
  await copyFile(opts.source, join(opts.targetDir, basename(opts.source)));
  return null;
}

// Per top-level entry rather than one bulk `cp` of the whole tree: the bulk
// form reports nothing for however long it runs, which is the silence both
// watchers read as a dead process. Each entry is still copied recursively,
// so the resulting tree is identical.
async function copyDirectoryShallow(
  source: string,
  target: string,
  onEntry: () => void,
): Promise<void> {
  await mkdir(target, { recursive: true });
  const entries = await readdir(source);
  for (const entry of entries) {
    onEntry();
    await cp(join(source, entry), join(target, entry), { recursive: true });
  }
}

// Reject any tar entry whose name is absolute, contains a `..` segment,
// or whose symlink target points outside the target dir. The `tar`
// package returns `false` from its `filter` callback to skip an entry -
// but skipping is too quiet on a hostile archive (the caller still sees
// "extract succeeded"). We instead throw from `onwarn` (mapped via a
// captured flag) so the install fails closed.
async function extractTarArchive(
  source: string,
  targetDir: string,
  onEntry: () => void,
): Promise<ArchivedProgramSha256> {
  let rejected: { entry: string; reason: string } | null = null;
  const entries: ReadEntry[] = [];
  const writeFailures: Error[] = [];
  const programHashes = new Map<string, Hash>();
  // Adds what goes into a host program's file to its checksum. The library's
  // own `transform` could too, but with it one file waits for the other.
  const open: typeof fs.open = async (path, flags, mode) => {
    const file = await fs.open(path, flags, mode);
    if (!HOST_PROGRAM_NAMES.has(basename(String(path)))) return file;
    const hash = createHash("sha256");
    programHashes.set(resolve(String(path)), hash);
    // tar retries the unwritten tail of a short writev with individual writes.
    // Hash only the bytes each call completed, in file order.
    const write = file.write.bind(file);
    const writev = file.writev.bind(file);
    return Object.assign(file, {
      write: async (data: Uint8Array) => {
        const result = await write(data);
        hash.update(data.subarray(0, result.bytesWritten));
        return result;
      },
      writev: async (parts: readonly Uint8Array[]) => {
        const result = await writev(parts);
        let remaining = result.bytesWritten;
        for (const part of parts) {
          if (remaining === 0) break;
          const written = Math.min(remaining, part.length);
          hash.update(part.subarray(0, written));
          remaining -= written;
        }
        return result;
      },
    });
  };
  await tarExtract({
    file: source,
    cwd: targetDir,
    // `tar` reports an entry it could not write only here, and then resolves.
    onwarn: (_code, _message, data) => {
      if (data instanceof Error) writeFailures.push(data);
    },
    onEntry: (entry) => {
      entries.push(entry);
    },
    fs: { ...fs, open },
    // Strip leading components are intentionally NOT enabled - the
    // staged archive lays out the host at the top level by contract.
    // We use the filter to enforce traversal protection on every entry.
    filter: (path, entry) => {
      // The filter is called for each archive entry - `entry` is a
      // ReadEntry at runtime, but the public typing widens to
      // `Stats | ReadEntry` (the same filter is reused for create).
      // Narrow by checking the readable shape we care about.
      let linkPath: string | null = null;
      if (
        entry !== null &&
        typeof entry === "object" &&
        "type" in entry &&
        entry.type === "SymbolicLink" &&
        "linkpath" in entry &&
        typeof entry.linkpath === "string"
      ) {
        linkPath = entry.linkpath;
      }
      const reason = unsafeEntryReason(path, linkPath);
      if (reason !== null) {
        if (rejected === null) rejected = { entry: path, reason };
        return false;
      }
      onEntry();
      return true;
    },
  });
  if (rejected !== null) {
    const detail: { entry: string; reason: string } = rejected;
    throw cliError({
      code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
      message: `host install: refused unsafe tar entry '${detail.entry}': ${detail.reason}`,
      details: { source, entry: detail.entry, reason: detail.reason },
      exitCode: 1,
    });
  }
  const diskFull = writeFailures.find(isDiskFullError);
  if (diskFull !== undefined) throw diskFull;
  // By path, because a later entry replaces an earlier one of the same name.
  const unpacked = new Map<string, number | null>();
  for (const entry of entries) {
    unpacked.set(
      // Unset for an entry `tar` refused, which then counts as missing.
      entry.absolute ?? join(targetDir, entry.path),
      TAR_FILE_TYPES.has(entry.type) ? entry.size : null,
    );
  }
  await assertFilesComplete(source, unpacked, writeFailures.at(0) ?? null);
  return new Map(
    [...programHashes].map(([path, hash]) => [path, hash.digest("hex")]),
  );
}

const TAR_FILE_TYPES: ReadonlySet<string> = new Set([
  "File",
  "OldFile",
  "ContiguousFile",
]);

/**
 * Compares the unpacked files with the sizes the archive's own headers give.
 * `null` marks an entry that is not a file with a body. `cause` is the first
 * failure the unpacking reported: alone it proves nothing, because a mode or
 * a link the file system refuses is reported the same way.
 */
async function assertFilesComplete(
  source: string,
  sizeByPath: ReadonlyMap<string, number | null>,
  cause: Error | null,
): Promise<void> {
  for (const [path, expectedBytes] of sizeByPath) {
    if (expectedBytes === null) continue;
    const actualBytes = await fileSize(path);
    if (actualBytes === expectedBytes) continue;
    throw cliError({
      code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
      message: `host install: '${basename(path)}' was not unpacked completely (${actualBytes === null ? "missing" : `${String(actualBytes)} of ${String(expectedBytes)} bytes`})`,
      details: {
        source,
        path,
        expectedBytes,
        actualBytes,
        cause: cause === null ? null : cause.message,
      },
      exitCode: 1,
    });
  }
}

async function fileSize(path: string): Promise<number | null> {
  try {
    const stats = await lstat(path);
    return stats.isFile() ? stats.size : null;
  } catch {
    return null;
  }
}

async function extractZipArchive(
  source: string,
  targetDir: string,
  onEntry: () => void,
): Promise<ArchivedProgramSha256> {
  const programSha256 = new Map<string, string>();
  const zip = new StreamZip.async({ file: source });
  try {
    const entries = await zip.entries();
    for (const entry of Object.values(entries)) {
      const reason = unsafeEntryReason(entry.name, null);
      if (reason !== null) {
        throw cliError({
          code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
          message: `host install: refused unsafe zip entry '${entry.name}': ${reason}`,
          details: { source, entry: entry.name, reason },
          exitCode: 1,
        });
      }
    }
    // File by file, because the library's own `extract` listens for no error
    // on the files it writes: on a full disk that ends the whole process.
    for (const entry of Object.values(entries)) {
      const path = join(targetDir, entry.name);
      if (entry.isDirectory) {
        await mkdir(path, { recursive: true });
        continue;
      }
      await mkdir(dirname(path), { recursive: true });
      const hash = HOST_PROGRAM_NAMES.has(basename(entry.name))
        ? createHash("sha256")
        : null;
      await pipeline(
        await zip.stream(entry),
        async function* (chunks: AsyncIterable<Uint8Array>) {
          for await (const chunk of chunks) {
            hash?.update(chunk);
            yield chunk;
          }
        },
        createWriteStream(path),
      );
      if (hash !== null) programSha256.set(resolve(path), hash.digest("hex"));
      onEntry();
    }
    await assertFilesComplete(
      source,
      new Map(
        Object.values(entries).map((entry) => [
          join(targetDir, entry.name),
          entry.isDirectory ? null : entry.size,
        ]),
      ),
      null,
    );
    return programSha256;
  } finally {
    await zip.close();
  }
}

// Returns null if the entry path/linkpath is safe to extract under any
// target dir, or a human-readable reason string if it must be rejected.
function unsafeEntryReason(
  entryPath: string,
  linkPath: string | null,
): string | null {
  if (entryPath.length === 0) return "entry name is empty";
  if (isAbsolute(entryPath)) return "entry name is an absolute path";
  if (entryPath.startsWith("/") || entryPath.startsWith("\\")) {
    return "entry name starts with a path separator";
  }
  const normalised = normalize(entryPath);
  const segments = normalised.split(/[\\/]/).filter((s) => s.length > 0);
  if (segments.some((segment) => segment === "..")) {
    return "entry name contains a parent-directory segment";
  }
  if (normalised.startsWith(`..${sep}`) || normalised === "..") {
    return "entry name escapes the target directory";
  }
  if (linkPath !== null) {
    if (isAbsolute(linkPath)) return "symlink target is absolute";
    const normalisedLink = normalize(linkPath);
    const linkSegments = normalisedLink
      .split(/[\\/]/)
      .filter((s) => s.length > 0);
    if (linkSegments.some((segment) => segment === "..")) {
      return "symlink target escapes the target directory";
    }
  }
  return null;
}

// Locate the host executable inside a staged install directory.
// Strategy:
//   1. Look for an expected executable name at the top level.
//   2. Otherwise descend one level - registry tarballs typically wrap
//      the binary in a versioned subdirectory.
export async function resolveHostExecutable(
  installDir: string,
  platform: NodeJS.Platform,
): Promise<string> {
  const expectedNames =
    platform === "win32" ? WINDOWS_PROGRAM_NAMES : POSIX_PROGRAM_NAMES;

  for (const name of expectedNames) {
    const direct = join(installDir, name);
    if (await exists(direct)) return direct;
  }

  const entries = await readdir(installDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    for (const name of expectedNames) {
      const nested = join(installDir, entry.name, name);
      if (await exists(nested)) return nested;
    }
  }
  throw cliError({
    code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
    message: `host install: expected executable '${expectedNames.join("' / '")}' not found in staged install at ${installDir}`,
    details: { installDir, expectedNames },
    exitCode: 1,
  });
}

/** The refusal of a host program whose bytes on the disk are not the archive's. */
export function damagedProgramError(path: string): CliError {
  return cliError({
    code: CLI_ERROR_CODES.HOST_INSTALL_FAILED,
    message: `host install: '${basename(path)}' on this disk is not the one in the archive`,
    details: { path },
    exitCode: 1,
  });
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

// Exported for tests so a fixture archive built with the `tar` create
// API can exercise the traversal protection without going through the
// full install pipeline.
export const __unsafeEntryReasonForTest = unsafeEntryReason;
