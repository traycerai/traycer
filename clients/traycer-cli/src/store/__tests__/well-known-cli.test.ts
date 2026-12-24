import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import type { PathLike } from "node:fs";
import { lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Environment } from "../../runner/environment";
import type { CliInstallSource } from "../../manifest/cli-manifest";

// `store/paths` binds its home root from `os.homedir()` at module load -
// mirror the established pattern
// (`commands/__tests__/cli-finalize-upgrade.test.ts`) so each test's dynamic
// import of `../well-known-cli` (and the `../paths` it pulls in) binds to a
// fresh tmp HOME instead of the real one.
const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

// `node:sea` is absent under interpreter runs (bun, tsx); `isPackagedRun` in
// `well-known-cli.ts` treats an import failure as "not packaged". Mock it
// with mutable state so individual tests can flip "packaged" on and off -
// mirrors `service/__tests__/cli-binary.test.ts`, which mocks the same
// module for the same reason.
const seaState = vi.hoisted(() => ({ current: false }));
vi.mock("node:sea", () => ({ isSea: () => seaState.current }));

// The win32 publish-failure test rejects every staging-file rename to the
// stable slot, including retries, while allowing the `.old-*` restore rename
// through. This exercises the real on-disk recovery path without making a
// transient failure disappear on retry.
const renameControl = vi.hoisted(() => ({
  callCount: 0,
  publishAttempts: 0,
  restoreAttempts: 0,
  failPublishTarget: null as string | null,
}));
// A deliberately far-future, arbitrary timestamp the copyFile race mock
// below stamps onto its replacement file. The race test tells "mirrored"
// from "not mirrored" by comparing the slot's mtime against this fixed
// value rather than against a second live `Date.now()` read - two
// independent "now" timestamps taken milliseconds apart can otherwise round
// to the exact same millisecond and make the assertion flaky regardless of
// which way the production code behaves.
const RACE_REPLACEMENT_MTIME = vi.hoisted(
  () => new Date("2099-06-15T12:00:00.000Z"),
);
// Lets the mtime-mirroring race test (Fix 2: `stageWellKnownCliBinary` stats
// `source` on BOTH sides of the copy) intercept exactly one `copyFile` call
// by its `src` path. After performing the REAL copy - so the staged file
// gets the ORIGINAL bytes, exactly like a copy that started just before an
// installer landed - it atomically replaces the source out from under it
// (write to a sibling temp path, stamp it with the distinctive mtime above,
// then `rename` over the source), which changes ino/dev/mtimeMs the same
// way a package manager's atomic install would. Cleared after it fires once
// so it never fires for any OTHER `copyFile` call in the same or a later
// test. Every other test in this file leaves `raceSourcePath` null, so
// every `copyFile` call is a plain passthrough.
const copyFileControl = vi.hoisted(() => ({
  raceSourcePath: null as string | null,
}));
// Lets the mtime-reproducibility probe test (`canReproduceMtime`) simulate a
// filesystem that cannot mirror timestamps at all - `utimes` unsupported, or
// coarser granularity than the source's - by making every `utimes` call a
// pure no-op: it resolves without touching the target, so the probe file
// keeps whatever mtime `writeFile` gave it and the round-trip comparison
// fails exactly like it would on such a filesystem. A control flag cleared
// in `beforeEach`, same as the controls above, so it can never leak into
// another test's real `utimes` calls - including `stageWellKnownCliBinary`'s
// own mtime-mirroring step, which every "stages successfully" test in this
// file depends on.
const utimesControl = vi.hoisted(() => ({ noop: false }));
// Lets the manifest-binary-stat-fault test intercept `stat` for exactly one
// path - the manifest's nominated binary - and throw a non-ENOENT error
// (EACCES), passthrough for every other path. `null` (the `beforeEach`
// default) means no interception at all.
const statControl = vi.hoisted(() => ({
  failEaccesForPath: null as string | null,
}));
// What reached the disk and what moved, in order: a `sync:<path>` once a
// flush returned, a `rename:<from>><to>` once a rename did.
const disk = vi.hoisted(() => ({ events: [] as string[] }));
const openControl = vi.hoisted(() => ({
  watchedPath: null as string | null,
  attempts: 0,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      if (args[0] === openControl.watchedPath) openControl.attempts += 1;
      const handle = await actual.open(...args);
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        await sync();
        disk.events.push(`sync:${String(args[0])}`);
      };
      return handle;
    },
    rename: async (oldPath: PathLike, newPath: PathLike): Promise<void> => {
      renameControl.callCount += 1;
      const from = String(oldPath);
      const to = String(newPath);
      if (
        renameControl.failPublishTarget === to &&
        from.includes(".staging-")
      ) {
        renameControl.publishAttempts += 1;
        throw new Error("simulated publish rename failure");
      }
      if (renameControl.failPublishTarget === to && from.includes(".old-"))
        renameControl.restoreAttempts += 1;
      await actual.rename(oldPath, newPath);
      disk.events.push(`rename:${from}>${to}`);
    },
    copyFile: async (src: PathLike, dest: PathLike): Promise<void> => {
      await actual.copyFile(src, dest);
      if (src !== copyFileControl.raceSourcePath) return;
      const racedPath = copyFileControl.raceSourcePath;
      copyFileControl.raceSourcePath = null;
      const replacement = `${racedPath}.race-replacement`;
      await actual.writeFile(
        replacement,
        "bytes from a racing installer that replaced the source mid-copy",
      );
      await actual.utimes(
        replacement,
        RACE_REPLACEMENT_MTIME,
        RACE_REPLACEMENT_MTIME,
      );
      await actual.rename(replacement, racedPath);
    },
    utimes: async (
      path: PathLike,
      atime: string | number | Date,
      mtime: string | number | Date,
    ): Promise<void> => {
      if (utimesControl.noop) return;
      await actual.utimes(path, atime, mtime);
    },
    stat: async (path: PathLike) => {
      if (
        statControl.failEaccesForPath !== null &&
        path === statControl.failEaccesForPath
      ) {
        throw Object.assign(
          new Error("simulated EACCES reading manifest binary"),
          { code: "EACCES" },
        );
      }
      return actual.stat(path);
    },
  };
});

// The downgrade guard (`slotOutranksRunning`) spawns `<slot> --version`
// before an UNANCHORED stage over an existing regular-file slot. Mocked the
// same way `service/__tests__/cli-binary.test.ts` mocks this module:
// callback-style, PLUS `util.promisify.custom` on the mock function -
// without that, production's `promisify(execFile)` would fall back to the
// plain callback convention, resolve `undefined` for `{ stdout }`, and every
// probe would hang or throw for the wrong reason rather than exercising the
// version-comparison logic this suite pins.
//
// Driven from `slotProbeControl.versionForPath`. The DEFAULT for any path
// NOT in the map is a spawn failure - simulating what actually happens when
// `execFile` is pointed at one of this suite's plain-text fixture binaries -
// so every EXISTING test in this file (none of which populate the map) keeps
// staging after a failed probe exactly as it did before this guard existed.
//
// `spawnedPaths` records every probe the planner actually issues. Some
// properties here are about a spawn NOT happening - probing a slot that is
// a symlink re-enters this planner in the child and recurses - and a
// verdict assertion cannot see that: the recursive and the non-recursive
// plan agree on the bytes, and differ only in what they spawned.
//
// `onSpawn` is what a path assertion still cannot reach: WHAT THE CHILD DOES.
// A probe launches a packaged CLI, and a packaged CLI runs this same refresh
// before commander parses `--version` - so "which path was spawned" and "does
// spawning it recurse" are different questions, and a mock that only prints a
// canned version answers the first while silently passing the second. A test
// that cares installs a child here that re-enters the real entry point under
// the spawned binary's identity, which is the only shape that can fail on
// recursion. Default `null` - a process that merely prints - keeps every
// other test in this file at one level.
const slotProbeControl = vi.hoisted(() => ({
  versionForPath: new Map<string, string>(),
  spawnedPaths: [] as string[],
  onSpawn: null as ((file: string) => Promise<void>) | null,
}));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  const { readFileSync, statSync } = await import("node:fs");
  // A version belongs to BYTES, not to a path, and the difference is only
  // invisible while nothing copies. Staging copies: a probe of a slot that
  // was just staged from a mapped fixture is a probe of that fixture's
  // image, and it reports that fixture's version - so a path-keyed lookup
  // alone would answer "not executable" for a binary the map describes,
  // which reads as a downgrade the production code did not commit. The
  // mapped path stays the fast path; identical content is how a copy is
  // recognised as the same program.
  const versionOf = (file: string): string | undefined => {
    const direct = slotProbeControl.versionForPath.get(file);
    if (direct !== undefined) return direct;
    let bytes: string;
    try {
      bytes = readFileSync(file, "utf8");
    } catch {
      return undefined;
    }
    for (const [path, version] of slotProbeControl.versionForPath) {
      try {
        if (statSync(path).isFile() && readFileSync(path, "utf8") === bytes) {
          return version;
        }
      } catch {
        continue;
      }
    }
    return undefined;
  };
  const run = (
    file: string,
  ): { readonly error: Error | null; readonly stdout: string } => {
    const mapped = versionOf(file);
    if (mapped === undefined) {
      return {
        error: Object.assign(
          new Error(`simulated non-executable spawn for ${file}`),
          { code: "ENOEXEC" },
        ),
        stdout: "",
      };
    }
    return { error: null, stdout: mapped };
  };
  const mockExecFile = (
    file: string,
    _args: readonly string[],
    _options: unknown,
    callback: (error: Error | null, stdout: string, stderr: string) => void,
  ): unknown => {
    slotProbeControl.spawnedPaths.push(file);
    const { error, stdout } = run(file);
    callback(error, stdout, "");
    return {};
  };
  Object.defineProperty(mockExecFile, promisify.custom, {
    value: async (
      file: string,
    ): Promise<{ stdout: string; stderr: string }> => {
      // Recorded at LAUNCH, before the child runs, so a re-entrant child's
      // own spawns land after its parent's in `spawnedPaths`.
      slotProbeControl.spawnedPaths.push(file);
      const child = slotProbeControl.onSpawn;
      if (child !== null) await child(file);
      const { error, stdout } = run(file);
      if (error !== null) throw error;
      return { stdout, stderr: "" };
    },
  });
  return { ...actual, execFile: mockExecFile };
});

const ORIGINAL_HOME = process.env.HOME;
const ORIGINAL_USERPROFILE = process.env.USERPROFILE;
const ENVIRONMENT: Environment = "production";
let workHome: string;

beforeEach(() => {
  workHome = mkdtempSync(join(tmpdir(), "traycer-cli-well-known-test-"));
  osHome.current = workHome;
  process.env.HOME = workHome;
  process.env.USERPROFILE = workHome;
  seaState.current = false;
  renameControl.callCount = 0;
  renameControl.publishAttempts = 0;
  renameControl.restoreAttempts = 0;
  renameControl.failPublishTarget = null;
  copyFileControl.raceSourcePath = null;
  utimesControl.noop = false;
  statControl.failEaccesForPath = null;
  openControl.watchedPath = null;
  openControl.attempts = 0;
  slotProbeControl.versionForPath = new Map();
  slotProbeControl.spawnedPaths = [];
  slotProbeControl.onSpawn = null;
  vi.resetModules();
});

afterEach(() => {
  if (ORIGINAL_HOME === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = ORIGINAL_HOME;
  }
  if (ORIGINAL_USERPROFILE === undefined) {
    delete process.env.USERPROFILE;
  } else {
    process.env.USERPROFILE = ORIGINAL_USERPROFILE;
  }
  rmSync(workHome, { recursive: true, force: true });
});

describe("wellKnownCliBinaryPath", () => {
  it("resolves to <cliInstallHomeDir>/bin/traycer[.exe]", async () => {
    const { wellKnownCliBinaryPath } = await import("../well-known-cli");
    const { cliInstallHomeDir } = await import("../paths");
    const expectedBasename =
      process.platform === "win32" ? "traycer.exe" : "traycer";
    expect(wellKnownCliBinaryPath(ENVIRONMENT)).toBe(
      join(cliInstallHomeDir(ENVIRONMENT), "bin", expectedBasename),
    );
  });
});

describe("isInterpreterDistribution", () => {
  // One row per CliInstallSource. `writeMarkSource`
  // (commands/cli-mark-source.ts) and `resolveServiceCliInvocation`
  // (service/cli-binary.ts) both gate slot-staging on this single
  // predicate - the completeness check below fails the moment
  // VALID_CLI_INSTALL_SOURCES gains a source without a matching row here,
  // rather than letting a new source silently default to "not an
  // interpreter" and stage a slot for it sight unseen.
  const CASES: ReadonlyArray<{
    readonly source: CliInstallSource;
    readonly interpreter: boolean;
  }> = [
    { source: "npm", interpreter: true },
    { source: "homebrew", interpreter: false },
    { source: "desktop", interpreter: false },
    { source: "manual", interpreter: false },
    { source: "apt", interpreter: false },
    { source: "rpm", interpreter: false },
    { source: "winget", interpreter: false },
    { source: "scoop", interpreter: false },
  ];

  it.each(CASES)(
    "returns $interpreter for source=$source",
    async ({ source, interpreter }) => {
      const { isInterpreterDistribution } = await import("../well-known-cli");
      expect(isInterpreterDistribution(source)).toBe(interpreter);
    },
  );

  it("covers every source in VALID_CLI_INSTALL_SOURCES - a new source there needs a row above", async () => {
    const { VALID_CLI_INSTALL_SOURCES } =
      await import("../../manifest/cli-manifest");
    const coveredSources = new Set(CASES.map((row) => row.source));
    expect(coveredSources).toEqual(new Set(VALID_CLI_INSTALL_SOURCES));
  });
});

