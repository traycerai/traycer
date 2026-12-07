// @vitest-environment node
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

interface DesktopBundle {
  label: string;
  entry: string;
  output: string;
}

interface BundleConfig {
  desktopBundles: DesktopBundle[];
  buildDesktopBundle: (args: {
    entry: string;
    outfile: string;
    plugins: never[];
  }) => Promise<void>;
  writeMainEntry: (distDir: string) => void;
}

const require = createRequire(import.meta.url);
const config: unknown = require("../main-bundle-config.cjs");

function isBundleConfig(value: unknown): value is BundleConfig {
  return (
    typeof value === "object" &&
    value !== null &&
    "desktopBundles" in value &&
    Array.isArray(value.desktopBundles) &&
    "buildDesktopBundle" in value &&
    typeof value.buildDesktopBundle === "function" &&
    "writeMainEntry" in value &&
    typeof value.writeMainEntry === "function"
  );
}

if (!isBundleConfig(config)) {
  throw new Error("main-bundle-config.cjs has an unexpected export shape");
}
const { desktopBundles, buildDesktopBundle, writeMainEntry } = config;

const desktopRoot = join(__dirname, "..", "..");
const tempDir = mkdtempSync(join(tmpdir(), "main-bundle-config-"));

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function fixture(name: string, source: string): string {
  const entry = join(tempDir, `${name}-entry.js`);
  writeFileSync(entry, source, "utf8");
  return entry;
}

function packageMain(): string {
  const manifest: unknown = require("../../package.json");
  if (
    typeof manifest !== "object" ||
    manifest === null ||
    !("main" in manifest) ||
    typeof manifest.main !== "string"
  ) {
    throw new Error('the desktop package.json names no "main"');
  }
  return manifest.main;
}

function hasNonAscii(bytes: Uint8Array): boolean {
  return bytes.some((byte) => byte > 0x7f);
}

describe("desktop bundle build", () => {
  it.each(desktopBundles)(
    "writes the $label bundle as non-empty ASCII",
    async ({ entry, output }) => {
      const outfile = join(tempDir, output);

      await buildDesktopBundle({
        entry: join(desktopRoot, entry),
        outfile,
        plugins: [],
      });

      const bytes = readFileSync(outfile);
      expect(bytes.length).toBeGreaterThan(0);
      expect(hasNonAscii(bytes)).toBe(false);
    },
    120_000,
  );

  it("escapes a string and drops a comment holding non-ASCII, and Node loads the same value", async () => {
    const outfile = join(tempDir, "string.cjs");

    await buildDesktopBundle({
      entry: fixture(
        "string",
        '// a — comment\nmodule.exports = { title: "Loading…" };\n',
      ),
      outfile,
      plugins: [],
    });

    expect(hasNonAscii(readFileSync(outfile))).toBe(false);
    expect(require(outfile)).toEqual({ title: "Loading…" });
  });

  it("refuses a regex literal esbuild prints verbatim, naming the file, line, column and character", async () => {
    const outfile = join(tempDir, "regex.cjs");

    const build = buildDesktopBundle({
      entry: fixture("regex", "module.exports = /…/;\n"),
      outfile,
      plugins: [],
    });

    // The refused bundle stays on disk: the position comes from its bytes.
    await expect(build).rejects.toThrow();
    const bytes = readFileSync(outfile);
    const at = bytes.findIndex((byte) => byte > 0x7f);
    expect(at).toBeGreaterThanOrEqual(0);
    const before = bytes.subarray(0, at);
    const line = before.filter((byte) => byte === 0x0a).length + 1;
    const column = at - (before.lastIndexOf(0x0a) + 1) + 1;
    await expect(build).rejects.toThrow(
      new Error(
        `${outfile}:${line}:${column} holds U+2026; desktop bundles must be ASCII, because one character above U+00FF makes V8 keep a whole bundle as UTF-16. esbuild prints regular expression literals and tagged templates as written.`,
      ),
    );
  });

  it("writes the entry package.json names, and importing it runs the main bundle", () => {
    const appRoot = join(tempDir, "app");
    const mainDir = join(appRoot, "dist", "main");
    mkdirSync(mainDir, { recursive: true });
    writeFileSync(
      join(mainDir, "index.js"),
      'require("node:fs").writeFileSync(require("node:path").join(__dirname, "ran"), "main bundle");\n',
      "utf8",
    );

    writeMainEntry(join(appRoot, "dist"));
    const entry = pathToFileURL(join(appRoot, packageMain())).href;
    // A child Node, because Vitest evaluates an `import()` here itself:
    // Electron reaches its entry through Node's ESM loader.
    execFileSync(process.execPath, [
      "--input-type=module",
      "--eval",
      `await import(${JSON.stringify(entry)});`,
    ]);

    expect(readFileSync(join(mainDir, "ran"), "utf8")).toBe("main bundle");
  });
});
