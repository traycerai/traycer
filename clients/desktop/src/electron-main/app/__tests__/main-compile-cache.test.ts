// @vitest-environment node
import { spawnSync } from "node:child_process";
import { build } from "esbuild";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const MAIN_COMPILE_CACHE_DIR = "Main Compile Cache";

// Node's compile cache is process-wide and may already be on in the test
// worker (NODE_COMPILE_CACHE), so the module runs in a child process whose
// environment is built here, with `electron` replaced by a stand-in.

const DRIVER = [
  'const { enableCompileCache } = require("node:module");',
  'const { mkdirSync, writeFileSync } = require("node:fs");',
  'const path = require("node:path");',
  'const { flushMainCompileCache } = require("./flush.cjs");',
  "enableCompileCache(process.env.BOOT_TEST_WRITING_ROOT);",
  'const stale = path.join(process.env.BOOT_TEST_USER_DATA, "Main Compile Cache", "an-older-version");',
  "mkdirSync(stale, { recursive: true });",
  'writeFileSync(path.join(stale, "entry"), "old");',
  "flushMainCompileCache().catch((error) => {",
  "  console.error(error);",
  "  process.exitCode = 1;",
  "});",
  "",
].join("\n");

const ELECTRON_STAND_IN =
  "module.exports = { app: { getPath: () => process.env.BOOT_TEST_USER_DATA } };\n";

describe("flushMainCompileCache", () => {
  let base = "";
  let runs = 0;

  beforeAll(async () => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "main-compile-cache-")));
    mkdirSync(join(base, "node_modules", "electron"), { recursive: true });
    writeFileSync(
      join(base, "node_modules", "electron", "index.js"),
      ELECTRON_STAND_IN,
    );
    writeFileSync(join(base, "driver.cjs"), DRIVER);
    await build({
      entryPoints: [join(__dirname, "..", "main-compile-cache.ts")],
      outfile: join(base, "flush.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    });
  }, 30_000);

  afterAll(() => {
    rmSync(base, { recursive: true, force: true });
  });

  /** Runs the flush with Node writing its cache to `writingRoot`. */
  function run(writingRoot: (userData: string) => string): string {
    const userData = join(base, `user-data-${runs++}`);
    const result = spawnSync(process.execPath, [join(base, "driver.cjs")], {
      env: {
        PATH: process.env.PATH ?? "",
        BOOT_TEST_USER_DATA: userData,
        BOOT_TEST_WRITING_ROOT: writingRoot(userData),
      },
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    return join(userData, MAIN_COMPILE_CACHE_DIR);
  }

  it("removes the folders other versions left and keeps the current one", () => {
    const root = run((userData) => join(userData, MAIN_COMPILE_CACHE_DIR));

    expect(existsSync(join(root, "an-older-version"))).toBe(false);
    expect(readdirSync(root)).toHaveLength(1);
  });

  it("leaves the folders alone when the cache Node writes is not this identity's", () => {
    const root = run((userData) => join(userData, "elsewhere"));

    expect(existsSync(join(root, "an-older-version", "entry"))).toBe(true);
  });
});