describe("stageWellKnownCliBinary", () => {
  // Windows opens no folder, so it has no folder flush.
  it.skipIf(process.platform === "win32")(
    "has the copy on the disk before it takes the slot, and the folder after",
    async () => {
      const { stageWellKnownCliBinary, wellKnownCliBinaryPath } =
        await import("../well-known-cli");
      const target = join(workHome, "real-binary");
      writeFileSync(target, "binary-one");
      disk.events = [];

      await stageWellKnownCliBinary({
        environment: ENVIRONMENT,
        binaryPath: target,
      });

      const slot = wellKnownCliBinaryPath(ENVIRONMENT);
      const published = disk.events.findIndex(
        (event) => event.startsWith("rename:") && event.endsWith(`>${slot}`),
      );
      expect(published).toBeGreaterThanOrEqual(0);
      const copy = disk.events[published].slice(
        "rename:".length,
        -`>${slot}`.length,
      );
      expect(disk.events.slice(0, published)).toContain(`sync:${copy}`);
      expect(disk.events.slice(published + 1)).toContain(
        `sync:${dirname(slot)}`,
      );
    },
  );

  it("stages a regular-file copy of the binary's bytes at the well-known path", async () => {
    const { stageWellKnownCliBinary, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const target = join(workHome, "real-binary");
    writeFileSync(target, "binary-one");

    const result = await stageWellKnownCliBinary({
      environment: ENVIRONMENT,
      binaryPath: target,
    });

    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    expect(result).toEqual({ staged: "staged", wellKnownPath });
    const stat = await lstat(wellKnownPath);
    expect(stat.isSymbolicLink()).toBe(false);
    expect(stat.isFile()).toBe(true);
    // The POSIX chmod branch never runs on win32 - Windows has no
    // equivalent notion of an 0o755 mode bit.
    if (process.platform !== "win32") {
      expect(stat.mode & 0o777).toBe(0o755);
    }
    expect(readFileSync(wellKnownPath, "utf8")).toBe("binary-one");
  });

  it("re-staging over an already-staged slot replaces its bytes with the second binary's", async () => {
    const { stageWellKnownCliBinary, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const first = join(workHome, "binary-one");
    const second = join(workHome, "binary-two");
    writeFileSync(first, "binary-one");
    writeFileSync(second, "binary-two");

    const firstResult = await stageWellKnownCliBinary({
      environment: ENVIRONMENT,
      binaryPath: first,
    });
    expect(firstResult.staged).toBe("staged");

    const secondResult = await stageWellKnownCliBinary({
      environment: ENVIRONMENT,
      binaryPath: second,
    });

    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    expect(secondResult).toEqual({ staged: "staged", wellKnownPath });
    expect(readFileSync(wellKnownPath, "utf8")).toBe("binary-two");
  });

  it("replaces an existing unrelated regular file at the well-known path with the staged bytes", async () => {
    const { stageWellKnownCliBinary, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    writeFileSync(wellKnownPath, "stale copy");
    const target = join(workHome, "real-binary");
    writeFileSync(target, "binary bytes");

    const result = await stageWellKnownCliBinary({
      environment: ENVIRONMENT,
      binaryPath: target,
    });

    expect(result).toEqual({ staged: "staged", wellKnownPath });
    const stat = await lstat(wellKnownPath);
    expect(stat.isSymbolicLink()).toBe(false);
    expect(stat.isFile()).toBe(true);
    expect(readFileSync(wellKnownPath, "utf8")).toBe("binary bytes");
  });

  // Windows symlink creation needs Developer Mode (or an elevated prompt),
  // which CI runners don't grant - `symlinkSync` itself would throw before
  // the behavior under test ever runs.
  it.skipIf(process.platform === "win32")(
    "upgrades a legacy symlink at the well-known path to a regular-file copy (rename swallows the old symlink)",
    async () => {
      const { stageWellKnownCliBinary, wellKnownCliBinaryPath } =
        await import("../well-known-cli");
      const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
      mkdirSync(dirname(wellKnownPath), { recursive: true });
      // A leftover symlink from a pre-copy install, pointing anywhere - the
      // rename-into-place must replace it outright, not follow or preserve it.
      symlinkSync(join(workHome, "nonexistent-legacy-target"), wellKnownPath);
      const target = join(workHome, "real-binary");
      writeFileSync(target, "binary bytes");

      const result = await stageWellKnownCliBinary({
        environment: ENVIRONMENT,
        binaryPath: target,
      });

      expect(result).toEqual({ staged: "staged", wellKnownPath });
      const stat = await lstat(wellKnownPath);
      expect(stat.isSymbolicLink()).toBe(false);
      expect(stat.isFile()).toBe(true);
      expect(readFileSync(wellKnownPath, "utf8")).toBe("binary bytes");
    },
  );

  it("returns already-well-known when binaryPath equals the well-known path, without re-staging it", async () => {
    const { stageWellKnownCliBinary, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    writeFileSync(wellKnownPath, "the real binary");

    const result = await stageWellKnownCliBinary({
      environment: ENVIRONMENT,
      binaryPath: wellKnownPath,
    });

    expect(result).toEqual({ staged: "already-well-known", wellKnownPath });
    const stat = await lstat(wellKnownPath);
    expect(stat.isSymbolicLink()).toBe(false);
    expect(stat.isFile()).toBe(true);
    expect(readFileSync(wellKnownPath, "utf8")).toBe("the real binary");
  });

  it("returns a failed outcome without throwing when the well-known slot's parent cannot be created", async () => {
    const { stageWellKnownCliBinary, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const { cliInstallHomeDir } = await import("../paths");
    const parentDir = cliInstallHomeDir(ENVIRONMENT);
    const binDirPath = join(parentDir, "bin");
    // A REGULAR FILE at the parent dir path (`bin`) makes
    // `mkdir(dirname(wellKnownPath), { recursive: true })` fail.
    mkdirSync(parentDir, { recursive: true });
    writeFileSync(binDirPath, "not a directory");
    const target = join(workHome, "real-binary");
    writeFileSync(target, "binary bytes");

    const result = await stageWellKnownCliBinary({
      environment: ENVIRONMENT,
      binaryPath: target,
    });

    expect(result.staged).toBe("failed");
    if (result.staged === "failed") {
      expect(result.wellKnownPath).toBe(wellKnownCliBinaryPath(ENVIRONMENT));
      expect(result.errorName.length).toBeGreaterThan(0);
      expect(result.errorMessage.length).toBeGreaterThan(0);
    }
  });

  it("leaves no .staging- leftovers behind after a failure", async () => {
    const { stageWellKnownCliBinary } = await import("../well-known-cli");
    const { cliInstallHomeDir } = await import("../paths");
    const parentDir = cliInstallHomeDir(ENVIRONMENT);
    const binDirPath = join(parentDir, "bin");
    mkdirSync(parentDir, { recursive: true });
    writeFileSync(binDirPath, "not a directory");
    const target = join(workHome, "real-binary");
    writeFileSync(target, "binary bytes");

    const result = await stageWellKnownCliBinary({
      environment: ENVIRONMENT,
      binaryPath: target,
    });

    expect(result.staged).toBe("failed");
    if (existsSync(parentDir)) {
      const entries = readdirSync(parentDir);
      expect(entries.some((entry) => entry.includes(".staging-"))).toBe(false);
    }
  });

  // Windows-only recovery path: `stageWellKnownCliBinary` renames a
  // pre-existing slot binary out of the way before publishing the new one (a running
  // image blocks delete/overwrite but permits being renamed itself). If the
  // publish rename then fails - antivirus holding the staged file, a racing
  // installer, a transient share violation - the aside binary must be moved
  // BACK so an already-registered service keeps launching the CLI it was
  // launching before this attempt, never landing on "slot absent".
  it("restores the original slot bytes when the win32 publish rename fails after the rename-aside succeeded", async () => {
    const platformDescriptor = Object.getOwnPropertyDescriptor(
      process,
      "platform",
    );
    const originalSystemRoot = process.env.SystemRoot;
    const originalSYSTEMROOT = process.env.SYSTEMROOT;
    let windows: typeof import("../../service/platforms/windows") | null = null;
    try {
      if (platformDescriptor === undefined) {
        throw new Error("process.platform descriptor missing");
      }
      process.env.SystemRoot = join(workHome, "isolated-windows-root");
      process.env.SYSTEMROOT = join(workHome, "isolated-windows-root");
      Object.defineProperty(process, "platform", {
        ...platformDescriptor,
        value: "win32",
        configurable: true,
      });
      windows = await import("../../service/platforms/windows");
      windows.setWindowsDefinitionDepsForTests({
        queryTaskXml: async () => ({ kind: "absent" }),
        predictCli: async () => {
          throw new Error("predictCli should not be called");
        },
        resolveCli: async () => {
          throw new Error("resolveCli should not be called");
        },
      });
      windows.setWindowsTaskHiddenProbeForTests(async () => false);

      const { stageWellKnownCliBinary, wellKnownCliBinaryPath } =
        await import("../well-known-cli");
      const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
      renameControl.failPublishTarget = wellKnownPath;
      mkdirSync(dirname(wellKnownPath), { recursive: true });
      const originalBytes = "original slot bytes";
      writeFileSync(wellKnownPath, originalBytes);
      const target = join(workHome, "new-binary");
      writeFileSync(target, "new binary bytes that must never publish");

      const result = await stageWellKnownCliBinary({
        environment: ENVIRONMENT,
        binaryPath: target,
      });

      expect(result.staged).toBe("failed");
      expect(renameControl.publishAttempts).toBeGreaterThan(0);
      expect(renameControl.restoreAttempts).toBe(1);
      if (result.staged === "failed") {
        expect(result.wellKnownPath).toBe(wellKnownPath);
        expect(result.errorName.length).toBeGreaterThan(0);
        expect(result.errorMessage.length).toBeGreaterThan(0);
      }
      const stat = await lstat(wellKnownPath);
      expect(stat.isSymbolicLink()).toBe(false);
      expect(stat.isFile()).toBe(true);
      expect(readFileSync(wellKnownPath, "utf8")).toBe(originalBytes);
      // The restore MOVES the aside file back rather than copying it, so
      // no `.old-*` leftover should remain once it succeeds.
      const leftovers = readdirSync(dirname(wellKnownPath)).filter((entry) =>
        entry.includes(".old-"),
      );
      expect(leftovers).toEqual([]);
    } finally {
      windows?.setWindowsDefinitionDepsForTests(null);
      windows?.setWindowsTaskHiddenProbeForTests(null);
      if (platformDescriptor !== undefined)
        Object.defineProperty(process, "platform", platformDescriptor);
      renameControl.callCount = 0;
      renameControl.publishAttempts = 0;
      renameControl.restoreAttempts = 0;
      renameControl.failPublishTarget = null;
      if (originalSystemRoot === undefined) {
        delete process.env.SystemRoot;
      } else {
        process.env.SystemRoot = originalSystemRoot;
      }
      if (originalSYSTEMROOT === undefined) {
        delete process.env.SYSTEMROOT;
      } else {
        process.env.SYSTEMROOT = originalSYSTEMROOT;
      }
    }
  });

  // Sweep tests exercise `sweepSlotLeftovers` indirectly through
  // `stageWellKnownCliBinary`, which is its only caller - see the sweep's
  // own doc comment in well-known-cli.ts for the full reasoning. Both the
  // `.staging-` and `.old-` prefixes are age-gated, on different clocks: a
  // `.staging-` orphan's age comes from `stat`, but an `.old-` aside's age
  // comes from the timestamp encoded in its NAME - a rename doesn't change
  // mtime, and staging mirrors the source binary's mtime onto the slot, so
  // an aside file's mtime is its binary's timestamp, not the rename's.
  it("removes a .staging- orphan older than the 1 hour cutoff during the next staging", async () => {
    const { stageWellKnownCliBinary, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    const orphanPath = `${wellKnownPath}.staging-77777-killed-attempt`;
    writeFileSync(orphanPath, "half-copied leftover from a killed staging");
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(orphanPath, old, old);
    const source = join(workHome, "real-binary");
    writeFileSync(source, "binary bytes");

    const result = await stageWellKnownCliBinary({
      environment: ENVIRONMENT,
      binaryPath: source,
    });

    expect(result.staged).toBe("staged");
    expect(existsSync(orphanPath)).toBe(false);
  });

  it("does not remove a FRESH .staging- orphan, which may belong to a live concurrent writer", async () => {
    const { stageWellKnownCliBinary, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    const orphanPath = `${wellKnownPath}.staging-88888-concurrent-writer`;
    writeFileSync(orphanPath, "in-flight copy from another installer");
    const source = join(workHome, "real-binary");
    writeFileSync(source, "binary bytes");

    const result = await stageWellKnownCliBinary({
      environment: ENVIRONMENT,
      binaryPath: source,
    });

    expect(result.staged).toBe("staged");
    expect(existsSync(orphanPath)).toBe(true);
  });

  it("stages successfully with both a stale and a fresh .staging- orphan present, landing the new bytes", async () => {
    const { stageWellKnownCliBinary, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    const staleOrphan = `${wellKnownPath}.staging-11111-stale`;
    writeFileSync(staleOrphan, "stale orphan");
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(staleOrphan, old, old);
    const freshOrphan = `${wellKnownPath}.staging-22222-fresh`;
    writeFileSync(freshOrphan, "fresh orphan");
    const source = join(workHome, "real-binary");
    const sourceBytes = "the newly staged binary bytes";
    writeFileSync(source, sourceBytes);

    const result = await stageWellKnownCliBinary({
      environment: ENVIRONMENT,
      binaryPath: source,
    });

    // The sweep also runs against the current invocation's OWN staging
    // file, skipped by name rather than by age - a successful stage with
    // unrelated orphans present is proof it never mistook its own
    // in-flight copy for one of them.
    expect(result.staged).toBe("staged");
    expect(readFileSync(wellKnownPath, "utf8")).toBe(sourceBytes);
    expect(existsSync(staleOrphan)).toBe(false);
    expect(existsSync(freshOrphan)).toBe(true);
  });

  // Old-copy sweep tests exercise the SAME sweep, but the age comes from the
  // timestamp encoded in the `.old-` name rather than from `stat` - see
  // `asideStampedAt`'s doc comment for why a rename can't be aged via mtime.
  it("does not remove a FRESH .old- aside, which may still be the slot's only rollback copy", async () => {
    const { stageWellKnownCliBinary, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    const asidePath = `${wellKnownPath}.old-${Date.now()}-4242`;
    writeFileSync(asidePath, "rollback copy from an in-flight rename-aside");
    // Deliberately give this FRESH aside an OLD mtime. Age is read from the
    // NAME's embedded Date.now(), never from `stat` - a rename doesn't
    // change mtime, and staging mirrors the source binary's own mtime onto
    // the slot, so an aside's real mtime is its binary's timestamp and
    // would misread as ancient if the sweep ever consulted it. This file
    // surviving the sweep is proof the code reads the name, not the mtime.
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(asidePath, old, old);
    const source = join(workHome, "real-binary");
    writeFileSync(source, "binary bytes");

    const result = await stageWellKnownCliBinary({
      environment: ENVIRONMENT,
      binaryPath: source,
    });

    expect(result.staged).toBe("staged");
    expect(existsSync(asidePath)).toBe(true);
  });

  it("removes a STALE .old- aside past the 5 minute inflight window", async () => {
    const { stageWellKnownCliBinary, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    const asidePath = `${wellKnownPath}.old-${Date.now() - 10 * 60 * 1000}-4242`;
    writeFileSync(asidePath, "aside left behind by a publish that finished");
    const source = join(workHome, "real-binary");
    writeFileSync(source, "binary bytes");

    const result = await stageWellKnownCliBinary({
      environment: ENVIRONMENT,
      binaryPath: source,
    });

    expect(result.staged).toBe("staged");
    expect(existsSync(asidePath)).toBe(false);
  });

  it("removes an unstamped legacy .old- aside whose name predates the stamp convention", async () => {
    const { stageWellKnownCliBinary, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    const asidePath = `${wellKnownPath}.old-legacy-name`;
    writeFileSync(asidePath, "aside with no parseable timestamp in its name");
    const source = join(workHome, "real-binary");
    writeFileSync(source, "binary bytes");

    const result = await stageWellKnownCliBinary({
      environment: ENVIRONMENT,
      binaryPath: source,
    });

    expect(result.staged).toBe("staged");
    expect(existsSync(asidePath)).toBe(false);
  });

  // Regression test: on a FROM-SCRATCH install nothing under the CLI
  // install home exists yet, so this call is the first writer of the whole
  // `~/.traycer/cli` chain. A bare `mkdir(dirname(wellKnownPath), {
  // recursive: true })` (no explicit mode) would create that entire chain
  // at the process umask - typically 0o755 - leaving the install home
  // world-traversable for the life of the install. `stageWellKnownCliBinary`
  // creates the install home through `ensureCliInstallHomeDir` BEFORE the bin
  // directory, so both must land at 0o700 even though this single invocation
  // created every directory in the chain.
  it.skipIf(process.platform === "win32")(
    "creates the CLI install home directory (and its bin subdir) at mode 0o700 when nothing under it exists yet",
    async () => {
      const { stageWellKnownCliBinary, wellKnownCliBinaryPath } =
        await import("../well-known-cli");
      const { cliInstallHomeDir } = await import("../paths");
      const target = join(workHome, "real-binary");
      writeFileSync(target, "binary bytes");

      const result = await stageWellKnownCliBinary({
        environment: ENVIRONMENT,
        binaryPath: target,
      });

      expect(result.staged).toBe("staged");
      const installHomeDir = cliInstallHomeDir(ENVIRONMENT);
      expect(statSync(installHomeDir).mode & 0o777).toBe(0o700);
      const binDir = dirname(wellKnownCliBinaryPath(ENVIRONMENT));
      expect(statSync(binDir).mode & 0o777).toBe(0o700);
    },
  );

  // The population the test above CANNOT reach, and the one that matters
  // more: a machine that already has a CLI install. `mkdir` applies its mode
  // only to directories it actually creates, so on every pre-existing install
  // - anything staged before the 0o700 default, or a home Desktop created
  // first at the process umask - the mode is whatever the first writer chose
  // and a create-only fix never touches it. Since that directory holds the
  // credentials file, hardening only fresh machines would leave the users who
  // already have credentials on disk exactly where they were.
  it.skipIf(process.platform === "win32")(
    "repairs an EXISTING install home and bin directory from 0o755 to 0o700",
    async () => {
      const { stageWellKnownCliBinary, wellKnownCliBinaryPath } =
        await import("../well-known-cli");
      const { cliInstallHomeDir } = await import("../paths");
      const installHomeDir = cliInstallHomeDir(ENVIRONMENT);
      const binDir = dirname(wellKnownCliBinaryPath(ENVIRONMENT));
      mkdirSync(binDir, { recursive: true });
      // Pre-existing install, world-traversable, exactly as an older CLI (or
      // a bare umask-mode mkdir) would have left it.
      chmodSync(installHomeDir, 0o755);
      chmodSync(binDir, 0o755);
      const target = join(workHome, "real-binary");
      writeFileSync(target, "binary bytes");

      const result = await stageWellKnownCliBinary({
        environment: ENVIRONMENT,
        binaryPath: target,
      });

      expect(result.staged).toBe("staged");
      expect(statSync(installHomeDir).mode & 0o777).toBe(0o700);
      expect(statSync(binDir).mode & 0o777).toBe(0o700);
    },
  );
});

// `refreshWellKnownSlotIfStale` takes only the environment: it decides for
// itself which binary the slot should hold (the CLI manifest when one names
// an executable, otherwise the running process), so these tests drive it by
// stubbing `process.execPath` and by writing real manifests.
function withExecPath<T>(execPath: string, run: () => Promise<T>): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(process, "execPath");
  if (original === undefined) {
    throw new Error("process.execPath descriptor missing");
  }
  Object.defineProperty(process, "execPath", {
    value: execPath,
    configurable: true,
    writable: true,
  });
  return run().finally(() => {
    Object.defineProperty(process, "execPath", original);
  });
}

// A staging refresh takes the cross-process CLI lock (`cli-lock.ts` /
// `@traycer-clients/shared/host-lock/cross-process-lock`), and building the
// lock's acquisition metadata reads this process's own start time and start
// identity (`ownProcessStartTimeMsAsync` / `ownProcessStartIdentityAsync` in
// `@traycer-clients/shared/host-lock/process-identity`). Both are cached
// once per process, and a cold cache fills itself with a real `ps` spawn on
// POSIX - which lands in this file's `execFile` mock exactly like a slot
// probe, indistinguishable from one by path alone. `vi.resetModules()` in
// `beforeEach` makes every test's cache cold again, so a test that stages
// must warm both caches first through their synchronous twins (real,
// unmocked `execFileSync` reads - this suite's `node:child_process` mock
// replaces only `execFile`) or its spawned-paths assertion sees that "ps"
// alongside the probes it actually cares about.
async function warmOwnProcessCaches(): Promise<void> {
  const { ownProcessStartIdentity, ownProcessStartTimeMs } =
    await import("@traycer-clients/shared/host-lock/process-identity");
  ownProcessStartIdentity();
  ownProcessStartTimeMs();
}

// The identity staging writes: same bytes AND the source's mtime mirrored
// onto the copy. Tests that want a slot the refresh should consider FRESH
// build it this way rather than hand-setting timestamps.
function seedMirroredSlot(slotPath: string, source: string): void {
  mkdirSync(dirname(slotPath), { recursive: true });
  writeFileSync(slotPath, readFileSync(source));
  const sourceStat = statSync(source);
  utimesSync(slotPath, sourceStat.atime, sourceStat.mtime);
}

function windowsBootCliBytes(): Buffer {
  const image = Buffer.alloc(68);
  image.write("MZ", 0, "ascii");
  image.writeUInt32LE(64, 0x3c);
  image.write("PE\0\0", 64, "binary");
  return Buffer.concat([
    image,
    Buffer.from(
      "traycer:windows-unattended-service:1:ed362e23-7428-47cf-b857-ff24ea69d5d2\n",
      "ascii",
    ),
  ]);
}

async function withWindowsUnattendedTask<T>(
  action: () => Promise<T>,
): Promise<T> {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  if (originalPlatform === undefined)
    throw new Error("process.platform descriptor missing");
  let windows: typeof import("../../service/platforms/windows") | null = null;
  try {
    Object.defineProperty(process, "platform", {
      ...originalPlatform,
      value: "win32",
    });
    windows = await import("../../service/platforms/windows");
    const { serviceLabelFor } = await import("../../service/label");
    const sid = "S-1-5-21-1000-2000-3000-1001";
    const xml = windows.buildScheduledTaskXml(
      {
        cli: { command: "C:\\Traycer\\traycer.exe", args: [] },
        label: serviceLabelFor(ENVIRONMENT),
        windowsBootRunLevel: "LeastPrivilege",
      },
      sid,
      true,
    );
    windows.setWindowsTaskUserSidReaderForTests(() => sid);
    windows.setWindowsTaskHiddenProbeForTests(async () => false);
    windows.setWindowsDefinitionDepsForTests({
      queryTaskXml: async () => ({ kind: "xml", xml }),
      predictCli: async () => {
        throw new Error("predictCli should not be called");
      },
      resolveCli: async () => {
        throw new Error("resolveCli should not be called");
      },
    });
    return await action();
  } finally {
    windows?.setWindowsDefinitionDepsForTests(null);
    windows?.setWindowsTaskHiddenProbeForTests(null);
    windows?.setWindowsTaskUserSidReaderForTests(null);
    Object.defineProperty(process, "platform", originalPlatform);
  }
}

describe("refreshWellKnownSlotIfStale", () => {
  it("not packaged: returns null and leaves an existing stale slot's bytes untouched", async () => {
    // seaState.current stays false (the beforeEach default), so this
    // exercises isPackagedRun()'s real "not packaged" answer - the guard
    // that stops any suite (or a plain dev invocation) from ever
    // overwriting a developer's real `~/.traycer` slot.
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    const staleBytes = "stale slot bytes that must survive untouched";
    writeFileSync(wellKnownPath, staleBytes);
    const running = join(workHome, "running-binary");
    writeFileSync(running, "a completely different running binary payload");

    const result = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(result).toBeNull();
    expect(readFileSync(wellKnownPath, "utf8")).toBe(staleBytes);
  });

  // An absent slot on a machine whose service is already registered against
  // that path is a BROKEN machine, not a clean one - the service and the
  // host daemon both launch from it. Repairing beats waiting for a
  // re-registration that a hookless channel never performs.
  it("packaged, slot absent: recreates it from the running binary", async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    const running = join(workHome, "running-binary");
    writeFileSync(running, "running binary bytes");

    const result = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(result?.staged).toBe("staged");
    expect(readFileSync(wellKnownPath, "utf8")).toBe("running binary bytes");
  });

  it("packaged, slot already mirrors the running binary: returns null", async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    const running = join(workHome, "running-binary");
    writeFileSync(running, "matching binary bytes");
    seedMirroredSlot(wellKnownPath, running);

    const result = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(result).toBeNull();
    expect(readFileSync(wellKnownPath, "utf8")).toBe("matching binary bytes");
  });

  // A mirrored slot with no staging record used to be a TRAP with no exit.
  // The timestamp fallback answered "already fresh", "already fresh" means
  // "do not stage", and staging was the only thing that wrote a record - so
  // the slot consulted the size/mtime proxy for the rest of its life and
  // could never improve on it. Every slot published by Desktop, by a CLI
  // predating the record format, or by a stage whose best-effort record write
  // failed, starts in exactly that state.
  //
  // Adoption is the exit: write the record from the very stat that proved the
  // mirror. It must not re-copy to do it - a ~100 MB restage per installed
  // machine is the cost this avoids - so the slot's inode is the assertion
  // that matters here, not just its bytes.
  it("packaged, slot mirrors its source but carries NO record: adopts one without re-copying the binary", async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    const running = join(workHome, "running-binary");
    writeFileSync(running, "AAAAAAAAAA");
    const stamped = new Date(Date.now() - 120_000);
    utimesSync(running, stamped, stamped);
    seedMirroredSlot(wellKnownPath, running);
    const recordPath = `${wellKnownPath}.source.json`;
    // Precondition: no record, which is the whole premise. A record already
    // present here would make the assertion below pass for the wrong reason.
    expect(existsSync(recordPath)).toBe(false);
    const slotBefore = statSync(wellKnownPath);

    const result = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    // Null, not "staged": nothing was copied and no caller is being told to
    // restart. The slot is the same file it was, down to the inode.
    expect(result).toBeNull();
    expect(statSync(wellKnownPath).ino).toBe(slotBefore.ino);
    expect(readFileSync(wellKnownPath, "utf8")).toBe("AAAAAAAAAA");
    expect(existsSync(recordPath)).toBe(true);
  });

  // What the adopted record BUYS, which is the only reason to write it: the
  // replacement shape the timestamp proxy is blind to. Every package manager
  // installs by writing a new file and renaming it over the old one, so the
  // inode always changes; rpm and dpkg then restore the archive's recorded
  // mtime, and a same-size build reproduces the length. Size and mtime
  // therefore both match while the bytes are new.
  //
  // Skipped on Windows, where `ino` is 0 on filesystems that expose no file
  // index - `sourceIsUnchanged` documents that it degrades to the size/mtime
  // test there, so this shape genuinely cannot be caught on such a volume.
  it.skipIf(process.platform === "win32")(
    "packaged, an adopted record catches a same-size, same-mtime source replacement",
    async () => {
      seaState.current = true;
      const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
        await import("../well-known-cli");
      const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
      const running = join(workHome, "running-binary");
      writeFileSync(running, "AAAAAAAAAA");
      const stamped = new Date(Date.now() - 120_000);
      utimesSync(running, stamped, stamped);
      seedMirroredSlot(wellKnownPath, running);
      const sourceBefore = statSync(running);

      expect(
        await withExecPath(running, () =>
          refreshWellKnownSlotIfStale(ENVIRONMENT),
        ),
      ).toBeNull();
      expect(existsSync(`${wellKnownPath}.source.json`)).toBe(true);

      // The atomic install: same length, same mtime, new inode.
      const replacement = `${running}.replacement`;
      writeFileSync(replacement, "BBBBBBBBBB");
      utimesSync(replacement, stamped, stamped);
      renameSync(replacement, running);

      // Positive control, and the reason this test is not vacuous. The
      // fallback compares exactly these two numbers, and they still agree -
      // so a re-stage below can only have come from the record's inode
      // comparison. Without the adoption above there would be no record, and
      // this refresh could only ever return null.
      const slotStat = statSync(wellKnownPath);
      const sourceStat = statSync(running);
      expect(sourceStat.size).toBe(slotStat.size);
      expect(sourceStat.mtime.getTime()).toBe(slotStat.mtime.getTime());
      // ...and the replacement really did change identity.
      expect(sourceStat.ino).not.toBe(sourceBefore.ino);

      const result = await withExecPath(running, () =>
        refreshWellKnownSlotIfStale(ENVIRONMENT),
      );

      expect(result?.staged).toBe("staged");
      expect(readFileSync(wellKnownPath, "utf8")).toBe("BBBBBBBBBB");
    },
  );

  // An adoption that loses the lock has deferred NOTHING worth telling the
  // caller about: the slot is a faithful copy either way, and the record is a
  // strengthening of the freshness test rather than a repair of the bytes.
  // Reporting `deferred-busy` here would put a "the supervisor may be on old
  // bytes" warning in `traycer host start`'s log for a slot that is current,
  // on every startup until some run happened to win the lock.
  it("packaged, an adoption that loses the CLI lock: returns null rather than a deferred-busy warning", async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const { acquireCliLock } = await import("../cli-lock");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    const running = join(workHome, "running-binary");
    writeFileSync(running, "AAAAAAAAAA");
    const stamped = new Date(Date.now() - 120_000);
    utimesSync(running, stamped, stamped);
    seedMirroredSlot(wellKnownPath, running);
    const recordPath = `${wellKnownPath}.source.json`;

    const lock = await acquireCliLock({
      environment: ENVIRONMENT,
      reason: "test-hold-for-contention",
      waitMs: 0,
      pollIntervalMs: 100,
    });
    try {
      const contended = await withExecPath(running, () =>
        refreshWellKnownSlotIfStale(ENVIRONMENT),
      );

      expect(contended).toBeNull();
      expect(existsSync(recordPath)).toBe(false);
    } finally {
      await lock.release();
    }

    // Positive control: the same call with the lock free DOES adopt, so the
    // null above is the contention branch being exercised and not an
    // adoption that was never wanted in the first place.
    expect(
      await withExecPath(running, () =>
        refreshWellKnownSlotIfStale(ENVIRONMENT),
      ),
    ).toBeNull();
    expect(existsSync(recordPath)).toBe(true);
  });

  it("packaged, running binary differs in size: re-stages", async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    writeFileSync(wellKnownPath, "short");
    const running = join(workHome, "running-binary");
    const runningBytes = "a much longer running binary payload";
    writeFileSync(running, runningBytes);

    const result = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(result?.staged).toBe("staged");
    expect(readFileSync(wellKnownPath, "utf8")).toBe(runningBytes);
  });

  // The case a "is the slot newer than the source?" test could never see: a
  // package manager that preserves archive timestamps ships a same-sized
  // binary whose mtime is OLDER than the slot's. Mirroring makes it a plain
  // mismatch.
  it("packaged, same size but an OLDER source mtime: still re-stages", async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    writeFileSync(wellKnownPath, "AAAAAAAAAA");
    const running = join(workHome, "running-binary");
    writeFileSync(running, "BBBBBBBBBB");
    const base = Date.now();
    utimesSync(wellKnownPath, new Date(base), new Date(base));
    utimesSync(running, new Date(base - 120_000), new Date(base - 120_000));

    const result = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(result?.staged).toBe("staged");
    expect(readFileSync(wellKnownPath, "utf8")).toBe("BBBBBBBBBB");
  });

  // A filesystem that cannot store the mtime staging mirrors onto the slot -
  // no `utimes` support, or coarser granularity - simulated by making
  // `utimes` a no-op. Timestamps alone can never prove freshness there, so
  // the guarantee has to come from the staging RECORD instead.
  //
  // The property that matters is the second call, not the first. Staging
  // once is correct and unavoidable: with no record and no usable timestamp
  // the slot cannot be shown to be current. What must not happen is staging
  // AGAIN, which on such a machine would re-copy the whole binary on every
  // command forever. The record written by the first stage is what stops it,
  // and it does so without depending on the filesystem at all.
  it("packaged, this filesystem cannot reproduce mtimes: stages once, then the staging record keeps it from re-copying", async () => {
    seaState.current = true;
    utimesControl.noop = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    writeFileSync(wellKnownPath, "AAAAAAAAAA");
    const running = join(workHome, "running-binary");
    writeFileSync(running, "BBBBBBBBBB");
    const base = Date.now();
    utimesSync(wellKnownPath, new Date(base), new Date(base));
    utimesSync(running, new Date(base - 120_000), new Date(base - 120_000));

    const first = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(first?.staged).toBe("staged");
    expect(readFileSync(wellKnownPath, "utf8")).toBe("BBBBBBBBBB");

    const second = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(second).toBeNull();
  });

  // The direction the record must NOT lose: a same-size replacement whose
  // mtime is OLDER than the copy already in the slot. This is the case the
  // whole identity scheme exists for - it is invisible to "is the slot
  // newer?", and on a filesystem that cannot mirror timestamps it is
  // invisible to any timestamp comparison at all. The record catches it
  // because it stores the source's mtime as a number this module chose,
  // rather than one the filesystem has to reproduce.
  it("packaged, cannot reproduce mtimes, and the source is REPLACED by a same-size older file: re-stages", async () => {
    seaState.current = true;
    utimesControl.noop = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    writeFileSync(wellKnownPath, "AAAAAAAAAA");
    const running = join(workHome, "running-binary");
    writeFileSync(running, "BBBBBBBBBB");
    const base = Date.now();
    utimesSync(running, new Date(base - 120_000), new Date(base - 120_000));

    await withExecPath(running, () => refreshWellKnownSlotIfStale(ENVIRONMENT));
    expect(readFileSync(wellKnownPath, "utf8")).toBe("BBBBBBBBBB");

    // Same length, older timestamp, different bytes.
    writeFileSync(running, "CCCCCCCCCC");
    utimesSync(running, new Date(base - 600_000), new Date(base - 600_000));

    const result = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(result?.staged).toBe("staged");
    expect(readFileSync(wellKnownPath, "utf8")).toBe("CCCCCCCCCC");
  });

  // The shape no metadata comparison can see, and the reason the record
  // stores inode identity rather than only size and mtime.
  //
  // This is a REAL upgrade shape, not a contrived one: rpm and dpkg both
  // restore the archive's recorded mtime onto the file they install, and two
  // builds of the same SEA routinely pad to the same length - so a same-size
  // upgrade can reproduce BOTH numbers the record used to hold. Everything
  // here is arranged to make that happen deliberately: identical length,
  // identical mtime pinned onto the replacement, published by `rename` the
  // way every package manager installs. Only `ino`/`dev` differ, and if the
  // record does not carry them the slot is declared current forever and the
  // service stays on the previous CLI.
  it.skipIf(process.platform === "win32")(
    "packaged, the source is atomically replaced by a same-size file carrying the SAME mtime: re-stages",
    async () => {
      seaState.current = true;
      const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
        await import("../well-known-cli");
      const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
      mkdirSync(dirname(wellKnownPath), { recursive: true });
      writeFileSync(wellKnownPath, "AAAAAAAAAA");
      const running = join(workHome, "running-binary");
      writeFileSync(running, "BBBBBBBBBB");
      const pinned = new Date(Date.now() - 120_000);
      utimesSync(running, pinned, pinned);

      const first = await withExecPath(running, () =>
        refreshWellKnownSlotIfStale(ENVIRONMENT),
      );
      expect(first).toMatchObject({ staged: "staged" });
      expect(readFileSync(wellKnownPath, "utf8")).toBe("BBBBBBBBBB");
      const staged = statSync(running);

      // An atomic install: different bytes, same length, the same mtime
      // restored onto the new file, published over the old one by `rename`.
      const incoming = `${running}.incoming`;
      writeFileSync(incoming, "CCCCCCCCCC");
      utimesSync(incoming, pinned, pinned);
      renameSync(incoming, running);

      // The premise of the test: everything the record compared BEFORE this
      // change still matches, so a size/mtime test cannot tell the
      // replacement happened. If any of these drift the assertion below would
      // pass for the wrong reason. Compared against the staged file's own
      // observed `mtimeMs` rather than `pinned.getTime()`: the filesystem
      // keeps nanoseconds and reconstructs a float a hair below the integer
      // millisecond, so the round-tripped value is what both the record and
      // the freshness check actually see.
      const replaced = statSync(running);
      expect(replaced.size).toBe(staged.size);
      expect(replaced.mtimeMs).toBe(staged.mtimeMs);
      expect(replaced.ino).not.toBe(staged.ino);

      const result = await withExecPath(running, () =>
        refreshWellKnownSlotIfStale(ENVIRONMENT),
      );

      expect(result?.staged).toBe("staged");
      expect(readFileSync(wellKnownPath, "utf8")).toBe("CCCCCCCCCC");
    },
  );

  // A record written by a CLI predating `sourceIno`/`sourceDev` must be
  // REJECTED rather than honoured on the fields it does carry - honouring it
  // would silently keep every already-installed machine on the weaker test
  // this change exists to replace, which is the population most likely to
  // meet a same-size upgrade.
  //
  // Rejection is observable only where the fallback disagrees with the
  // record, so `utimes` is stubbed out: the slot's mtime never mirrors the
  // source, `mirrors` therefore cannot prove freshness, and re-staging is
  // proof the stale record was discarded. Honouring it would return null.
  it("packaged: a staging record without inode identity is discarded, not trusted", async () => {
    seaState.current = true;
    utimesControl.noop = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    writeFileSync(wellKnownPath, "AAAAAAAAAA");
    const running = join(workHome, "running-binary");
    writeFileSync(running, "BBBBBBBBBB");
    // Distinct mtimes, so the first refresh definitely stages. Two files
    // written microseconds apart otherwise share a millisecond, `mirrors`
    // reports the slot already faithful, and nothing is staged at all - which
    // would leave no record to downgrade and pass the null check below for
    // entirely the wrong reason.
    const base = Date.now();
    utimesSync(wellKnownPath, new Date(base), new Date(base));
    utimesSync(running, new Date(base - 120_000), new Date(base - 120_000));

    const staged = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );
    expect(staged?.staged).toBe("staged");
    // Precondition: with the CURRENT record in place this slot is fresh, so
    // the re-stage asserted below can only come from the record being
    // discarded - not from the slot having been stale all along.
    expect(
      await withExecPath(running, () =>
        refreshWellKnownSlotIfStale(ENVIRONMENT),
      ),
    ).toBeNull();

    // Downgrade the record in place to the older format.
    const recordPath = `${wellKnownPath}.source.json`;
    const current: unknown = JSON.parse(readFileSync(recordPath, "utf8"));
    if (current === null || typeof current !== "object") {
      throw new Error("staging record is not an object");
    }
    const { sourceIno, sourceDev, ...legacy } = current as Record<
      string,
      unknown
    >;
    expect(sourceIno).toBeTypeOf("number");
    expect(sourceDev).toBeTypeOf("number");
    writeFileSync(recordPath, `${JSON.stringify(legacy)}\n`);

    const result = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(result?.staged).toBe("staged");
  });

  it("packaged, the running binary IS the slot: returns null", async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    const bytes = "the well-known binary itself";
    writeFileSync(wellKnownPath, bytes);

    const result = await withExecPath(wellKnownPath, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(result).toBeNull();
    expect(readFileSync(wellKnownPath, "utf8")).toBe(bytes);
  });

  // Manifest precedence. Without it, a machine with two packaged CLIs
  // installed would let whichever one the user happened to invoke overwrite
  // the shared slot - silently repointing the registered service and the
  // host daemon at a possibly OLDER binary.
  it("packaged: stages the MANIFEST's binary, not the running one", async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const { writeCliManifest } = await import("../../manifest/cli-manifest");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    writeFileSync(wellKnownPath, "stale slot bytes");
    const anchored = join(workHome, "anchored-binary");
    writeFileSync(anchored, "the anchored homebrew binary");
    const running = join(workHome, "other-binary");
    writeFileSync(running, "some other packaged CLI that was invoked");
    await writeCliManifest(ENVIRONMENT, {
      version: "1.2.3",
      installedAt: new Date(0).toISOString(),
      binaryPath: anchored,
      source: "homebrew",
      pendingUpgrade: null,
    });

    const result = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(result?.staged).toBe("staged");
    expect(readFileSync(wellKnownPath, "utf8")).toBe(
      "the anchored homebrew binary",
    );
  });

  it("packaged: an npm manifest nominates no source, so the slot is left alone", async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const { writeCliManifest } = await import("../../manifest/cli-manifest");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    writeFileSync(wellKnownPath, "previously anchored executable");
    const bundle = join(workHome, "npm-bundle.js");
    writeFileSync(bundle, "#!/usr/bin/env node\nconsole.log('cli');");
    await writeCliManifest(ENVIRONMENT, {
      version: "1.2.3",
      installedAt: new Date(0).toISOString(),
      binaryPath: bundle,
      source: "npm",
      pendingUpgrade: null,
    });

    const result = await withExecPath(bundle, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(result).toBeNull();
    expect(readFileSync(wellKnownPath, "utf8")).toBe(
      "previously anchored executable",
    );
  });

  // The P1 this fix exists for: `process.execPath` IS the well-known slot
  // (the Desktop / already-registered-service case), which used to be an
  // unconditional "nothing to do" returned BEFORE the manifest was ever
  // read. If a manifest has since been anchored to a DIFFERENT executable
  // (e.g. `cli re-anchor`, or a homebrew upgrade whose formula writes a new
  // keg path), the slot must follow the manifest - otherwise the machine
  // stays pinned to the stale binary under the slot forever, because the
  // "running IS slot" fast path never lets the manifest disagree.
  it("packaged, running binary IS the slot, but the manifest names a different existing binary: re-stages from the manifest's binary", async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const { writeCliManifest } = await import("../../manifest/cli-manifest");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    writeFileSync(
      wellKnownPath,
      "stale bytes pinned forever under the old code",
    );
    const anchoredElsewhere = join(workHome, "anchored-binary-b");
    writeFileSync(anchoredElsewhere, "binary B - the manifest's real anchor");
    await writeCliManifest(ENVIRONMENT, {
      version: "2.0.0",
      installedAt: new Date(0).toISOString(),
      binaryPath: anchoredElsewhere,
      source: "homebrew",
      pendingUpgrade: null,
    });

    // process.execPath IS the well-known slot itself - the fast path that
    // used to short-circuit BEFORE the manifest was ever consulted.
    const result = await withExecPath(wellKnownPath, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(result?.staged).toBe("staged");
    expect(readFileSync(wellKnownPath, "utf8")).toBe(
      "binary B - the manifest's real anchor",
    );
  });

  // Sibling P1 case: the slot is not the running binary itself, but a
  // faithful COPY of it (an ordinary staged install). That copy used to be
  // enough to short-circuit before the manifest was consulted too - so a
  // manifest anchored to yet another binary was silently ignored for as
  // long as the running process kept matching what it had last staged.
  it("packaged, slot mirrors the running binary, but the manifest names a different existing binary: re-stages from the manifest's binary", async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const { writeCliManifest } = await import("../../manifest/cli-manifest");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    const running = join(workHome, "running-binary-a");
    writeFileSync(running, "binary A - the running process");
    seedMirroredSlot(wellKnownPath, running);
    const anchoredElsewhere = join(workHome, "anchored-binary-b");
    writeFileSync(
      anchoredElsewhere,
      "binary B - the manifest's real anchor, a different length than A",
    );
    await writeCliManifest(ENVIRONMENT, {
      version: "2.0.0",
      installedAt: new Date(0).toISOString(),
      binaryPath: anchoredElsewhere,
      source: "homebrew",
      pendingUpgrade: null,
    });

    const result = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(result?.staged).toBe("staged");
    expect(readFileSync(wellKnownPath, "utf8")).toBe(
      "binary B - the manifest's real anchor, a different length than A",
    );
  });

  // Still-null case that specifically exercises the guard via the MANIFEST
  // (rather than via the no-manifest fallback that other tests above already
  // cover): the manifest itself names the well-known slot as the anchor, so
  // there is nothing to re-stage even though the running process is a third,
  // unrelated binary.
  it("packaged, manifest's binaryPath resolves to the well-known slot itself: returns null", async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const { writeCliManifest } = await import("../../manifest/cli-manifest");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    const bytes = "the slot, anchored by its own manifest entry";
    writeFileSync(wellKnownPath, bytes);
    await writeCliManifest(ENVIRONMENT, {
      version: "1.0.0",
      installedAt: new Date(0).toISOString(),
      binaryPath: wellKnownPath,
      source: "desktop",
      pendingUpgrade: null,
    });
    const running = join(workHome, "some-other-running-binary");
    writeFileSync(running, "a totally different running process");

    const result = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(result).toBeNull();
    expect(readFileSync(wellKnownPath, "utf8")).toBe(bytes);
  });

  it("staging mirrors the source's mtime onto the slot, which is what makes freshness decidable", async () => {
    const { stageWellKnownCliBinary, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const source = join(workHome, "real-binary");
    writeFileSync(source, "binary bytes");
    const past = new Date(Date.now() - 300_000);
    utimesSync(source, past, past);

    const result = await stageWellKnownCliBinary({
      environment: ENVIRONMENT,
      binaryPath: source,
    });

    expect(result.staged).toBe("staged");
    // Date precision, matching how staging writes it: `utimes` cannot
    // carry the source's sub-millisecond digits, so this is the identity
    // `mirrors()` actually compares.
    const slotStat = statSync(wellKnownCliBinaryPath(ENVIRONMENT));
    expect(slotStat.mtime.getTime()).toBe(statSync(source).mtime.getTime());
  });

  // Fix 2's negative direction: `stageWellKnownCliBinary` now stats `source`
  // on BOTH sides of the copy, and only mirrors the source's mtime onto the
  // staged file when the two stats say the source did NOT change. Simulate a
  // package manager atomically replacing the source mid-copy (real copy,
  // then a sibling-temp-file `rename` over the source, which changes
  // ino/dev/mtimeMs) and confirm the slot's mtime does NOT end up equal to
  // the (new) source's mtime - without this the staged copy would wear a
  // stale bytes/fresh-looking-mtime combination that `refreshWellKnownSlotIfStale`
  // could never detect again.
  it("does not mirror the source's mtime onto the slot when the source is atomically replaced between the copy and the post-copy stat", async () => {
    const { stageWellKnownCliBinary, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const source = join(workHome, "real-binary-race");
    const originalBytes = "original binary bytes before the race";
    writeFileSync(source, originalBytes);
    const past = new Date(Date.now() - 300_000);
    utimesSync(source, past, past);
    copyFileControl.raceSourcePath = source;

    const result = await stageWellKnownCliBinary({
      environment: ENVIRONMENT,
      binaryPath: source,
    });

    expect(result.staged).toBe("staged");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    // The copy captured the ORIGINAL bytes - it ran before the replace.
    expect(readFileSync(wellKnownPath, "utf8")).toBe(originalBytes);
    const replacedSourceStat = statSync(source);
    // Sanity check that the race actually fired: the source now carries the
    // mock's distinctive far-future mtime, not the "past" one this test
    // originally set on it.
    expect(replacedSourceStat.mtime.getTime()).toBe(
      RACE_REPLACEMENT_MTIME.getTime(),
    );
    const slotStat = statSync(wellKnownPath);
    // The slot must NOT have been mirrored onto that distinctive value - it
    // keeps its own fresh "staged just now" mtime instead. Comparing against
    // a fixed far-future value (rather than a second live `Date.now()` read)
    // means this can never coincidentally pass just because two independent
    // clock reads landed in the same millisecond.
    expect(slotStat.mtime.getTime()).not.toBe(RACE_REPLACEMENT_MTIME.getTime());
    // Nor may it have been mirrored onto the PRE-copy "past" mtime either -
    // that would mean staging re-used its before-the-copy stat instead of
    // re-statting `source` afterward, which is precisely the single-stat bug
    // Fix 2 replaces (a `sourceAfter` that silently reuses `sourceBefore`
    // would pass the `isSameFile` check trivially and mirror this "past"
    // value, even though the bytes it actually copied were the source's
    // ORIGINAL ones and the source has since moved on to the replacement).
    expect(slotStat.mtime.getTime()).not.toBe(past.getTime());
  });

  // The same race, followed through to the staging RECORD - which is now the
  // authority `refreshWellKnownSlotIfStale` consults first, so leaving the
  // mtime un-mirrored is no longer sufficient on its own.
  //
  // A record written here would describe the REPLACEMENT (the only thing left
  // to stat once the race has fired) while the slot holds the ORIGINAL bytes.
  // Every later refresh would then stat the replacement, match the record it
  // wrote, and conclude the slot is current - permanently, because the
  // replacement's identity never changes again. Writing no record is what
  // keeps the mistake recoverable: the next run finds none, falls back to
  // `mirrors`, and re-stages.
  it("writes NO staging record when the source is atomically replaced mid-copy, and the next refresh re-stages", async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    const source = join(workHome, "running-binary-race");
    const originalBytes = "original binary bytes before the race";
    writeFileSync(source, originalBytes);
    const past = new Date(Date.now() - 300_000);
    utimesSync(source, past, past);
    copyFileControl.raceSourcePath = source;

    const first = await withExecPath(source, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(first?.staged).toBe("staged");
    // The copy captured the ORIGINAL bytes; the source has since been
    // replaced. Sanity-check that the race actually fired before asserting
    // anything about what was recorded.
    expect(readFileSync(wellKnownPath, "utf8")).toBe(originalBytes);
    expect(statSync(source).mtime.getTime()).toBe(
      RACE_REPLACEMENT_MTIME.getTime(),
    );
    // Pins the on-disk record name alongside `SLOT_SOURCE_RECORD_SUFFIX`.
    expect(existsSync(`${wellKnownPath}.source.json`)).toBe(false);

    const second = await withExecPath(source, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    // Re-staged, and now from a source nobody is racing: the slot ends up
    // holding the replacement's bytes rather than the stale originals.
    expect(second?.staged).toBe("staged");
    expect(readFileSync(wellKnownPath, "utf8")).toBe(
      "bytes from a racing installer that replaced the source mid-copy",
    );
  });

  it("win32 identical publication records a stable source replacement without replacing the slot", async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const source = join(workHome, "running-binary.exe");
    const candidateBytes = windowsBootCliBytes();
    writeFileSync(source, candidateBytes);
    const sourceMtime = new Date(Date.now() - 120_000);
    utimesSync(source, sourceMtime, sourceMtime);
    const { captureWindowsCliFixture } =
      await import("../../__tests__/support/windows-cli-entry-image");
    captureWindowsCliFixture(source);

    await withWindowsUnattendedTask(async () => {
      const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
      const first = await withExecPath(source, () =>
        refreshWellKnownSlotIfStale(ENVIRONMENT),
      );
      expect(first).toMatchObject({ staged: "staged" });
      expect(readFileSync(wellKnownPath)).toEqual(candidateBytes);

      const recordPath = `${wellKnownPath}.source.json`;
      const priorRecord = JSON.parse(readFileSync(recordPath, "utf8")) as {
        readonly sourceMtimeMs: number;
      };
      const slotBefore = statSync(wellKnownPath);
      const replacement = `${source}.replacement`;
      writeFileSync(replacement, candidateBytes);
      const replacedSourceMtime = new Date(sourceMtime.getTime() + 60_000);
      utimesSync(replacement, replacedSourceMtime, replacedSourceMtime);
      renameSync(replacement, source);
      const sourceAfterReplace = statSync(source);
      expect(sourceAfterReplace.mtimeMs).not.toBe(priorRecord.sourceMtimeMs);

      const result = await withExecPath(source, () =>
        refreshWellKnownSlotIfStale(ENVIRONMENT),
      );

      expect(result).toEqual({
        staged: "already-well-known",
        wellKnownPath,
      });
      expect(statSync(wellKnownPath).mtimeMs).toBe(slotBefore.mtimeMs);
      expect(readFileSync(wellKnownPath)).toEqual(candidateBytes);
      expect(JSON.parse(readFileSync(recordPath, "utf8"))).toMatchObject({
        sourcePath: resolve(source),
        sourceMtimeMs: sourceAfterReplace.mtimeMs,
      });
    });
  });

  it.skipIf(process.platform === "win32")(
    "win32 publication replaces an identical-byte slot symlink with a staged file",
    async () => {
      seaState.current = true;
      const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
        await import("../well-known-cli");
      const source = join(workHome, "running-binary-symlink.exe");
      const sourceBytes = windowsBootCliBytes();
      writeFileSync(source, sourceBytes);
      const { captureWindowsCliFixture } =
        await import("../../__tests__/support/windows-cli-entry-image");
      captureWindowsCliFixture(source);

      await withWindowsUnattendedTask(async () => {
        const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
        mkdirSync(dirname(wellKnownPath), { recursive: true });
        symlinkSync(source, wellKnownPath);

        const result = await withExecPath(source, () =>
          refreshWellKnownSlotIfStale(ENVIRONMENT),
        );

        expect(result).toEqual({ staged: "staged", wellKnownPath });
        const published = lstatSync(wellKnownPath);
        expect(published.isSymbolicLink()).toBe(false);
        expect(published.isFile()).toBe(true);
        expect(readFileSync(wellKnownPath)).toEqual(sourceBytes);
        expect(readFileSync(source)).toEqual(sourceBytes);
      });
    },
  );

  it("win32 identical publication does not record a source that moved during the copy", async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const source = join(workHome, "running-binary-race.exe");
    const candidateBytes = windowsBootCliBytes();
    writeFileSync(source, candidateBytes);
    const sourceMtime = new Date(Date.now() - 120_000);
    utimesSync(source, sourceMtime, sourceMtime);
    const { captureWindowsCliFixture } =
      await import("../../__tests__/support/windows-cli-entry-image");
    captureWindowsCliFixture(source);

    await withWindowsUnattendedTask(async () => {
      const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
      mkdirSync(dirname(wellKnownPath), { recursive: true });
      writeFileSync(wellKnownPath, candidateBytes);
      const olderSlotTime = new Date(sourceMtime.getTime() - 120_000);
      utimesSync(wellKnownPath, olderSlotTime, olderSlotTime);
      const recordPath = `${wellKnownPath}.source.json`;
      expect(existsSync(recordPath)).toBe(false);
      copyFileControl.raceSourcePath = source;

      const result = await withExecPath(source, () =>
        refreshWellKnownSlotIfStale(ENVIRONMENT),
      );

      expect(result).toEqual({
        staged: "already-well-known",
        wellKnownPath,
      });
      expect(readFileSync(source, "utf8")).toBe(
        "bytes from a racing installer that replaced the source mid-copy",
      );
      expect(readFileSync(wellKnownPath)).toEqual(candidateBytes);
      expect(existsSync(recordPath)).toBe(false);
    });
  });

  // Fix 1: an unreadable manifest (corrupt bytes, or a real I/O fault such
  // as EACCES) must not fall back to the running binary - the manifest may
  // well name a DIFFERENT installation, and repointing on a transient read
  // error would silently move the slot (and the registered service) onto
  // whichever executable happened to be invoked. Writing invalid JSON at
  // the manifest path is enough: `readCliManifest` throws
  // CLI_MANIFEST_INVALID for any present-but-malformed manifest, which
  // reaches `authoritativeSlotSource`'s catch the same way a genuine I/O
  // fault would.
  it("packaged, manifest is unreadable (corrupt): returns null and leaves the slot untouched", async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const { cliManifestPath } = await import("../paths");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    // Genuinely stale relative to the running binary, so a null result
    // below is proof the manifest fault stopped the refresh - not proof
    // there was nothing to do in the first place.
    const staleBytes = "stale slot bytes a corrupt manifest must not repoint";
    writeFileSync(wellKnownPath, staleBytes);
    const running = join(workHome, "running-binary");
    writeFileSync(
      running,
      "a currently running binary, a different length than the stale slot",
    );
    const manifestPath = cliManifestPath(ENVIRONMENT);
    mkdirSync(dirname(manifestPath), { recursive: true });
    writeFileSync(manifestPath, "not valid json");

    const result = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(result).toBeNull();
    expect(readFileSync(wellKnownPath, "utf8")).toBe(staleBytes);
  });

  // Fix (this changeset): only a CONFIRMED absence (ENOENT) may demote the
  // manifest's binary. `probePresence` reports anything else - EACCES, EIO -
  // as "unknown", and `authoritativeSlotSource` must nominate NO source at
  // all rather than guess "absent" and repoint the slot (and the registered
  // service) onto whichever binary happened to be running. The slot here is
  // deliberately stale relative to the running binary, so a null result is
  // proof the stat fault stopped the refresh - not proof there was nothing
  // to do.
  it("packaged, manifest names a binary whose stat fails with a non-ENOENT error: returns null and leaves the slot untouched", async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const { writeCliManifest } = await import("../../manifest/cli-manifest");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    const staleBytes =
      "stale slot bytes a faulted manifest-binary stat must not repoint";
    writeFileSync(wellKnownPath, staleBytes);
    const running = join(workHome, "running-binary");
    writeFileSync(
      running,
      "a currently running binary, a different length than the stale slot",
    );
    const manifestBinary = join(workHome, "manifest-binary-b");
    writeFileSync(manifestBinary, "binary B bytes");
    statControl.failEaccesForPath = resolve(manifestBinary);
    await writeCliManifest(ENVIRONMENT, {
      version: "1.2.3",
      installedAt: new Date(0).toISOString(),
      binaryPath: manifestBinary,
      source: "homebrew",
      pendingUpgrade: null,
    });

    const result = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(result).toBeNull();
    expect(readFileSync(wellKnownPath, "utf8")).toBe(staleBytes);
  });

  // Positive control for the case above: a manifest binary that is
  // GENUINELY absent (a real ENOENT, not merely unreadable) must still fall
  // back to the running binary exactly as before - `probePresence` only
  // refuses to nominate a source for the "unknown" case, never for a
  // confirmed "absent" one.
  it("packaged, manifest names a binary that genuinely does not exist (ENOENT): falls back to the running binary and re-stages", async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const { writeCliManifest } = await import("../../manifest/cli-manifest");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    writeFileSync(
      wellKnownPath,
      "stale bytes behind a dangling manifest anchor",
    );
    const running = join(workHome, "running-binary");
    const runningBytes = "the currently running packaged binary";
    writeFileSync(running, runningBytes);
    // Never written to disk, so `probePresence` sees a genuine ENOENT.
    const missingManifestBinary = join(
      workHome,
      "manifest-binary-never-created",
    );
    await writeCliManifest(ENVIRONMENT, {
      version: "1.2.3",
      installedAt: new Date(0).toISOString(),
      binaryPath: missingManifestBinary,
      source: "homebrew",
      pendingUpgrade: null,
    });

    const result = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(result?.staged).toBe("staged");
    expect(readFileSync(wellKnownPath, "utf8")).toBe(runningBytes);
  });

  // Fix 2: staleness is now decided via `lstat`, not `stat`, specifically
  // so a legacy SYMLINK slot (an older Desktop's staging strategy) is never
  // read as "already fresh". Under the old `stat`-based check this would
  // follow the link to the authoritative binary and compare that binary
  // against itself, report a faithful mirror, and leave the link in place
  // forever - a content check alone can't tell the two outcomes apart,
  // since reading THROUGH a live symlink looks correct either way. Only
  // inspecting the slot's own directory entry (lstat) does.
  it.skipIf(process.platform === "win32")(
    "packaged, slot is a legacy SYMLINK to the authoritative binary: restages it into a real file",
    async () => {
      seaState.current = true;
      const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
        await import("../well-known-cli");
      const { writeCliManifest } = await import("../../manifest/cli-manifest");
      const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
      mkdirSync(dirname(wellKnownPath), { recursive: true });
      const anchored = join(workHome, "anchored-binary-b");
      const anchoredBytes = "binary B - the manifest's real anchor";
      writeFileSync(anchored, anchoredBytes);
      await writeCliManifest(ENVIRONMENT, {
        version: "1.2.3",
        installedAt: new Date(0).toISOString(),
        binaryPath: anchored,
        source: "homebrew",
        pendingUpgrade: null,
      });
      // A legacy slot left as a symlink straight at the authoritative
      // binary - read THROUGH it, the content already matches byte for
      // byte.
      symlinkSync(anchored, wellKnownPath);
      const running = join(workHome, "some-other-running-binary");
      writeFileSync(running, "a third, unrelated running binary");

      const result = await withExecPath(running, () =>
        refreshWellKnownSlotIfStale(ENVIRONMENT),
      );

      expect(result?.staged).toBe("staged");
      // The load-bearing assertion: the slot is now a REGULAR FILE, not
      // still a symlink. Content alone would pass even under the old
      // `stat`-based bug, since a live symlink reads through to the right
      // bytes either way.
      const slotStat = lstatSync(wellKnownPath);
      expect(slotStat.isSymbolicLink()).toBe(false);
      expect(readFileSync(wellKnownPath, "utf8")).toBe(anchoredBytes);
    },
  );

  // Fix 3: staging runs under `withCliLock`, and for an ordinary command with
  // `waitMs: 0`, so a busy lock makes the whole refresh a no-op rather than
  // blocking startup behind another process's staging. Simulated here by
  // holding the exact same lock (same environment -> same `cliLockPath`) from
  // this test itself before calling the refresh.
  //
  // Reported as `deferred-busy` rather than as `null`, and the distinction is
  // the point: `null` means the slot is already what it should be, while this
  // means a refresh was wanted and nobody was able to check. Only the second
  // one explains a supervisor still running old bytes, so only the second one
  // is worth a log line.
  it("packaged, the CLI lock is already held: reports deferred-busy and leaves a stale slot untouched", async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const { acquireCliLock } = await import("../cli-lock");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    const staleBytes = "stale slot bytes a busy lock must leave untouched";
    writeFileSync(wellKnownPath, staleBytes);
    const running = join(workHome, "running-binary");
    writeFileSync(
      running,
      "a currently running binary, a different length than the stale slot",
    );

    const lock = await acquireCliLock({
      environment: ENVIRONMENT,
      reason: "test-hold-for-contention",
      waitMs: 0,
      pollIntervalMs: 100,
    });
    try {
      const result = await withExecPath(running, () =>
        refreshWellKnownSlotIfStale(ENVIRONMENT),
      );

      expect(result?.staged).toBe("deferred-busy");
      expect(readFileSync(wellKnownPath, "utf8")).toBe(staleBytes);
    } finally {
      await lock.release();
    }
  });

  // A real filesystem fault on the lock file is NOT contention, and reporting
  // it as such is worse than incomplete - it is a confident wrong answer,
  // repeated identically on every startup, while the slot stays stale and the
  // actual error never reaches a log. EACCES here stands in for the family
  // (EROFS on a read-only mount, EIO on failing storage); what matters is
  // that it is not `CLI_LOCK_BUSY`.
  // Skipped as root, where the fault cannot be manufactured: the mode bits
  // this test removes do not bind root, so the lock open SUCCEEDS and the
  // refresh stages - a green run would be reporting on the environment, and
  // a red one blaming code that behaved correctly. CI runs unprivileged;
  // containerized local runs commonly do not.
  it.skipIf(process.getuid?.() === 0)(
    "packaged: a lock I/O fault is reported as failed with the real error, not as deferred-busy",
    async () => {
      seaState.current = true;
      const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
        await import("../well-known-cli");
      const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
      mkdirSync(dirname(wellKnownPath), { recursive: true });
      writeFileSync(wellKnownPath, "AAAAAAAAAA");
      const running = join(workHome, "running-binary");
      writeFileSync(running, "BBBBBBBBBBBB");
      // The lock lives in the CLI install home; making that directory
      // unwritable makes `open(lockPath, "wx")` fail with EACCES rather than
      // with the module's own busy signal.
      const { cliInstallHomeDir } = await import("../paths");
      const installHome = cliInstallHomeDir(ENVIRONMENT);
      mkdirSync(installHome, { recursive: true });
      chmodSync(installHome, 0o500);
      try {
        const result = await withExecPath(running, () =>
          refreshWellKnownSlotIfStale(ENVIRONMENT),
        );

        expect(result?.staged).toBe("failed");
        if (result?.staged === "failed") {
          expect(result.errorMessage).not.toMatch(
            /another traycer CLI mutation/,
          );
        }
        expect(readFileSync(wellKnownPath, "utf8")).toBe("AAAAAAAAAA");
      } finally {
        chmodSync(installHome, 0o700);
      }
    },
  );

  // The supervised entry (`traycer host start`) waits for the lock where an
  // ordinary command does not, because the cost of losing this race is not
  // symmetric: a short command that skips a refresh is repaired a second
  // later by the next one, while a supervisor that skips it keeps executing
  // the old image until something restarts the service.
  //
  // Driven by releasing the holder rather than by fast-forwarding timers -
  // the same reason the Desktop suite does: pumping fake time outruns the
  // real filesystem I/O the poll loop awaits, which made an equivalent test
  // pass on macOS and fail on Linux CI.
  it("packaged, supervised start: WAITS for a held lock and refreshes once it is released", async () => {
    seaState.current = true;
    const { refreshWellKnownSlotForSupervisedStart, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const { acquireCliLock } = await import("../cli-lock");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    writeFileSync(wellKnownPath, "AAAAAAAAAA");
    const running = join(workHome, "running-binary");
    writeFileSync(running, "BBBBBBBBBBBB");

    const lock = await acquireCliLock({
      environment: ENVIRONMENT,
      reason: "test-hold-for-supervised-contention",
      waitMs: 0,
      pollIntervalMs: 100,
    });
    let settled = false;
    const refresh = withExecPath(running, () =>
      refreshWellKnownSlotForSupervisedStart(ENVIRONMENT),
    );
    void refresh.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );

    // Proves the call is genuinely waiting. Without this the release below
    // could land before the first acquisition attempt, and the test would be
    // exercising the uncontended path with extra steps - passing even for a
    // `waitMs: 0` implementation, which is precisely what it must not do.
    await new Promise((r) => setTimeout(r, 250));
    expect(settled).toBe(false);

    await lock.release();
    const result = await refresh;

    expect(result?.staged).toBe("staged");
    expect(readFileSync(wellKnownPath, "utf8")).toBe("BBBBBBBBBBBB");
  });

  // The mirror of the test above, and why the wait is chosen per-PLAN rather
  // than per-caller. The supervised entry's patience is justified by what a
  // skipped STAGE costs it - a supervisor left executing the previous CLI
  // until something restarts the service. An adoption costs nothing of the
  // sort: the slot is already a faithful copy, and the record is a
  // strengthening of a later freshness test. Spending five seconds of startup
  // on it would be the lock holding up a supervisor for no benefit at all,
  // which is the failure mode this whole lock design is under orders to
  // avoid.
  it("packaged, supervised start with only a record to adopt: does NOT wait for a held lock", async () => {
    seaState.current = true;
    const { refreshWellKnownSlotForSupervisedStart, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const { acquireCliLock } = await import("../cli-lock");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    const running = join(workHome, "running-binary");
    writeFileSync(running, "AAAAAAAAAA");
    const stamped = new Date(Date.now() - 120_000);
    utimesSync(running, stamped, stamped);
    // Mirrored, so the only thing this refresh could want is a record.
    seedMirroredSlot(wellKnownPath, running);

    const lock = await acquireCliLock({
      environment: ENVIRONMENT,
      reason: "test-hold-for-supervised-adoption",
      waitMs: 0,
      pollIntervalMs: 100,
    });
    try {
      let settled = false;
      const refresh = withExecPath(running, () =>
        refreshWellKnownSlotForSupervisedStart(ENVIRONMENT),
      );
      void refresh.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );

      // The lock is still held, and stays held for the whole assertion. An
      // implementation that spent the supervised `waitMs` on an adoption
      // could not have settled yet - that wait is 5s, twenty times this.
      await new Promise((r) => setTimeout(r, 250));
      expect(settled).toBe(true);
      expect(await refresh).toBeNull();
    } finally {
      await lock.release();
    }
  });
});
// The other direction of the same guard: a slot that reports itself OLDER
// must not suppress the stage. "0.0.0-alpha.1" vs the vitest-resolved
// "0.0.0-local": SemVer compares pre-release identifiers alphabetically
// once the core triplet ties, and "alpha.1" < "local" ('a' < 'l'), so
// 0.0.0-alpha.1 is the OLDER version here - the guard must therefore let
// the stage through exactly as it did before this fix existed.
it("packaged, no manifest, slot reports a STRICTLY NEWER version: leaves the slot alone", async () => {
  seaState.current = true;
  const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
    await import("../well-known-cli");
  const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
  mkdirSync(dirname(wellKnownPath), { recursive: true });
  const slotBytes = "the slot's current, newer-CLI bytes";
  writeFileSync(wellKnownPath, slotBytes);
  const running = join(workHome, "running-binary");
  writeFileSync(running, "a much shorter running payload");
  const base = Date.now();
  utimesSync(wellKnownPath, new Date(base), new Date(base));
  utimesSync(running, new Date(base - 120_000), new Date(base - 120_000));
  // Positive control: without the version guard, the timestamp fallback
  // alone would stage - the two files differ in both size and mtime, which
  // is exactly the shape every other "still re-stages" test in this file
  // depends on. This confirms the guard, not an absence of anything to do,
  // is what leaves the slot alone below.
  expect(statSync(wellKnownPath).size).not.toBe(statSync(running).size);
  expect(statSync(wellKnownPath).mtime.getTime()).not.toBe(
    statSync(running).mtime.getTime(),
  );
  slotProbeControl.versionForPath.set(wellKnownPath, "9.9.9\n");

  const result = await withExecPath(running, () =>
    refreshWellKnownSlotIfStale(ENVIRONMENT),
  );

  expect(result).toBeNull();
  expect(readFileSync(wellKnownPath, "utf8")).toBe(slotBytes);
});

