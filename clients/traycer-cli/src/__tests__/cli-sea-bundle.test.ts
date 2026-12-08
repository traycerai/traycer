// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

interface BundleArgs {
  entry: string;
  outfile: string;
  cliVersion: string;
  defines: Record<string, string>;
  sourcemap: boolean;
  plugins: never[];
}

const require = createRequire(import.meta.url);
const config: unknown = require("../../scripts/cli-sea-bundle.cjs");

function isBundleConfig(
  value: unknown,
): value is { bundleCliSource: (args: BundleArgs) => Promise<void> } {
  return (
    typeof value === "object" &&
    value !== null &&
    "bundleCliSource" in value &&
    typeof value.bundleCliSource === "function"
  );
}

if (!isBundleConfig(config)) {
  throw new Error("cli-sea-bundle.cjs has an unexpected export shape");
}
const { bundleCliSource } = config;

const tempDir = mkdtempSync(join(tmpdir(), "cli-sea-bundle-"));

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

const CLI_VERSION = "9.9.9-test";
const SHIM = `"use strict";process.env.TRAYCER_CLI_VERSION="${CLI_VERSION}";\n`;

async function bundle(entry: string, name: string): Promise<string> {
  const outfile = join(tempDir, `${name}.cjs`);
  await bundleCliSource({
    entry,
    outfile,
    cliVersion: CLI_VERSION,
    defines: {},
    sourcemap: false,
    plugins: [],
  });
  return outfile;
}

function fixture(name: string, source: string): string {
  const entry = join(tempDir, `${name}-entry.js`);
  writeFileSync(entry, source, "utf8");
  return entry;
}

function firstAboveLatin1(text: string): number {
  return [...text].findIndex((char) => char.charCodeAt(0) > 0xff);
}

describe("CLI SEA bundle", () => {
  it("writes the real CLI entry as one-byte source and reports the baked version", async () => {
    const outfile = await bundle(join(__dirname, "..", "index.ts"), "cli");

    const source = readFileSync(outfile, "utf8");
    expect(source.startsWith(SHIM)).toBe(true);
    expect(firstAboveLatin1(source)).toBe(-1);

    const version = execFileSync(
      process.execPath,
      [
        "-e",
        "process.stdout.write(require(process.argv[1]).buildProgram().version())",
        outfile,
      ],
      {
        encoding: "utf8",
        env: { ...process.env, TRAYCER_CLI_VERSION: "0.0.0-local" },
        timeout: 10_000,
      },
    );
    expect(version).toBe(CLI_VERSION);
  }, 180_000);

  it("drops the hashbang and a non-ASCII comment, escapes the strings, and Node loads the same values", async () => {
    // The regex spells its range as escapes: esbuild prints a regex as written.
    const outfile = await bundle(
      fixture(
        "values",
        [
          "#!/usr/bin/env node",
          "// a — comment",
          'module.exports = { title: "Loading…", quote: /[\'\\u2018-\\u201B]/g.test("\\u2019") };',
          "",
        ].join("\n"),
      ),
      "values",
    );

    const source = readFileSync(outfile, "utf8");
    expect(source.startsWith(SHIM)).toBe(true);
    expect(source).not.toContain("#!");
    expect(firstAboveLatin1(source)).toBe(-1);
    expect(require(outfile)).toEqual({ title: "Loading…", quote: true });
  });

  it("refuses a regex literal esbuild prints verbatim, naming the file, line, column and character", async () => {
    const outfile = join(tempDir, "regex.cjs");

    const build = bundleCliSource({
      entry: fixture("regex", "module.exports = /…/;\n"),
      outfile,
      cliVersion: CLI_VERSION,
      defines: {},
      sourcemap: false,
      plugins: [],
    });

    // esbuild wrote the bundle before the refusal; the shim line goes in front
    // of it, so the position is read from the bundled bytes behind that line.
    await expect(build).rejects.toThrow();
    const full = SHIM + readFileSync(outfile, "utf8");
    const at = full.search(/[^\u0000-ÿ]/);
    expect(at).toBeGreaterThanOrEqual(0);
    const before = full.slice(0, at);
    const line = before.split("\n").length;
    const column = at - before.lastIndexOf("\n");
    await expect(build).rejects.toThrow(
      new Error(
        `${outfile}:${line}:${column} holds U+2026, above U+00FF, which makes V8 keep the whole CLI bundle as UTF-16. esbuild prints regular expression literals and tagged templates as written.`,
      ),
    );
  });
});
