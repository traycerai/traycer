// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire, SourceMap } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileFunction } from "node:vm";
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
const SHIM = `"use strict";process.env.TRAYCER_CLI_VERSION="${CLI_VERSION}";`;

async function bundle(
  entry: string,
  name: string,
  sourcemap: boolean,
): Promise<string> {
  const outfile = join(tempDir, `${name}.cjs`);
  await bundleCliSource({
    entry,
    outfile,
    cliVersion: CLI_VERSION,
    defines: {},
    sourcemap,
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
  it("writes the real CLI entry as one-byte source behind the version shim", async () => {
    const outfile = await bundle(
      join(__dirname, "..", "index.ts"),
      "cli",
      false,
    );

    const source = readFileSync(outfile, "utf8");
    expect(source.startsWith(`${SHIM}\n`)).toBe(true);
    expect(firstAboveLatin1(source)).toBe(-1);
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
      false,
    );

    const source = readFileSync(outfile, "utf8");
    expect(source.startsWith(`${SHIM}\n`)).toBe(true);
    expect(source).not.toContain("#!");
    expect(firstAboveLatin1(source)).toBe(-1);
    expect(require(outfile)).toEqual({ title: "Loading…", quote: true });
  });

  it("keeps a late import of a built-in module working in text the executable's loader compiles", async () => {
    const outfile = await bundle(
      fixture(
        "late",
        'module.exports = import("node:path").then((path) => path.basename("/a/b"));',
      ),
      "late",
      false,
    );
    const module: { exports: unknown } = { exports: null };

    compileFunction(readFileSync(outfile, "utf8"), ["module", "require"])(
      module,
      require,
    );

    await expect(module.exports).resolves.toBe("b");
  });

  it.each([
    ["with a hashbang", "#!/usr/bin/env node\n"],
    ["without one, as the release plugin's wrapper has none", ""],
  ])(
    "leaves every line where the source map has it: %s",
    async (_name, hashbang) => {
      const outfile = await bundle(
        fixture(
          "mapped",
          `${hashbang}module.exports = () => {\n  const text = \`a\nb\`;\n  throw new Error(text);\n};\n`,
        ),
        "mapped",
        true,
      );

      const before = readFileSync(outfile, "utf8").split("throw new Error")[0];
      const line = before.split("\n").length;
      const column = before.length - before.lastIndexOf("\n");
      const map = new SourceMap(
        JSON.parse(readFileSync(`${outfile}.map`, "utf8")),
      );
      expect(map.findOrigin(line, column)).toMatchObject({
        fileName: expect.stringContaining("mapped-entry.js"),
        lineNumber: hashbang === "" ? 4 : 5,
      });
    },
  );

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

    // esbuild wrote the bundle before the refusal; the shim goes in front of
    // it, so the position is read from the bundled bytes behind the shim.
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