it("packaged, no manifest, slot reports an OLDER version: still re-stages", async () => {
  seaState.current = true;
  const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
    await import("../well-known-cli");
  const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
  mkdirSync(dirname(wellKnownPath), { recursive: true });
  writeFileSync(wellKnownPath, "the slot's stale, older-CLI bytes");
  const running = join(workHome, "running-binary");
  const runningBytes = "a much longer running payload than the slot";
  writeFileSync(running, runningBytes);
  const base = Date.now();
  utimesSync(wellKnownPath, new Date(base), new Date(base));
  utimesSync(running, new Date(base - 120_000), new Date(base - 120_000));
  slotProbeControl.versionForPath.set(wellKnownPath, "0.0.0-alpha.1\n");

  const result = await withExecPath(running, () =>
    refreshWellKnownSlotIfStale(ENVIRONMENT),
  );

  expect(result?.staged).toBe("staged");
  expect(readFileSync(wellKnownPath, "utf8")).toBe(runningBytes);
});

it("packaged, no manifest, slot version probe fails: stages (seniority unprovable)", async () => {
  seaState.current = true;
  const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
    await import("../well-known-cli");
  const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
  mkdirSync(dirname(wellKnownPath), { recursive: true });
  writeFileSync(wellKnownPath, "a slot binary that cannot answer --version");
  const running = join(workHome, "running-binary");
  const runningBytes = "the running binary's bytes";
  writeFileSync(running, runningBytes);
  const base = Date.now();
  utimesSync(wellKnownPath, new Date(base), new Date(base));
  utimesSync(running, new Date(base - 120_000), new Date(base - 120_000));
  // No `slotProbeControl.versionForPath` entry for `wellKnownPath` - the
  // mock's default rejects, exactly like spawning this suite's plain-text
  // fixture would in production.

  const result = await withExecPath(running, () =>
    refreshWellKnownSlotIfStale(ENVIRONMENT),
  );

  expect(result?.staged).toBe("staged");
  expect(readFileSync(wellKnownPath, "utf8")).toBe(runningBytes);
});
// Answering `--version` proves a program RUNS, not that it may hold the
// slot. `isInterpreterDistribution` already refuses to nominate an npm
// install for exactly one reason - the slot is spawned by the host daemon
// and the registered service, where `#!/usr/bin/env node` resolves `node`
// off the service manager's PATH - but that rule reads the MANIFEST, and
// this guard only ever runs unanchored, where there is none.
//
// So the seniority contest must ask the file. An npm CLI answers a version
// perfectly well, and this is the direction that matters: without the
// check the slot keeps a Node script that reports itself newer on every
// later probe, so the guard protects it forever while the service cannot
// start. Staging over it is the recovery path.
it("packaged, no manifest, a slot that is an INTERPRETER SCRIPT loses however new it claims to be", async () => {
  seaState.current = true;
  const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
    await import("../well-known-cli");
  const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
  mkdirSync(dirname(wellKnownPath), { recursive: true });
  const scriptBytes = '#!/usr/bin/env node\nconsole.log("1.9.9");\n';
  writeFileSync(wellKnownPath, scriptBytes);
  const running = join(workHome, "running-binary");
  const runningBytes = "binary A - the running packaged CLI";
  writeFileSync(running, runningBytes);
  // Mapped, so the probe would answer STRICTLY NEWER and the guard would
  // preserve it - this test is about eligibility, not about a failed spawn.
  slotProbeControl.versionForPath.set(wellKnownPath, "9.9.9\n");

  const result = await withExecPath(running, () =>
    refreshWellKnownSlotIfStale(ENVIRONMENT),
  );

  expect(result?.staged).toBe("staged");
  expect(readFileSync(wellKnownPath, "utf8")).toBe(runningBytes);
  expect(readFileSync(wellKnownPath, "utf8")).not.toBe(scriptBytes);
});

