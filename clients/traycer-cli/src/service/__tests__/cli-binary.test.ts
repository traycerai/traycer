import { useHome } from "../../../../../scripts/test-home";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { PathLike } from "node:fs";
import { lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Environment } from "../../runner/environment";

// Interpreter runs can lack `node:sea`. Stub its dynamic import to exercise
// both packaged and unpackaged runs.
const seaState = vi.hoisted(() => ({ current: false }));
vi.mock("node:sea", () => ({ isSea: () => seaState.current }));

// A noexec mount can allow copying and chmod yet refuse execution with EACCES.
// Simulate that refusal per path. Default to a supported Node version so tests
// of candidate selection can ignore version checks.
const execControl = vi.hoisted(() => ({
  refuseWithEaccesForPaths: [] as string[],
  // A timeout gives no proof of a spawn refusal. EACCES alone would miss an
  // unconditional false on probe errors.
  failWithEtimedoutForPaths: [] as string[],
  versionForPath: new Map<string, string>(),
  defaultVersion: "v22.14.0\n",
}));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  const run = (
    file: string,
  ): { readonly error: Error | null; readonly stdout: string } => {
    if (execControl.refuseWithEaccesForPaths.includes(file)) {
      return {
        error: Object.assign(new Error(`simulated EACCES executing ${file}`), {
          code: "EACCES",
        }),
        stdout: "",
      };
    }
    if (execControl.failWithEtimedoutForPaths.includes(file)) {
      return {
        error: Object.assign(
          new Error(`simulated ETIMEDOUT executing ${file}`),
          { code: "ETIMEDOUT" },
        ),
        stdout: "",
      };
    }
    return {
      error: null,
      stdout:
        execControl.versionForPath.get(file) ?? execControl.defaultVersion,
    };
  };
  const mockExecFile = (
    file: string,
    _args: readonly string[],
    _options: unknown,
    callback: (error: Error | null, stdout: string, stderr: string) => void,
  ): unknown => {
    const { error, stdout } = run(file);
    callback(error, stdout, "");
    return {};
  };
  // Match execFile's custom promise result. Plain callback promisification
  // gives a string, so destructuring `stdout` would yield undefined.
  Object.defineProperty(mockExecFile, promisify.custom, {
    value: (file: string) =>
      new Promise<{ stdout: string; stderr: string }>(
        (resolvePromise, reject) => {
          const { error, stdout } = run(file);
          if (error !== null) reject(error);
          else resolvePromise({ stdout, stderr: "" });
        },
      ),
  });
  return { ...actual, execFile: mockExecFile };
});

// Mock homedir before dynamic imports so path lookups use the sandbox
// even if a dependency requests the data root during initialization.
const osHome = vi.hoisted(() => ({ current: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => osHome.current || actual.tmpdir() };
});

// The Windows fixture fails the publish rename by call number so the
// real move aside and restore run around it.
const renameControl = vi.hoisted(() => ({
  callCount: 0,
  failOnCallNumber: null as number | null,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: async (oldPath: PathLike, newPath: PathLike): Promise<void> => {
      renameControl.callCount += 1;
      if (renameControl.callCount === renameControl.failOnCallNumber) {
        throw new Error("simulated publish rename failure");
      }
      await actual.rename(oldPath, newPath);
    },
  };
});

// Capture staging warnings without appending to the user's ~/.traycer log.
const mocks = vi.hoisted(() => ({
  cliLoggerWarnMock: vi.fn(),
}));
vi.mock("../../logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../logger")>();
  return {
    ...actual,
    createCliLogger: () => ({
      debug: vi.fn(),
      info: vi.fn(),
      warn: mocks.cliLoggerWarnMock,
      error: vi.fn(),
    }),
  };
});

let restoreHome: (() => void) | undefined;
const ORIGINAL_DISTRIBUTION = process.env.TRAYCER_CLI_DISTRIBUTION;
const ORIGINAL_PATH = process.env.PATH;
const ORIGINAL_ARGV = process.argv;
const ENVIRONMENT: Environment = "production";
let workHome: string;

beforeEach(() => {
  workHome = mkdtempSync(join(tmpdir(), "traycer-cli-cli-binary-test-"));
  osHome.current = workHome;
  restoreHome = useHome(workHome);
  delete process.env.TRAYCER_CLI_DISTRIBUTION;
  seaState.current = false;
  process.argv = [...ORIGINAL_ARGV];
  renameControl.callCount = 0;
  renameControl.failOnCallNumber = null;
  execControl.refuseWithEaccesForPaths = [];
  execControl.failWithEtimedoutForPaths = [];
  execControl.versionForPath = new Map();
  mocks.cliLoggerWarnMock.mockClear();
  vi.resetModules();
});

afterEach(() => {
  restoreHome?.();
  if (ORIGINAL_DISTRIBUTION === undefined) {
    delete process.env.TRAYCER_CLI_DISTRIBUTION;
  } else {
    process.env.TRAYCER_CLI_DISTRIBUTION = ORIGINAL_DISTRIBUTION;
  }
  if (ORIGINAL_PATH === undefined) {
    delete process.env.PATH;
  } else {
    process.env.PATH = ORIGINAL_PATH;
  }
  process.argv = ORIGINAL_ARGV;
  rmSync(workHome, { recursive: true, force: true });
});

// `npmInterpreterInvocation`'s PATH fallback (Fix 4) resolves an absolute
// `node` off `process.env.PATH` - tests that want a deterministic answer
// point PATH at a directory they fully control rather than trusting
// whatever the host machine happens to have installed.
function withPath<T>(pathValue: string, run: () => Promise<T>): Promise<T> {
  const original = process.env.PATH;
  process.env.PATH = pathValue;
  return run().finally(() => {
    if (original === undefined) {
      delete process.env.PATH;
    } else {
      process.env.PATH = original;
    }
  });
}

