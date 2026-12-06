// @vitest-environment node
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DESKTOP_APP_NAME } from "../../src/config";

interface DesktopBundle {
  label: string;
  entry: string;
  output: string;
}

const require = createRequire(import.meta.url);
const config: unknown = require("../main-bundle-config.cjs");

function isBundleConfig(value: unknown): value is {
  desktopBundles: DesktopBundle[];
  buildDesktopBundle: (args: {
    entry: string;
    outfile: string;
    plugins: never[];
  }) => Promise<void>;
} {
  return (
    typeof value === "object" &&
    value !== null &&
    "desktopBundles" in value &&
    Array.isArray(value.desktopBundles) &&
    "buildDesktopBundle" in value &&
    typeof value.buildDesktopBundle === "function"
  );
}

if (!isBundleConfig(config)) {
  throw new Error("main-bundle-config.cjs has an unexpected export shape");
}
const { desktopBundles, buildDesktopBundle } = config;
const bootBundle = desktopBundles.find(
  (bundle) => bundle.label === "electron-main-boot",
);
if (bootBundle === undefined) {
  throw new Error("desktopBundles has no electron-main-boot bundle");
}

const desktopRoot = join(__dirname, "..", "..");

const MAIN_FIXTURE = [
  'const { writeFileSync } = require("node:fs");',
  "writeFileSync(",
  "  process.env.BOOT_TEST_RESULT,",
  "  JSON.stringify({",
  '    cacheDir: require("node:module").getCompileCacheDir() ?? null,',
  "  }),",
  ");",
  "",
].join("\n");

// An `app` that keeps a path map, honours `setPath` and records every call.
const ELECTRON_STAND_IN = [
  'const { appendFileSync } = require("node:fs");',
  'const path = require("node:path");',
  "const root = process.env.BOOT_TEST_ROOT;",
  "const paths = {",
  '  appData: path.join(root, "appData"),',
  '  userData: path.join(root, "default-userData"),',
  "};",
  "const record = (call) => appendFileSync(process.env.BOOT_TEST_CALLS, call + '\\n');",
  "module.exports = {",
  "  app: {",
  "    setName(name) {",
  '      record("setName:" + name);',
  "    },",
  "    setPath(name, value) {",
  '      record("setPath:" + name);',
  "      paths[name] = value;",
  "    },",
  "    getPath(name) {",
  '      record("getPath:" + name);',
  "      return paths[name];",
  "    },",
  "  },",
  "};",
  "",
].join("\n");

interface BootRun {
  readonly cacheDir: string | null;
  readonly calls: string[];
  readonly runRoot: string;
}

describe("the boot entry", () => {
  let root = "";
  let distMain = "";
  let runs = 0;

  beforeAll(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "main-boot-")));
    distMain = join(root, "dist", "main");
    mkdirSync(join(distMain, "node_modules", "electron"), { recursive: true });
    await buildDesktopBundle({
      entry: join(desktopRoot, bootBundle.entry),
      outfile: join(root, "dist", bootBundle.output),
      plugins: [],
    });
    writeFileSync(join(distMain, "main.js"), MAIN_FIXTURE);
    writeFileSync(
      join(distMain, "node_modules", "electron", "index.js"),
      ELECTRON_STAND_IN,
    );
  }, 60_000);

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /** Runs the built boot entry in a fresh Node process with a built env. */
  function boot(extraEnv: Record<string, string>): BootRun {
    const runRoot = join(root, `run-${runs++}`);
    mkdirSync(runRoot);
    const result = join(runRoot, "result.json");
    const calls = join(runRoot, "calls.txt");
    writeFileSync(calls, "");
    const run = spawnSync(process.execPath, [join(distMain, "index.js")], {
      env: {
        PATH: process.env.PATH ?? "",
        BOOT_TEST_ROOT: runRoot,
        BOOT_TEST_RESULT: result,
        BOOT_TEST_CALLS: calls,
        ...extraEnv,
      },
      encoding: "utf8",
    });
    expect(run.status, run.stderr).toBe(0);
    const written: { cacheDir: string | null } = JSON.parse(
      readFileSync(result, "utf8"),
    );
    return {
      cacheDir: written.cacheDir,
      calls: readFileSync(calls, "utf8").split("\n").filter(Boolean),
      runRoot,
    };
  }

  function filesUnder(dir: string): string[] {
    return readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name));
  }

  function expectCachedUnder(booted: BootRun, userData: string): void {
    const cacheRoot = join(userData, "Main Compile Cache");
    // main.js ran: it is what wrote the cache directory it saw.
    expect(booted.cacheDir?.startsWith(cacheRoot)).toBe(true);
    expect(filesUnder(cacheRoot).length).toBeGreaterThan(0);
  }

  it("names the app before it resolves the default userData folder", () => {
    const booted = boot({});

    expectCachedUnder(booted, join(booted.runRoot, "default-userData"));
    expect(booted.calls[0]).toMatch(/^setName:/);
    expect(booted.calls.indexOf("getPath:userData")).toBeGreaterThan(0);
  });

  it("caches in the dev slot's own userData folder", () => {
    const booted = boot({
      DEV_DESKTOP_SLOT: "Boot Test",
      TRAYCER_DESKTOP_DEV_DISPLAY_NAME: "Traycer Boot Test",
    });

    expectCachedUnder(
      booted,
      join(booted.runRoot, "appData", `${DESKTOP_APP_NAME}-boot-test`),
    );
    expect(booted.calls[0]).toBe("setName:Traycer Boot Test");
  });

  it("caches in the resolution test directory", () => {
    const testDir = join(root, "resolution-test-user-data");
    mkdirSync(testDir);

    const booted = boot({ TRAYCER_RESOLUTION_TEST_USER_DATA_DIR: testDir });

    expectCachedUnder(booted, testDir);
  });
});