// The same rule on the other call site, which is how it is actually
// reachable in the field: an old Desktop left a symlink, and it points at an
// npm install that is genuinely NEWER. Copying those bytes is what puts a
// Node script behind `bin/traycer`.
it.skipIf(process.platform === "win32")(
  "packaged, no manifest, legacy SYMLINK to a newer INTERPRETER SCRIPT: stages the running binary",
  async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    const linkTarget = join(workHome, "npm-installed-cli");
    const scriptBytes = '#!/usr/bin/env node\nconsole.log("9.9.9");\n';
    writeFileSync(linkTarget, scriptBytes);
    symlinkSync(linkTarget, wellKnownPath);
    const running = join(workHome, "running-binary");
    const runningBytes = "binary A - the running packaged SEA";
    writeFileSync(running, runningBytes);
    const resolvedTarget = realpathSync(linkTarget);
    slotProbeControl.versionForPath.set(resolvedTarget, "9.9.9\n");

    const result = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(result?.staged).toBe("staged");
    // A real file holding the SEA - not the script, and not a surviving link.
    expect(lstatSync(wellKnownPath).isSymbolicLink()).toBe(false);
    expect(readFileSync(wellKnownPath, "utf8")).toBe(runningBytes);
    expect(readFileSync(wellKnownPath, "utf8")).not.toBe(scriptBytes);
  },
);

