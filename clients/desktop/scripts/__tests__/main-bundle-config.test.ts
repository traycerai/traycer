// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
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
    typeof value.buildDesktopBundle === "function"
  );
}

if (!isBundleConfig(config)) {
  throw new Error("main-bundle-config.cjs has an unexpected export shape");
}
const { desktopBundles, buildDesktopBundle } = config;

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

function hasNonAscii(bytes: Uint8Array): boolean {
  return bytes.some((byte) => byte > 0x7f);
}

/**
 * The loops of a thousand rounds or more that run in the bundle's start code
 * itself, outside every function. V8 answers one by compiling the whole start
 * function to machine code, which it then keeps.
 */
function longStartLoops(source: string): string[] {
  const file = ts.createSourceFile(
    "bundle.js",
    source,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.JS,
  );
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isForStatement(node) && node.condition !== undefined) {
      const condition = source.slice(node.condition.pos, node.condition.end);
      const bounds = condition.match(/\d+/g) ?? [];
      if (bounds.some((bound) => Number(bound) >= 1000)) {
        found.push(source.slice(node.pos, node.pos + 80));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe("desktop bundle build", () => {
  it.each(desktopBundles)(
    "writes the $label bundle as non-empty ASCII, with no long loop in its start code",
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
      expect(longStartLoops(bytes.toString("latin1"))).toEqual([]);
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
});