// The version probe is mocked, so the stand-in's contents never run.
function writeFakeExecutableNode(dir: string): string {
  const name = process.platform === "win32" ? "node.exe" : "node";
  const path = join(dir, name);
  writeFileSync(path, "#!/bin/sh\necho fake-node\n");
  if (process.platform !== "win32") {
    chmodSync(path, 0o755);
  }
  return path;
}

// X_OK on a directory permits searching it. Require a regular file before
// accepting a PATH candidate.
function writeNodeLookingDirectory(dir: string): string {
  const name = process.platform === "win32" ? "node.exe" : "node";
  const path = join(dir, name);
  mkdirSync(path);
  return path;
}

describe("resolveServiceCliInvocation", () => {
  it("uses an override that exists on disk verbatim, with empty args", async () => {
    const overridePath = join(workHome, "override-binary");
    writeFileSync(overridePath, "binary");
    const { resolveServiceCliInvocation } = await import("../cli-binary");

    const result = await resolveServiceCliInvocation({
      environment: ENVIRONMENT,
      override: overridePath,
      allowSelfInvocation: false,
    });

    expect(result).toEqual({ command: overridePath, args: [] });
  });

  it("throws SERVICE_CLI_PATH_UNRESOLVED when the override does not exist", async () => {
    const overridePath = join(workHome, "does-not-exist");
    const { resolveServiceCliInvocation } = await import("../cli-binary");
    const { CLI_ERROR_CODES, CliError } = await import("../../runner/errors");

    let caught: unknown = null;
    try {
      await resolveServiceCliInvocation({
        environment: ENVIRONMENT,
        override: overridePath,
        allowSelfInvocation: false,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(CliError);
    if (caught instanceof CliError) {
      expect(caught.code).toBe(CLI_ERROR_CODES.SERVICE_CLI_PATH_UNRESOLVED);
    }
  });

  // An existence check would let a directory into a unit that systemd and
  // launchd accept but cannot start.
  it("throws SERVICE_CLI_PATH_UNRESOLVED when the override is a DIRECTORY", async () => {
    const overridePath = join(workHome, "a-directory-not-a-binary");
    mkdirSync(overridePath, { recursive: true });
    const { resolveServiceCliInvocation } = await import("../cli-binary");
    const { CLI_ERROR_CODES, CliError } = await import("../../runner/errors");

    let caught: unknown = null;
    try {
      await resolveServiceCliInvocation({
        environment: ENVIRONMENT,
        override: overridePath,
        allowSelfInvocation: false,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(CliError);
    if (caught instanceof CliError) {
      expect(caught.code).toBe(CLI_ERROR_CODES.SERVICE_CLI_PATH_UNRESOLVED);
    }
  });

  // The host checks the well-known slot before the invocation record or
  // service registration, so keep the staged copy current.
  it("stages the well-known slot from the CLI manifest's binaryPath and returns the slot path", async () => {
    const binaryPath = join(workHome, "manifest-binary");
    const binaryBytes = "manifest binary bytes";
    writeFileSync(binaryPath, binaryBytes);
    const { writeCliManifest } = await import("../../manifest/cli-manifest");
    await writeCliManifest(ENVIRONMENT, {
      version: "1.0.0",
      installedAt: new Date().toISOString(),
      binaryPath,
      source: "manual",
      pendingUpgrade: null,
    });
    const { wellKnownCliBinaryPath } =
      await import("../../store/well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    const { resolveServiceCliInvocation } = await import("../cli-binary");

    const result = await resolveServiceCliInvocation({
      environment: ENVIRONMENT,
      override: null,
      allowSelfInvocation: false,
    });

    expect(result).toEqual({ command: wellKnownPath, args: [] });
    const slotStat = await lstat(wellKnownPath);
    expect(slotStat.isSymbolicLink()).toBe(false);
    expect(slotStat.isFile()).toBe(true);
    expect(readFileSync(wellKnownPath, "utf8")).toBe(binaryBytes);
  });

  // Re-anchoring changes the manifest path. Host discovery still probes the
  // same slot, which must track the new bytes.
  it("re-anchoring the manifest to a different binaryPath re-stages the SAME well-known slot with the new bytes", async () => {
    const { writeCliManifest } = await import("../../manifest/cli-manifest");
    const { wellKnownCliBinaryPath } =
      await import("../../store/well-known-cli");
    const { resolveServiceCliInvocation } = await import("../cli-binary");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);

    const binaryA = join(workHome, "manifest-binary-a");
    writeFileSync(binaryA, "binary-a-bytes");
    await writeCliManifest(ENVIRONMENT, {
      version: "1.0.0",
      installedAt: new Date().toISOString(),
      binaryPath: binaryA,
      source: "manual",
      pendingUpgrade: null,
    });

    const firstResult = await resolveServiceCliInvocation({
      environment: ENVIRONMENT,
      override: null,
      allowSelfInvocation: false,
    });
    expect(firstResult).toEqual({ command: wellKnownPath, args: [] });
    expect(readFileSync(wellKnownPath, "utf8")).toBe("binary-a-bytes");

    const binaryB = join(workHome, "manifest-binary-b");
    writeFileSync(binaryB, "binary-b-bytes-different");
    await writeCliManifest(ENVIRONMENT, {
      version: "2.0.0",
      installedAt: new Date().toISOString(),
      binaryPath: binaryB,
      source: "manual",
      pendingUpgrade: null,
    });

    const secondResult = await resolveServiceCliInvocation({
      environment: ENVIRONMENT,
      override: null,
      allowSelfInvocation: false,
    });

    expect(secondResult).toEqual({ command: wellKnownPath, args: [] });
    expect(readFileSync(wellKnownPath, "utf8")).toBe(
      "binary-b-bytes-different",
    );
  });

  // If staging leaves no slot, keep registration possible with the
  // runnable manifest binary.
  it("falls back to the manifest's binaryPath directly when staging the well-known slot fails", async () => {
    const binaryPath = join(workHome, "manifest-binary-staging-fails");
    writeFileSync(binaryPath, "binary bytes");
    const { writeCliManifest } = await import("../../manifest/cli-manifest");
    await writeCliManifest(ENVIRONMENT, {
      version: "1.0.0",
      installedAt: new Date().toISOString(),
      binaryPath,
      source: "manual",
      pendingUpgrade: null,
    });
    const { cliInstallHomeDir } = await import("../../store/paths");
    const parentDir = cliInstallHomeDir(ENVIRONMENT);
    const binDirPath = join(parentDir, "bin");
    // A file at `bin` forces mkdir to fail during staging.
    writeFileSync(binDirPath, "not a directory");
    const { resolveServiceCliInvocation } = await import("../cli-binary");

    const result = await resolveServiceCliInvocation({
      environment: ENVIRONMENT,
      override: null,
      allowSelfInvocation: false,
    });

    expect(result).toEqual({ command: binaryPath, args: [] });
  });

  // On Linux prod a first apt/rpm run without a user manifest can synthesize
  // one from the system marker. Stub the platform so every CI runner exercises
  // that staging path.
  it("stages the well-known slot end-to-end from a synthesized apt/rpm system-source manifest", async () => {
    const { __setSystemSourceMarkerDirForTest } =
      await import("../../manifest/cli-manifest");
    const markerDir = mkdtempSync(
      join(tmpdir(), "traycer-cli-binary-marker-test-"),
    );
    const previousMarkerDir = __setSystemSourceMarkerDirForTest(markerDir);
    const platformDescriptor = Object.getOwnPropertyDescriptor(
      process,
      "platform",
    );
    if (platformDescriptor === undefined) {
      throw new Error("process.platform descriptor missing");
    }
    Object.defineProperty(process, "platform", {
      value: "linux",
      configurable: true,
    });
    try {
      const aptBinaryPath = join(workHome, "apt-installed-traycer");
      writeFileSync(aptBinaryPath, "apt binary bytes");
      writeFileSync(
        join(markerDir, "source.apt"),
        JSON.stringify({ binaryPath: aptBinaryPath, version: "1.5.0" }),
        "utf8",
      );
      const { wellKnownCliBinaryPath } =
        await import("../../store/well-known-cli");
      const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
      const { resolveServiceCliInvocation } = await import("../cli-binary");

      const result = await resolveServiceCliInvocation({
        environment: ENVIRONMENT,
        override: null,
        allowSelfInvocation: false,
      });

      expect(result).toEqual({ command: wellKnownPath, args: [] });
      const slotStat = await lstat(wellKnownPath);
      expect(slotStat.isSymbolicLink()).toBe(false);
      expect(slotStat.isFile()).toBe(true);
      expect(readFileSync(wellKnownPath, "utf8")).toBe("apt binary bytes");
    } finally {
      Object.defineProperty(process, "platform", platformDescriptor);
      __setSystemSourceMarkerDirForTest(previousMarkerDir);
      rmSync(markerDir, { recursive: true, force: true });
    }
  });

  it("throws SERVICE_CLI_PATH_UNRESOLVED when the manifest is present but its binaryPath is missing", async () => {
    const binaryPath = join(workHome, "missing-manifest-binary");
    const { writeCliManifest } = await import("../../manifest/cli-manifest");
    await writeCliManifest(ENVIRONMENT, {
      version: "1.0.0",
      installedAt: new Date().toISOString(),
      binaryPath,
      source: "manual",
      pendingUpgrade: null,
    });
    const { resolveServiceCliInvocation } = await import("../cli-binary");
    const { CLI_ERROR_CODES, CliError } = await import("../../runner/errors");

    let caught: unknown = null;
    try {
      await resolveServiceCliInvocation({
        environment: ENVIRONMENT,
        override: null,
        allowSelfInvocation: false,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(CliError);
    if (caught instanceof CliError) {
      expect(caught.code).toBe(CLI_ERROR_CODES.SERVICE_CLI_PATH_UNRESOLVED);
    }
  });

  // The npm shim can supply a manifest without an install hook. A non-packaged
  // run with that shim can pin its own interpreter because systemd's PATH may
  // omit the user's nvm installation.
  it("pins the interpreter when a persisted manifest's source is npm and the distribution shim env is set", async () => {
    const binaryPath = join(workHome, "npm-bundle.js");
    writeFileSync(binaryPath, "#!/usr/bin/env node\n");
    const { writeCliManifest } = await import("../../manifest/cli-manifest");
    await writeCliManifest(ENVIRONMENT, {
      version: "1.0.0",
      installedAt: new Date().toISOString(),
      binaryPath,
      source: "npm",
      pendingUpgrade: null,
    });
    process.env.TRAYCER_CLI_DISTRIBUTION = "npm";
    const { resolveServiceCliInvocation } = await import("../cli-binary");

    const result = await resolveServiceCliInvocation({
      environment: ENVIRONMENT,
      override: null,
      allowSelfInvocation: false,
    });

    expect(result).toEqual({ command: process.execPath, args: [binaryPath] });
    // Staging the script would leave its shebang dependent on the host's
    // PATH instead of pinning the interpreter.
    const { wellKnownCliBinaryPath } =
      await import("../../store/well-known-cli");
    expect(existsSync(wellKnownCliBinaryPath(ENVIRONMENT))).toBe(false);
  });

  // Without the shim, scan the resolving user's PATH for a supported Node. The
  // service manager may lack nvm or asdf. Control PATH to exclude system
  // installs.
  it("pins the first executable node found on PATH when source is npm and the distribution shim env is unset", async () => {
    const binaryPath = join(workHome, "npm-bundle.js");
    writeFileSync(binaryPath, "#!/usr/bin/env node\n");
    const { writeCliManifest } = await import("../../manifest/cli-manifest");
    await writeCliManifest(ENVIRONMENT, {
      version: "1.0.0",
      installedAt: new Date().toISOString(),
      binaryPath,
      source: "npm",
      pendingUpgrade: null,
    });
    const pathDir = mkdtempSync(join(tmpdir(), "traycer-cli-fake-node-"));
    const fakeNode = writeFakeExecutableNode(pathDir);
    try {
      const { resolveServiceCliInvocation } = await import("../cli-binary");

      const result = await withPath(pathDir, () =>
        resolveServiceCliInvocation({
          environment: ENVIRONMENT,
          override: null,
          allowSelfInvocation: false,
        }),
      );

      expect(result).toEqual({ command: fakeNode, args: [binaryPath] });
      const { wellKnownCliBinaryPath } =
        await import("../../store/well-known-cli");
      expect(existsSync(wellKnownCliBinaryPath(ENVIRONMENT))).toBe(false);
    } finally {
      rmSync(pathDir, { recursive: true, force: true });
    }
  });

  // Even with the shim, a packaged process must scan PATH because its execPath
  // points to the SEA binary.
  it("pins the first executable node found on PATH when source is npm, the shim env is set, but the resolving run is packaged", async () => {
    seaState.current = true;
    const binaryPath = join(workHome, "npm-bundle.js");
    writeFileSync(binaryPath, "#!/usr/bin/env node\n");
    const { writeCliManifest } = await import("../../manifest/cli-manifest");
    await writeCliManifest(ENVIRONMENT, {
      version: "1.0.0",
      installedAt: new Date().toISOString(),
      binaryPath,
      source: "npm",
      pendingUpgrade: null,
    });
    process.env.TRAYCER_CLI_DISTRIBUTION = "npm";
    const pathDir = mkdtempSync(join(tmpdir(), "traycer-cli-fake-node-"));
    const fakeNode = writeFakeExecutableNode(pathDir);
    try {
      const { resolveServiceCliInvocation } = await import("../cli-binary");

      const result = await withPath(pathDir, () =>
        resolveServiceCliInvocation({
          environment: ENVIRONMENT,
          override: null,
          allowSelfInvocation: false,
        }),
      );

      expect(result).toEqual({ command: fakeNode, args: [binaryPath] });
      // Even a packaged run must leave the slot untouched for npm.
      const { wellKnownCliBinaryPath } =
        await import("../../store/well-known-cli");
      expect(existsSync(wellKnownCliBinaryPath(ENVIRONMENT))).toBe(false);
    } finally {
      rmSync(pathDir, { recursive: true, force: true });
    }
  });

  // A host or stripped shell can lack Node while the service manager has it.
  // Refusing a bare script could break POSIX re-registration. Windows cannot
  // launch a .js directly, so the resolver throws there. Skip that platform.
  it.skipIf(process.platform === "win32")(
    "registers the bare script with a warning when no node executable exists anywhere on PATH (POSIX fallback)",
    async () => {
      const binaryPath = join(workHome, "npm-bundle.js");
      writeFileSync(binaryPath, "#!/usr/bin/env node\n");
      const { writeCliManifest } = await import("../../manifest/cli-manifest");
      await writeCliManifest(ENVIRONMENT, {
        version: "1.0.0",
        installedAt: new Date().toISOString(),
        binaryPath,
        source: "npm",
        pendingUpgrade: null,
      });
      const emptyPathDir = mkdtempSync(
        join(tmpdir(), "traycer-cli-empty-path-"),
      );
      try {
        const { resolveServiceCliInvocation } = await import("../cli-binary");

        const result = await withPath(emptyPathDir, () =>
          resolveServiceCliInvocation({
            environment: ENVIRONMENT,
            override: null,
            allowSelfInvocation: false,
          }),
        );

        expect(result).toEqual({ command: binaryPath, args: [] });
        expect(mocks.cliLoggerWarnMock).toHaveBeenCalledWith(
          expect.stringMatching(/falling back to the bare script/),
          expect.objectContaining({ binaryPath }),
        );
      } finally {
        rmSync(emptyPathDir, { recursive: true, force: true });
      }
    },
  );

  it("skips a directory named node on an earlier PATH entry and pins the real executable on a later entry", async () => {
    const binaryPath = join(workHome, "npm-bundle.js");
    writeFileSync(binaryPath, "#!/usr/bin/env node\n");
    const { writeCliManifest } = await import("../../manifest/cli-manifest");
    await writeCliManifest(ENVIRONMENT, {
      version: "1.0.0",
      installedAt: new Date().toISOString(),
      binaryPath,
      source: "npm",
      pendingUpgrade: null,
    });
    const firstDir = mkdtempSync(join(tmpdir(), "traycer-cli-node-dir-first-"));
    const secondDir = mkdtempSync(
      join(tmpdir(), "traycer-cli-node-real-second-"),
    );
    writeNodeLookingDirectory(firstDir);
    const realNode = writeFakeExecutableNode(secondDir);
    try {
      const { resolveServiceCliInvocation } = await import("../cli-binary");

      const result = await withPath(`${firstDir}${delimiter}${secondDir}`, () =>
        resolveServiceCliInvocation({
          environment: ENVIRONMENT,
          override: null,
          allowSelfInvocation: false,
        }),
      );

      expect(result).toEqual({ command: realNode, args: [binaryPath] });
      const { wellKnownCliBinaryPath } =
        await import("../../store/well-known-cli");
      expect(existsSync(wellKnownCliBinaryPath(ENVIRONMENT))).toBe(false);
    } finally {
      rmSync(firstDir, { recursive: true, force: true });
      rmSync(secondDir, { recursive: true, force: true });
    }
  });

  // Meeting the npm install requirement says nothing about the Node pinned
  // later. An older /usr/bin/node ahead of nvm or asdf can leave the service
  // failing on every start.
  it("skips a too-old node on an earlier PATH entry and pins a supported one later", async () => {
    const binaryPath = join(workHome, "npm-bundle.js");
    writeFileSync(binaryPath, "#!/usr/bin/env node\n");
    const { writeCliManifest } = await import("../../manifest/cli-manifest");
    await writeCliManifest(ENVIRONMENT, {
      version: "1.0.0",
      installedAt: new Date().toISOString(),
      binaryPath,
      source: "npm",
      pendingUpgrade: null,
    });
    const oldDir = mkdtempSync(join(tmpdir(), "traycer-cli-node-old-"));
    const newDir = mkdtempSync(join(tmpdir(), "traycer-cli-node-new-"));
    const oldNode = writeFakeExecutableNode(oldDir);
    const newNode = writeFakeExecutableNode(newDir);
    execControl.versionForPath.set(oldNode, "v18.20.4\n");
    execControl.versionForPath.set(newNode, "v22.14.0\n");
    try {
      const { resolveServiceCliInvocation } = await import("../cli-binary");

      const result = await withPath(`${oldDir}${delimiter}${newDir}`, () =>
        resolveServiceCliInvocation({
          environment: ENVIRONMENT,
          override: null,
          allowSelfInvocation: false,
        }),
      );

      expect(result).toEqual({ command: newNode, args: [binaryPath] });
    } finally {
      rmSync(oldDir, { recursive: true, force: true });
      rmSync(newDir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")(
    "registers the bare script with a warning when every node on PATH is below the required version (POSIX fallback)",
    async () => {
      const binaryPath = join(workHome, "npm-bundle.js");
      writeFileSync(binaryPath, "#!/usr/bin/env node\n");
      const { writeCliManifest } = await import("../../manifest/cli-manifest");
      await writeCliManifest(ENVIRONMENT, {
        version: "1.0.0",
        installedAt: new Date().toISOString(),
        binaryPath,
        source: "npm",
        pendingUpgrade: null,
      });
      const oldDir = mkdtempSync(join(tmpdir(), "traycer-cli-node-all-old-"));
      const oldNode = writeFakeExecutableNode(oldDir);
      execControl.versionForPath.set(oldNode, "v18.20.4\n");
      try {
        const { resolveServiceCliInvocation } = await import("../cli-binary");

        const result = await withPath(oldDir, () =>
          resolveServiceCliInvocation({
            environment: ENVIRONMENT,
            override: null,
            allowSelfInvocation: false,
          }),
        );

        expect(result).toEqual({ command: binaryPath, args: [] });
        expect(mocks.cliLoggerWarnMock).toHaveBeenCalledWith(
          expect.stringMatching(/falling back to the bare script/),
          expect.objectContaining({ binaryPath }),
        );
      } finally {
        rmSync(oldDir, { recursive: true, force: true });
      }
    },
  );

  // Only the exact 22.13.0 floor distinguishes `>=` from `>` here.
  it("accepts a node at exactly the declared minimum version", async () => {
    const binaryPath = join(workHome, "npm-bundle.js");
    writeFileSync(binaryPath, "#!/usr/bin/env node\n");
    const { writeCliManifest } = await import("../../manifest/cli-manifest");
    await writeCliManifest(ENVIRONMENT, {
      version: "1.0.0",
      installedAt: new Date().toISOString(),
      binaryPath,
      source: "npm",
      pendingUpgrade: null,
    });
    const dir = mkdtempSync(join(tmpdir(), "traycer-cli-node-exact-"));
    const exactNode = writeFakeExecutableNode(dir);
    execControl.versionForPath.set(exactNode, "v22.13.0\n");
    try {
      const { resolveServiceCliInvocation } = await import("../cli-binary");

      const result = await withPath(dir, () =>
        resolveServiceCliInvocation({
          environment: ENVIRONMENT,
          override: null,
          allowSelfInvocation: false,
        }),
      );

      expect(result).toEqual({ command: exactNode, args: [binaryPath] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // One minor version below the floor catches major-only comparisons.
  it.skipIf(process.platform === "win32")(
    "registers the bare script with a warning for a node one minor version below the declared minimum version (POSIX fallback)",
    async () => {
      const binaryPath = join(workHome, "npm-bundle.js");
      writeFileSync(binaryPath, "#!/usr/bin/env node\n");
      const { writeCliManifest } = await import("../../manifest/cli-manifest");
      await writeCliManifest(ENVIRONMENT, {
        version: "1.0.0",
        installedAt: new Date().toISOString(),
        binaryPath,
        source: "npm",
        pendingUpgrade: null,
      });
      const dir = mkdtempSync(join(tmpdir(), "traycer-cli-node-just-below-"));
      const justBelow = writeFakeExecutableNode(dir);
      execControl.versionForPath.set(justBelow, "v22.12.0\n");
      try {
        const { resolveServiceCliInvocation } = await import("../cli-binary");

        const result = await withPath(dir, () =>
          resolveServiceCliInvocation({
            environment: ENVIRONMENT,
            override: null,
            allowSelfInvocation: false,
          }),
        );

        expect(result).toEqual({ command: binaryPath, args: [] });
        expect(mocks.cliLoggerWarnMock).toHaveBeenCalledWith(
          expect.stringMatching(/falling back to the bare script/),
          expect.objectContaining({ binaryPath }),
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "registers the bare script with a warning when PATH contains only a directory named node (POSIX fallback)",
    async () => {
      const binaryPath = join(workHome, "npm-bundle.js");
      writeFileSync(binaryPath, "#!/usr/bin/env node\n");
      const { writeCliManifest } = await import("../../manifest/cli-manifest");
      await writeCliManifest(ENVIRONMENT, {
        version: "1.0.0",
        installedAt: new Date().toISOString(),
        binaryPath,
        source: "npm",
        pendingUpgrade: null,
      });
      const dirOnlyPathDir = mkdtempSync(
        join(tmpdir(), "traycer-cli-node-dir-only-"),
      );
      writeNodeLookingDirectory(dirOnlyPathDir);
      try {
        const { resolveServiceCliInvocation } = await import("../cli-binary");

        const result = await withPath(dirOnlyPathDir, () =>
          resolveServiceCliInvocation({
            environment: ENVIRONMENT,
            override: null,
            allowSelfInvocation: false,
          }),
        );

        expect(result).toEqual({ command: binaryPath, args: [] });
        expect(mocks.cliLoggerWarnMock).toHaveBeenCalledWith(
          expect.stringMatching(/falling back to the bare script/),
          expect.objectContaining({ binaryPath }),
        );
      } finally {
        rmSync(dirOnlyPathDir, { recursive: true, force: true });
      }
    },
  );

  it("synthesizes an npm manifest end-to-end from the distribution shim (no manifest file, no well-known slot) and pins the interpreter", async () => {
    const argv1Path = join(workHome, "npm-bundle-argv1.js");
    writeFileSync(argv1Path, "#!/usr/bin/env node\n");
    process.env.TRAYCER_CLI_DISTRIBUTION = "npm";
    process.argv = [process.argv[0] ?? "node", argv1Path];
    const { resolveServiceCliInvocation } = await import("../cli-binary");

    const result = await resolveServiceCliInvocation({
      environment: ENVIRONMENT,
      override: null,
      allowSelfInvocation: false,
    });

    expect(result).toEqual({
      command: process.execPath,
      args: [argv1Path],
    });
    const { wellKnownCliBinaryPath } =
      await import("../../store/well-known-cli");
    expect(existsSync(wellKnownCliBinaryPath(ENVIRONMENT))).toBe(false);
  });

  it("uses the well-known binary when no manifest exists but one is staged on disk", async () => {
    const { wellKnownCliBinaryPath } =
      await import("../../store/well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    mkdirSync(join(wellKnownPath, ".."), { recursive: true });
    writeFileSync(wellKnownPath, "staged binary");
    const { resolveServiceCliInvocation } = await import("../cli-binary");

    const result = await resolveServiceCliInvocation({
      environment: ENVIRONMENT,
      override: null,
      allowSelfInvocation: false,
    });

    expect(result).toEqual({ command: wellKnownPath, args: [] });
  });

  it("throws SERVICE_CLI_PATH_UNRESOLVED when nothing is staged, the run is not packaged, and allowSelfInvocation is false", async () => {
    const { resolveServiceCliInvocation } = await import("../cli-binary");
    const { CLI_ERROR_CODES, CliError } = await import("../../runner/errors");

    let caught: unknown = null;
    try {
      await resolveServiceCliInvocation({
        environment: ENVIRONMENT,
        override: null,
        allowSelfInvocation: false,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(CliError);
    if (caught instanceof CliError) {
      expect(caught.code).toBe(CLI_ERROR_CODES.SERVICE_CLI_PATH_UNRESOLVED);
    }
  });

  it("walks argv when nothing is staged, the run is not packaged, and allowSelfInvocation is true", async () => {
    process.argv = [process.argv[0] ?? "node", "/fake/entry.js"];
    const { resolveServiceCliInvocation } = await import("../cli-binary");

    const result = await resolveServiceCliInvocation({
      environment: ENVIRONMENT,
      override: null,
      allowSelfInvocation: true,
    });

    expect(result).toEqual({
      command: process.execPath,
      args: ["/fake/entry.js"],
    });
  });

  // A SEA binary has no entry script. Replaying argv[1] as a leading argument
  // can turn the invocation name into an unknown command.
  it("stages a copy of process.execPath at the well-known slot and returns empty args when packaged, even with allowSelfInvocation false", async () => {
    seaState.current = true;
    // Copying the real ~100 MB Node binary can exceed the 5 s CI timeout. Use a
    // small fixture and compare every byte.
    const fakeExecPath = join(workHome, "fake-packaged-binary");
    // Raw non-UTF-8 bytes: a text fixture round-trips through a utf8 decode
    // and would miss corruption that only shows on binary content.
    const packagedBytes = Buffer.from([0x00, 0xff, 0x80, 0x7f, 0x01, 0xfe]);
    writeFileSync(fakeExecPath, packagedBytes);
    const originalExecPath = process.execPath;
    Object.defineProperty(process, "execPath", {
      value: fakeExecPath,
      configurable: true,
    });
    try {
      const { wellKnownCliBinaryPath } =
        await import("../../store/well-known-cli");
      const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
      const { resolveServiceCliInvocation } = await import("../cli-binary");

      const result = await resolveServiceCliInvocation({
        environment: ENVIRONMENT,
        override: null,
        allowSelfInvocation: false,
      });

      expect(result).toEqual({ command: wellKnownPath, args: [] });
      const slotStat = await lstat(wellKnownPath);
      expect(slotStat.isSymbolicLink()).toBe(false);
      expect(slotStat.isFile()).toBe(true);
      expect(readFileSync(wellKnownPath)).toEqual(packagedBytes);
    } finally {
      Object.defineProperty(process, "execPath", {
        value: originalExecPath,
        configurable: true,
      });
    }
  });

  // Winget replaces the portable executable in place without a post-install
  // hook. Refresh from the running binary before checking for an existing slot.
  it("refreshes an already-staged, stale well-known slot from the running binary when packaged", async () => {
    seaState.current = true;
    const fakeExecPath = join(workHome, "fake-packaged-binary");
    const freshBytes = "fresh packaged binary bytes";
    writeFileSync(fakeExecPath, freshBytes);
    const originalExecPath = process.execPath;
    Object.defineProperty(process, "execPath", {
      value: fakeExecPath,
      configurable: true,
    });
    try {
      const { wellKnownCliBinaryPath } =
        await import("../../store/well-known-cli");
      const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
      mkdirSync(join(wellKnownPath, ".."), { recursive: true });
      writeFileSync(wellKnownPath, "stale slot bytes from a prior version");
      const { resolveServiceCliInvocation } = await import("../cli-binary");

      const result = await resolveServiceCliInvocation({
        environment: ENVIRONMENT,
        override: null,
        allowSelfInvocation: false,
      });

      expect(result).toEqual({ command: wellKnownPath, args: [] });
      expect(readFileSync(wellKnownPath, "utf8")).toBe(freshBytes);
    } finally {
      Object.defineProperty(process, "execPath", {
        value: originalExecPath,
        configurable: true,
      });
    }
  });

  // Log the fallback because a version-scoped path can break on upgrade.
  it("falls back to process.execPath with empty args and logs a warning when packaged but staging the well-known slot fails and no slot exists", async () => {
    seaState.current = true;
    const { cliInstallHomeDir } = await import("../../store/paths");
    const parentDir = cliInstallHomeDir(ENVIRONMENT);
    const binDirPath = join(parentDir, "bin");
    // A file in place of the slot directory blocks mkdir and rules out a slot.
    mkdirSync(parentDir, { recursive: true });
    writeFileSync(binDirPath, "not a directory");
    const { resolveServiceCliInvocation } = await import("../cli-binary");

    const result = await resolveServiceCliInvocation({
      environment: ENVIRONMENT,
      override: null,
      allowSelfInvocation: false,
    });

    expect(result).toEqual({ command: process.execPath, args: [] });
    expect(mocks.cliLoggerWarnMock).toHaveBeenCalledTimes(1);
    expect(mocks.cliLoggerWarnMock).toHaveBeenCalledWith(
      "service CLI registered against an unstaged binary path",
      expect.objectContaining({ binaryPath: process.execPath }),
    );
  });

  // After a failed Windows publish, prefer the restored slot to the version-
  // scoped executable. The stale slot remains stable and visible to the host,
  // so no unstaged warning applies.
  it.each(["publication failure", "entry-image replacement"] as const)(
    "keeps the existing Windows slot after %s",
    async (failure) => {
      seaState.current = true;
      const platformDescriptor = Object.getOwnPropertyDescriptor(
        process,
        "platform",
      );
      if (platformDescriptor === undefined) {
        throw new Error("process.platform descriptor missing");
      }
      Object.defineProperty(process, "platform", {
        value: "win32",
        configurable: true,
      });
      const windows = await import("../platforms/windows");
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
      // For publication failure, let rename 1 move aside, fail 2 on publish and
      // let 3 restore. Entry-image replacement must fail before any rename.
      renameControl.failOnCallNumber =
        failure === "publication failure" ? 2 : null;
      try {
        const { captureWindowsCliFixture } =
          await import("../../__tests__/support/windows-cli-entry-image");
        const entryPath = join(workHome, "source.exe");
        writeFileSync(entryPath, "entry image");
        captureWindowsCliFixture(entryPath);
        if (failure === "entry-image replacement") {
          writeFileSync(entryPath, "replacement");
        }
        const { wellKnownCliBinaryPath } =
          await import("../../store/well-known-cli");
        const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
        mkdirSync(join(wellKnownPath, ".."), { recursive: true });
        const staleBytes = "stale-but-functional slot bytes";
        writeFileSync(wellKnownPath, staleBytes);
        const { resolveServiceCliInvocation } = await import("../cli-binary");

        const result = resolveServiceCliInvocation({
          environment: ENVIRONMENT,
          override: null,
          allowSelfInvocation: false,
        });

        if (failure === "entry-image replacement") {
          await expect(result).rejects.toMatchObject({
            code: "E_CLI_UPGRADE_BOOT_TASK_UNSUPPORTED",
          });
        } else {
          await expect(result).resolves.toEqual({
            command: wellKnownPath,
            args: [],
          });
        }
        expect(readFileSync(wellKnownPath, "utf8")).toBe(staleBytes);
        expect(renameControl.callCount).toBe(
          failure === "publication failure" ? 3 : 0,
        );
        expect(mocks.cliLoggerWarnMock).not.toHaveBeenCalled();
      } finally {
        windows.setWindowsDefinitionDepsForTests(null);
        windows.setWindowsTaskHiddenProbeForTests(null);
        Object.defineProperty(process, "platform", platformDescriptor);
        renameControl.callCount = 0;
        renameControl.failOnCallNumber = null;
      }
    },
  );

  // With noexec on /home, the copy and chmod can succeed while ExecStart fails.
  // Probe execution because mode bits alone cannot establish that the slot
  // runs.
  it("registers the source binary when the staged slot cannot execute but the source can", async () => {
    const binaryPath = join(workHome, "system-binary");
    writeFileSync(binaryPath, "the package manager's runnable binary");
    const { writeCliManifest } = await import("../../manifest/cli-manifest");
    await writeCliManifest(ENVIRONMENT, {
      version: "1.0.0",
      installedAt: new Date().toISOString(),
      binaryPath,
      source: "apt",
      pendingUpgrade: null,
    });
    const { wellKnownCliBinaryPath } =
      await import("../../store/well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    execControl.refuseWithEaccesForPaths = [wellKnownPath];
    const { resolveServiceCliInvocation } = await import("../cli-binary");

    const result = await resolveServiceCliInvocation({
      environment: ENVIRONMENT,
      override: null,
      allowSelfInvocation: false,
    });

    expect(result).toEqual({ command: binaryPath, args: [] });
    expect(mocks.cliLoggerWarnMock).toHaveBeenCalledWith(
      "staged CLI slot cannot be executed - registering the source binary instead",
      expect.objectContaining({ binaryPath, wellKnownPath }),
    );
  });

  // A timeout or nonzero exit from `--version` does not prove a spawn refusal.
  // An unconditional fallback on probe errors would lose the upgrade-stable
  // path.
  it("keeps the slot registered when the probe fails with a NON-refusal error (ETIMEDOUT)", async () => {
    const binaryPath = join(workHome, "system-binary");
    writeFileSync(binaryPath, "the package manager's runnable binary");
    const { writeCliManifest } = await import("../../manifest/cli-manifest");
    await writeCliManifest(ENVIRONMENT, {
      version: "1.0.0",
      installedAt: new Date().toISOString(),
      binaryPath,
      source: "apt",
      pendingUpgrade: null,
    });
    const { wellKnownCliBinaryPath } =
      await import("../../store/well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    execControl.failWithEtimedoutForPaths = [wellKnownPath];
    const { resolveServiceCliInvocation } = await import("../cli-binary");

    const result = await resolveServiceCliInvocation({
      environment: ENVIRONMENT,
      override: null,
      allowSelfInvocation: false,
    });

    expect(result).toEqual({ command: wellKnownPath, args: [] });
    expect(mocks.cliLoggerWarnMock).not.toHaveBeenCalledWith(
      "staged CLI slot cannot be executed - registering the source binary instead",
      expect.anything(),
    );
  });

  // Keep the upgrade-stable slot if the source also refuses to launch.
  it("keeps the slot when NEITHER it nor the source can execute", async () => {
    const binaryPath = join(workHome, "system-binary");
    writeFileSync(binaryPath, "a binary that does not run either");
    const { writeCliManifest } = await import("../../manifest/cli-manifest");
    await writeCliManifest(ENVIRONMENT, {
      version: "1.0.0",
      installedAt: new Date().toISOString(),
      binaryPath,
      source: "apt",
      pendingUpgrade: null,
    });
    const { wellKnownCliBinaryPath } =
      await import("../../store/well-known-cli");
    const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
    execControl.refuseWithEaccesForPaths = [wellKnownPath, binaryPath];
    const { resolveServiceCliInvocation } = await import("../cli-binary");

    const result = await resolveServiceCliInvocation({
      environment: ENVIRONMENT,
      override: null,
      allowSelfInvocation: false,
    });

    expect(result).toEqual({ command: wellKnownPath, args: [] });
    expect(mocks.cliLoggerWarnMock).not.toHaveBeenCalled();
  });

  // The failed-staging fallback prefers an EXISTING slot over the real binary
  // path, because the slot is the one path that survives an upgrade. But
  // "existing" has to mean a regular file. A slot replaced by a DIRECTORY -
  // a botched install, or a hand-rolled `mkdir ~/.traycer/bin/traycer` - is
  // also exactly why staging failed in the first place, since the publish
  // `rename` cannot land on it. Preferring it would answer a staging failure
  // by registering something no supervisor can execute, on a path nothing
  // rewrites afterwards.
  //
  // No rename interception here: the directory makes the real publish fail on
  // its own, which is the point - this is the failure as it actually occurs.
  it.skipIf(process.platform === "win32")(
    "does not register the slot when staging fails because the slot path is a DIRECTORY",
    async () => {
      seaState.current = true;
      const { wellKnownCliBinaryPath } =
        await import("../../store/well-known-cli");
      const wellKnownPath = wellKnownCliBinaryPath(ENVIRONMENT);
      mkdirSync(wellKnownPath, { recursive: true });
      writeFileSync(join(wellKnownPath, "not-a-binary"), "occupied");
      const { resolveServiceCliInvocation } = await import("../cli-binary");

      const result = await resolveServiceCliInvocation({
        environment: ENVIRONMENT,
        override: null,
        allowSelfInvocation: false,
      });

      expect(result).toEqual({ command: process.execPath, args: [] });
      expect(result.command).not.toBe(wellKnownPath);
      // Log the version-scoped path so later launch failures can be traced.
      expect(mocks.cliLoggerWarnMock).toHaveBeenCalledWith(
        "service CLI registered against an unstaged binary path",
        expect.objectContaining({ wellKnownPath }),
      );
    },
  );
});