// Reading a candidate's first bytes must never be able to BLOCK. Opening a
// FIFO for reading waits for a writer that may never come, with no deadline
// of its own and upstream of the `execFile` timeout that bounds every other
// wait here - and since each packaged command awaits this refresh before
// commander parses argv, a FIFO at the slot would hang every CLI invocation
// on the machine, including the ones run to repair it.
//
// So the assertion is simply that the refresh RETURNS, and the mutation
// signature is a timeout rather than a wrong value. A real FIFO, because
// that is the whole point - `mkfifo` through the unmocked `execFileSync`
// (this suite replaces `execFile` only).
it.skipIf(process.platform === "win32")(
  "packaged, no manifest, a FIFO at the slot cannot hang the refresh",
  async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const { execFileSync } = await import("node:child_process");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    execFileSync("mkfifo", [wellKnownPath]);
    openControl.watchedPath = wellKnownPath;
    const running = join(workHome, "running-binary");
    const runningBytes = "binary A - the running packaged CLI";
    writeFileSync(running, runningBytes);
    // Mapped so that a probe, if one were reached, would report the slot
    // strictly newer - the test must fail on the BLOCK, not on a verdict.
    slotProbeControl.versionForPath.set(wellKnownPath, "9.9.9\n");

    const result = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(slotProbeControl.spawnedPaths).not.toContain(wellKnownPath);
    expect(openControl.attempts).toBe(0);
    expect(result?.staged).toBe("staged");
    expect(statSync(wellKnownPath).isFIFO()).toBe(false);
    expect(readFileSync(wellKnownPath, "utf8")).toBe(runningBytes);
  },
  10_000,
);

