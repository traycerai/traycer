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

interface BundleContents {
  inputs: Record<
    string,
    { imports: { path: string; kind: string; external?: boolean }[] }
  >;
}

interface BundleConfig {
  desktopBundles: DesktopBundle[];
  buildDesktopBundle: (args: {
    entry: string;
    outfile: string;
    plugins: never[];
  }) => Promise<BundleContents>;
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
 * What `entry` runs as it loads: every file its imports reach, leaving out
 * those reached only through an `import()`.
 */
function filesRunAtStart(contents: BundleContents, entry: string): string[] {
  const reached = new Set([entry]);
  for (const file of reached) {
    for (const { path, kind, external } of contents.inputs[file].imports) {
      if (external !== true && kind !== "dynamic-import") reached.add(path);
    }
  }
  return [...reached];
}

function loopCondition(node: ts.Node): ts.Expression | undefined {
  if (ts.isForStatement(node)) return node.condition;
  if (ts.isWhileStatement(node) || ts.isDoStatement(node)) {
    return node.expression;
  }
  return undefined;
}

/** Reads literals as numbers, because esbuild prints 10,000 as `1e4`. */
function namesThousandOrMore(node: ts.Node): boolean {
  if (ts.isNumericLiteral(node)) return Number(node.text) >= 1000;
  return ts.forEachChild(node, namesThousandOrMore) === true;
}

/**
 * The loops whose condition names a thousand or more and that run in the
 * bundle's start code itself, outside every function. V8 answers one by
 * compiling the whole start function to machine code, which it then keeps.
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
    const condition = loopCondition(node);
    if (condition !== undefined && namesThousandOrMore(condition)) {
      found.push(source.slice(node.pos, node.pos + 80));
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

  it("starts main without the host's whole contract, the session with another computer or zod's other languages", async () => {
    const entry = "src/electron-main/main-process.ts";
    const contents = await buildDesktopBundle({
      entry: join(desktopRoot, entry),
      outfile: join(tempDir, "main-at-start.cjs"),
      plugins: [],
    });

    const atStart = filesRunAtStart(contents, entry);

    // What main does need of each: the walk has gone through them.
    expect(atStart).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/protocol\/src\/host\/desktop-main-streams\.ts$/),
        expect.stringMatching(/host-transport\/ws-stream-client\.ts$/),
        expect.stringMatching(/zod\/v4\/locales\/en\.js$/),
      ]),
    );
    expect(
      atStart.filter((file) =>
        /protocol\/src\/host\/(registry|agent\/gui\/subscribe)\.ts$|host-transport\/remote\/(index|remote-session|session)\.ts$|zod\/v4\/locales\/(?!en\.js|index\.js)/.test(
          file,
        ),
      ),
    ).toEqual([]);
  }, 120_000);

  it("refuses a bundle that names one of zod's other languages", async () => {
    const outfile = join(tempDir, "language.cjs");
    const german = createRequire(
      join(desktopRoot, "../../protocol/package.json"),
    ).resolve("zod/v4/locales/de.js");

    const build = buildDesktopBundle({
      entry: fixture(
        "language",
        `module.exports = require(${JSON.stringify(german)});\n`,
      ),
      outfile,
      plugins: [],
    });

    await expect(build).rejects.toThrow(/holds 1 of zod's languages/);
  });

  it("finds every kind of long loop in start code as esbuild prints it, and none in a function", async () => {
    const outfile = join(tempDir, "loops.cjs");

    await buildDesktopBundle({
      entry: fixture(
        "loops",
        `let i = 0;
for (; i < 10000; i++);
while (i < 32768) i++;
do i++; while (i < 65536);
for (let k = 0; k < 256; k++) i++;
export const later = () => { for (; i < 10000; i++); };
`,
      ),
      outfile,
      plugins: [],
    });

    const source = readFileSync(outfile, "latin1");
    expect(source).toContain("i<1e4");
    expect(longStartLoops(source).map((loop) => loop.trim())).toEqual([
      expect.stringMatching(/^for\(;i<1e4;/),
      expect.stringMatching(/^while\(i<32768\)/),
      expect.stringMatching(/^do /),
    ]);
  });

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
