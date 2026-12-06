// @vitest-environment node
import { buildSync } from "esbuild";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

type BuildOptions = Parameters<typeof buildSync>[0];

const require = createRequire(import.meta.url);
const config: unknown = require("../main-bundle-config.cjs");

function isBundleConfig(value: unknown): value is {
  bundleOptions: BuildOptions;
  assertAsciiBundle: (file: string) => void;
} {
  return (
    typeof value === "object" &&
    value !== null &&
    "bundleOptions" in value &&
    typeof value.bundleOptions === "object" &&
    "assertAsciiBundle" in value &&
    typeof value.assertAsciiBundle === "function"
  );
}

if (!isBundleConfig(config)) {
  throw new Error("main-bundle-config.cjs has an unexpected export shape");
}
const { bundleOptions, assertAsciiBundle } = config;

const desktopRoot = join(__dirname, "..", "..");
const tempDir = mkdtempSync(join(tmpdir(), "main-bundle-config-"));

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function build(entry: string, name: string): string {
  const outfile = join(tempDir, `${name}.cjs`);
  buildSync({
    ...bundleOptions,
    absWorkingDir: desktopRoot,
    entryPoints: [entry],
    outfile,
    write: true,
  });
  return outfile;
}

function fixture(name: string, source: string): string {
  const entry = join(tempDir, `${name}-entry.js`);
  writeFileSync(entry, source, "utf8");
  return entry;
}

describe("main bundle config", () => {
  it("writes the real main entry as pure ASCII", () => {
    const outfile = build(
      join(desktopRoot, "src", "electron-main", "main-process.ts"),
      "main",
    );
    const bytes = readFileSync(outfile);
    expect(bytes.length).toBeGreaterThan(0);
    expect(bytes.findIndex((byte) => byte > 0x7f)).toBe(-1);
  });

  it("escapes a string and drops a comment holding non-ASCII, and Node loads the same value", () => {
    const entry = fixture(
      "string",
      '// a — comment\nmodule.exports = { title: "Loading…" };\n',
    );
    const outfile = build(entry, "string");
    const bytes = readFileSync(outfile);
    expect(bytes.findIndex((byte) => byte > 0x7f)).toBe(-1);
    expect(require(outfile)).toEqual({ title: "Loading…" });
  });

  it("names the file, line, column and character of a regex literal esbuild prints verbatim", () => {
    const entry = fixture("regex", "module.exports = /…/;\n");
    const outfile = build(entry, "regex");
    const bytes = readFileSync(outfile);
    const at = bytes.findIndex((byte) => byte > 0x7f);
    expect(at).toBeGreaterThanOrEqual(0);
    const before = bytes.subarray(0, at);
    const line = before.filter((byte) => byte === 0x0a).length + 1;
    const column = at - (before.lastIndexOf(0x0a) + 1) + 1;
    expect(() => assertAsciiBundle(outfile)).toThrow(
      `${outfile}:${line}:${column} holds U+2026, which makes V8 keep the whole bundle as UTF-16. Write it as an escape in the source.`,
    );
  });
});