// An ANCHORED nomination - the manifest names a different existing binary
// - is trusted outright: the guard only ever applies to the two
// self-nominated (unanchored) cases, so a manifest-driven stage must
// ignore whatever version the slot claims, even a claim of seniority.
it("packaged, a MANIFEST-anchored stage ignores the slot's claimed version", async () => {
  seaState.current = true;
  const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
    await import("../well-known-cli");
  const { writeCliManifest } = await import("../../manifest/cli-manifest");
  const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
  mkdirSync(dirname(wellKnownPath), { recursive: true });
  writeFileSync(wellKnownPath, "stale slot bytes");
  const anchoredElsewhere = join(workHome, "anchored-binary-b");
  const anchoredBytes = "binary B - the manifest's real anchor";
  writeFileSync(anchoredElsewhere, anchoredBytes);
  await writeCliManifest(ENVIRONMENT, {
    version: "2.0.0",
    installedAt: new Date(0).toISOString(),
    binaryPath: anchoredElsewhere,
    source: "homebrew",
    pendingUpgrade: null,
  });
  const running = join(workHome, "other-running-binary");
  writeFileSync(running, "some other packaged CLI that was invoked");
  // Claims seniority over the running process - irrelevant here, since an
  // anchored nomination never consults the slot's claimed version at all.
  slotProbeControl.versionForPath.set(wellKnownPath, "9.9.9\n");

  const result = await withExecPath(running, () =>
    refreshWellKnownSlotIfStale(ENVIRONMENT),
  );

  expect(result?.staged).toBe("staged");
  expect(readFileSync(wellKnownPath, "utf8")).toBe(anchoredBytes);
});

// The LEGACY-SYMLINK arm owes the same rule as `guardedStage` - an
// unanchored nomination may fill or refresh a slot, never demote one -
// because it decides the same thing: which bytes replace the slot. Copying
// the running binary over a link that points at a NEWER CLI demotes the
// registered service.
//
// It asks that of the link's TARGET, never of the slot, and the three
// tests below are the whole truth table: target newer (deferred to, never
// copied - the planner stages only manifest-anchored bytes or the running
// image), target older, target unable to answer. Which path is probed is
// itself load-bearing - a probe
// SPAWNS what it is given, every packaged CLI refreshes before it parses
// `--version`, and spawned THROUGH the symlink the child's
// `process.execPath` resolves to the target, missing the
// `resolve(wellKnownPath) === source` short-circuit that protects the
// regular-file case, so it re-enters this planner and spawns again. Every
// case therefore asserts on what was spawned as well as on the bytes: a
// recursive planner reaches the same staging decision, so the bytes alone
// cannot see it.
//
// Windows symlink creation needs Developer Mode, which CI runners do not
// grant - `symlinkSync` throws before the behavior under test runs.
it.skipIf(process.platform === "win32")(
  "packaged, no manifest, legacy SYMLINK to a NEWER binary: leaves the link for the target to heal, copies nothing",
  async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    const linkTarget = join(workHome, "newer-cli-the-link-points-at");
    const targetBytes = "binary B - the newer CLI the legacy link points at";
    writeFileSync(linkTarget, targetBytes);
    symlinkSync(linkTarget, wellKnownPath);
    const running = join(workHome, "running-binary");
    const runningBytes = "binary A - an older stray SEA run once";
    writeFileSync(running, runningBytes);
    // `realpath`, because that is what the planner resolves the link to:
    // on macOS the temp dir's /var canonicalises to /private/var, and a
    // mapping under the other spelling would silently never be found.
    const resolvedTarget = realpathSync(linkTarget);
    slotProbeControl.versionForPath.set(resolvedTarget, "9.9.9\n");

    const result = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    // The canned mock's child only PRINTS - it does not run the refresh the
    // real spawned CLI would. That is exactly what lets this test isolate
    // the parent's own conduct: with the healer inert, an untouched symlink
    // proves the parent copied nothing and deferred the repair, rather than
    // staging bytes it merely found at the end of a link. The re-entrant
    // test below drives the real child and pins the healed end state.
    expect(result).toBeNull();
    const stat = lstatSync(wellKnownPath);
    expect(stat.isSymbolicLink()).toBe(true);
    // Still the target's bytes through the link - and not the running
    // binary's, which is the demotion this arm must never perform.
    expect(readFileSync(wellKnownPath, "utf8")).toBe(targetBytes);
    expect(readFileSync(wellKnownPath, "utf8")).not.toBe(runningBytes);
    // The recursion pin: every spawn was the TARGET, never the slot.
    // Asserted as a set - the planner evaluates once unlocked and once
    // under the lock, and that count is not what this is about.
    expect(new Set(slotProbeControl.spawnedPaths)).toEqual(
      new Set([resolvedTarget]),
    );
    expect(slotProbeControl.spawnedPaths).not.toContain(wellKnownPath);
  },
);

// A target that reports itself OLDER has no seniority to assert, so the
// ordinary stage from the running binary de-symlinks and refreshes in one
// step. "0.0.0-alpha.1" vs the vitest-resolved "0.0.0-local": SemVer
// compares pre-release identifiers alphabetically, 'a' < 'l'.
it.skipIf(process.platform === "win32")(
  "packaged, no manifest, legacy SYMLINK to an OLDER binary: stages the running binary over the link",
  async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    const linkTarget = join(workHome, "older-cli-the-link-points-at");
    writeFileSync(linkTarget, "binary B - an older CLI");
    symlinkSync(linkTarget, wellKnownPath);
    const running = join(workHome, "running-binary");
    const runningBytes = "binary A - the running, newer CLI";
    writeFileSync(running, runningBytes);
    const resolvedTarget = realpathSync(linkTarget);
    slotProbeControl.versionForPath.set(resolvedTarget, "0.0.0-alpha.1\n");
    await warmOwnProcessCaches();

    const result = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(result?.staged).toBe("staged");
    expect(lstatSync(wellKnownPath).isSymbolicLink()).toBe(false);
    expect(readFileSync(wellKnownPath, "utf8")).toBe(runningBytes);
    expect(new Set(slotProbeControl.spawnedPaths)).toEqual(
      new Set([resolvedTarget]),
    );
    expect(slotProbeControl.spawnedPaths).not.toContain(wellKnownPath);
  },
);

// The third cell, and the one that decides whether `realpath` succeeding is
// enough on its own: a link resolving to something that is NOT a CLI -
// another tool, anything an old installer left behind. Copying those bytes
// in would hand the registered service and the host a program that never
// runs this refresh, so nothing would ever repair the slot; only a separate,
// by-hand invocation of a real CLI could. The running packaged CLI
// demonstrably can answer, so it wins. Driven by the mock's default spawn
// failure for an unmapped path - what pointing `execFile` at a
// non-executable actually does.
//
// Deliberately NOT a shebang script, which is the neighbouring cell: that
// one is refused for being ineligible for the slot before anything spawns,
// and a fixture carrying both properties could not tell the two apart.
it.skipIf(process.platform === "win32")(
  "packaged, no manifest, legacy SYMLINK to something that cannot answer: stages the running binary",
  async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    const linkTarget = join(workHome, "not-a-traycer-cli-at-all");
    const targetBytes = "binary C - some other tool an installer left behind";
    writeFileSync(linkTarget, targetBytes);
    symlinkSync(linkTarget, wellKnownPath);
    const running = join(workHome, "running-binary");
    const runningBytes = "binary A - the running packaged CLI";
    writeFileSync(running, runningBytes);
    // No `versionForPath` entry for the target: it cannot say what it is.
    const resolvedTarget = realpathSync(linkTarget);
    await warmOwnProcessCaches();

    const result = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(result?.staged).toBe("staged");
    expect(lstatSync(wellKnownPath).isSymbolicLink()).toBe(false);
    expect(readFileSync(wellKnownPath, "utf8")).toBe(runningBytes);
    expect(readFileSync(wellKnownPath, "utf8")).not.toBe(targetBytes);
    expect(new Set(slotProbeControl.spawnedPaths)).toEqual(
      new Set([resolvedTarget]),
    );
    expect(slotProbeControl.spawnedPaths).not.toContain(wellKnownPath);
  },
);

// The three cases above pin WHICH path is probed. None of them can fail on
// the thing that actually costs users a machine, because their spawned child
// only prints: a probe launches a packaged CLI, that CLI runs this refresh
// before commander parses `--version`, and whether IT probes in turn is a
// question no canned answer is asked.
//
// So this one runs the real child. `onSpawn` re-enters the real entry point
// under the spawned binary's identity - exactly what the operating system
// would do - and the assertion is on nesting DEPTH, because that is what
// distinguishes the two outcomes. A planner that lets a child probe does not
// merely repeat work: each level is a fresh ~100 MB process, `execFile`'s
// timeout can only kill the level it launched, and every deeper descendant
// is orphaned. The depth cap is what keeps a regression from hanging this
// suite instead of failing it; the recursion is otherwise unbounded.
//
// A child that spawns nothing is the fix stated as a measurement: maximum
// depth 1 means every probe in the run was issued by the top-level process.
it.skipIf(process.platform === "win32")(
  "packaged, no manifest, legacy SYMLINK to a REAL CLI: the spawned child probes nothing",
  async () => {
    seaState.current = true;
    const { refreshWellKnownSlotIfStale, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    const linkTarget = join(workHome, "newer-cli-the-link-points-at");
    const targetBytes = "binary B - the newer CLI the legacy link points at";
    writeFileSync(linkTarget, targetBytes);
    symlinkSync(linkTarget, wellKnownPath);
    const running = join(workHome, "running-binary");
    writeFileSync(running, "binary A - an older stray SEA run once");
    const resolvedTarget = realpathSync(linkTarget);
    slotProbeControl.versionForPath.set(resolvedTarget, "9.9.9\n");

    let liveDepth = 0;
    let maxDepth = 0;
    slotProbeControl.onSpawn = async (file: string): Promise<void> => {
      liveDepth += 1;
      maxDepth = Math.max(maxDepth, liveDepth);
      try {
        // Past this the run is already a fork bomb and the only question
        // left is whether the suite reports it or hangs. Thrown rather than
        // returned because the production catch turns any spawn failure into
        // `false`, which would otherwise let an unfixed planner unwind
        // quietly - `maxDepth` is what fails the test either way.
        if (liveDepth <= 3) {
          await withExecPath(file, () =>
            refreshWellKnownSlotIfStale(ENVIRONMENT),
          );
        }
      } finally {
        liveDepth -= 1;
      }
    };

    const result = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );

    expect(maxDepth).toBe(1);
    // And the end state is still the one the arm exists to produce: the
    // newer bytes, in a real file. The child de-symlinks the slot from its
    // own image on the way past, so this run converges rather than staging
    // again - `current` and `staged` are both correct here, a downgrade is
    // not.
    expect(result?.staged).not.toBe("failed");
    const stat = lstatSync(wellKnownPath);
    expect(stat.isSymbolicLink()).toBe(false);
    expect(stat.isFile()).toBe(true);
    expect(readFileSync(wellKnownPath, "utf8")).toBe(targetBytes);
  },
);

// `wellKnownSlotRefreshHasConverged` answers whether a refresh right now
// would find nothing to copy - the convergence probe behind the supervised
// entry's restart decision. A `staged` outcome alone is not sufficient
// grounds to exit-and-relaunch: on a volume that cannot reproduce mtimes AND
// cannot land the `.source.json` sidecar, every start would stage
// "successfully", exit for a restart, and the restarted process would find
// the slot unprovably fresh and do it all again - the unbounded
// re-copying supervisor loop this gate exists to break.
describe("wellKnownSlotRefreshHasConverged", () => {
  it("false while a refresh would still copy", async () => {
    seaState.current = true;
    const { wellKnownSlotRefreshHasConverged, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    writeFileSync(wellKnownPath, "stale slot bytes");
    const running = join(workHome, "running-binary");
    writeFileSync(running, "a running binary with a different length");
    const base = Date.now();
    utimesSync(wellKnownPath, new Date(base), new Date(base));
    utimesSync(running, new Date(base - 120_000), new Date(base - 120_000));
    // No manifest, and the probe is unmapped, so the downgrade guard's
    // default-failing probe cannot suppress the stage - the plan is "stage"
    // for the ordinary reason (mismatched size/mtime), not staged for a
    // reason this test is not exercising.

    const result = await withExecPath(running, () =>
      wellKnownSlotRefreshHasConverged(ENVIRONMENT),
    );

    expect(result).toBe(false);
  });
  // The exact precondition of the unbounded exit-75 supervisor loop the gate
  // exists to break: a filesystem that cannot mirror timestamps (`utimes` is
  // a no-op) AND cannot land the staging record (its path is occupied by a
  // directory, so the best-effort write fails silently). The copy itself
  // still succeeds - staging is best-effort about freshness bookkeeping, not
  // about the bytes - but nothing on disk can prove the result fresh on the
  // next pass, so the gate must report `false` even though the refresh just
  // staged successfully.
  it("false when the filesystem cannot persist freshness: utimes is a no-op AND the record cannot be written", async () => {
    seaState.current = true;
    utimesControl.noop = true;
    const {
      refreshWellKnownSlotIfStale,
      wellKnownSlotRefreshHasConverged,
      wellKnownCliBinaryPath,
    } = await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    writeFileSync(wellKnownPath, "stale slot bytes");
    const running = join(workHome, "running-binary");
    writeFileSync(running, "the running binary's bytes");
    const base = Date.now();
    utimesSync(running, new Date(base - 120_000), new Date(base - 120_000));
    // Occupies the staging record's path with a DIRECTORY, so
    // `writeSlotSourceRecord`'s best-effort `writeFile` fails silently and
    // no record lands - the same as a volume that simply refuses the write.
    mkdirSync(`${wellKnownPath}.source.json`, { recursive: true });

    const refreshResult = await withExecPath(running, () =>
      refreshWellKnownSlotIfStale(ENVIRONMENT),
    );
    expect(refreshResult?.staged).toBe("staged");

    const converged = await withExecPath(running, () =>
      wellKnownSlotRefreshHasConverged(ENVIRONMENT),
    );

    expect(converged).toBe(false);
  });
});

// The restart decision compares the running binary against the slot that was
// just republished. Getting that comparison wrong is silent in both
// directions - a missed restart leaves the supervised host running the
// previous CLI forever, which is the exact bug this whole change exists to
// fix - so the spellings that must reduce to one path are pinned here.
async function canonicalBinaryPathOf(path: string): Promise<string> {
  const { canonicalBinaryPath } = await import("../well-known-cli");
  return canonicalBinaryPath(path);
}

// The restart decision asks whether THIS process's image came from the slot,
// and it has to be answered before the slot is replaced. These pin the
// spellings that must reduce to "yes", the legacy-symlink case above all:
// there `process.execPath` reports the link's TARGET, so the running binary
// and the slot are one file under two names, and only resolving both sees it.
describe("isRunningFromWellKnownSlot", () => {
  it("is true when the running binary IS the slot", async () => {
    const { isRunningFromWellKnownSlot, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    writeFileSync(wellKnownPath, "the slot binary itself");

    await expect(
      withExecPath(wellKnownPath, () =>
        isRunningFromWellKnownSlot(ENVIRONMENT),
      ),
    ).resolves.toBe(true);
  });

  // The case the restart guard used to miss entirely. An older Desktop left
  // the slot as a SYMLINK; the service launches through it, and Node reports
  // the resolved TARGET as `process.execPath`. Comparing the target's path
  // against the slot path finds two different strings and concludes this
  // process was not the one replaced - so the supervisor keeps running the
  // old image after the refresh swaps the link for a real copy.
  it.skipIf(process.platform === "win32")(
    "is true when the slot is a legacy SYMLINK and the process runs its target",
    async () => {
      const { isRunningFromWellKnownSlot, wellKnownCliBinaryPath } =
        await import("../well-known-cli");
      const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
      mkdirSync(dirname(wellKnownPath), { recursive: true });
      const target = join(workHome, "legacy-target-binary");
      writeFileSync(target, "the binary an older Desktop linked to");
      symlinkSync(target, wellKnownPath);

      // What Node would report for a process launched through the link.
      await expect(
        withExecPath(target, () => isRunningFromWellKnownSlot(ENVIRONMENT)),
      ).resolves.toBe(true);
    },
  );

  it("is false for a packaged binary that is not the slot", async () => {
    const { isRunningFromWellKnownSlot, wellKnownCliBinaryPath } =
      await import("../well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(dirname(wellKnownPath), { recursive: true });
    writeFileSync(wellKnownPath, "the slot binary");
    const elsewhere = join(workHome, "some-other-binary");
    writeFileSync(elsewhere, "a co-installed CLI somewhere else");

    await expect(
      withExecPath(elsewhere, () => isRunningFromWellKnownSlot(ENVIRONMENT)),
    ).resolves.toBe(false);
  });
});

describe("canonicalBinaryPath", () => {
  // Both spellings are assembled with the raw separator, NOT with `join`.
  // `join` normalizes as it builds, so `join(workHome, "sub", "..", "traycer")`
  // returns the very string `join(workHome, "traycer")` does - handing both sides
  // of the assertion identical input and passing for any implementation at
  // all, including one that never normalized anything. The `..` segment has
  // to survive construction to reach the code under test.
  it("reduces two spellings of the same existing file to one path", async () => {
    const binary = join(workHome, "traycer");
    writeFileSync(binary, "binary bytes");
    mkdirSync(join(workHome, "sub"), { recursive: true });
    const indirect = [workHome, "sub", "..", "traycer"].join(sep);
    expect(indirect).not.toBe(binary);

    expect(await canonicalBinaryPathOf(indirect)).toBe(
      await canonicalBinaryPathOf(binary),
    );
  });

  // A path that cannot be realpath-ed must not throw - and on POSIX this is
  // the NORMAL case for the running image right after the slot is replaced,
  // not an exotic one: the rename can leave `process.execPath` naming an
  // unlinked inode. Throwing here would take out the restart decision with
  // it.
  //
  // The input carries a `..` for the same reason as above. `resolve` on an
  // already-absolute, already-normalized path is a no-op, so asserting
  // against `resolve(missing)` would hold just as well for an implementation
  // that returned its argument untouched.
  it("falls back to a resolved path when the file cannot be realpath-ed", async () => {
    const missing = [workHome, "never-existed", "..", "traycer"].join(sep);

    // The expectation folds case on win32 exactly as the production code
    // does - `canonicalBinaryPath` lowercases there, and comparing against
    // an unfolded `join()` would fail every local Windows run for a platform
    // reason rather than a code defect. Folded by hand rather than through
    // `canonicalBinaryPathOf`, which would compare the function to itself.
    const resolved = join(workHome, "traycer");
    expect(await canonicalBinaryPathOf(missing)).toBe(
      process.platform === "win32" ? resolved.toLowerCase() : resolved,
    );
  });

  it.skipIf(process.platform === "win32")(
    "reduces a symlink alias to the file it points at",
    async () => {
      const binary = join(workHome, "traycer");
      writeFileSync(binary, "binary bytes");
      const alias = join(workHome, "traycer-alias");
      symlinkSync(binary, alias);

      expect(await canonicalBinaryPathOf(alias)).toBe(
        await canonicalBinaryPathOf(binary),
      );
    },
  );

  // Windows path comparison is case-insensitive, and neither `resolve` nor a
  // JS-level `realpath` normalizes case - so `C:\Users\...` from
  // `process.execPath` and `c:\users\...` built from `homedir()` would
  // compare unequal and silently skip the restart. Driven against a
  // non-existent path on purpose: that exercises the `resolve` fallback,
  // which is the branch a real Windows run takes when the running image has
  // just been replaced.
  it("folds case on win32, so two spellings of one Windows path agree", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
    if (descriptor === undefined) {
      throw new Error("process.platform descriptor missing");
    }
    Object.defineProperty(process, "platform", {
      value: "win32",
      configurable: true,
    });
    try {
      const upper = join(workHome, "BIN", "Traycer.exe");
      const lower = join(workHome, "bin", "traycer.exe");

      expect(await canonicalBinaryPathOf(upper)).toBe(
        await canonicalBinaryPathOf(lower),
      );
    } finally {
      Object.defineProperty(process, "platform", descriptor);
    }
  });

  it.skipIf(process.platform === "win32")(
    "does NOT fold case off win32, where two spellings are two different files",
    async () => {
      const upper = join(workHome, "BIN", "Traycer");
      const lower = join(workHome, "bin", "traycer");

      expect(await canonicalBinaryPathOf(upper)).not.toBe(
        await canonicalBinaryPathOf(lower),
      );
    },
  );
});
