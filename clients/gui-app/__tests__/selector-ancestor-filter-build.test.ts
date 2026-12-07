// @vitest-environment node
/**
 * `selectorAncestorFilter` is unit-tested on CSS text, which cannot see where
 * it sits among Vite's own plugins. A plugin ordered `enforce: "post"` gets the
 * stylesheet only after Vite has turned it into a JavaScript module, rewrites
 * nothing in it, and (once it reads that module as CSS) drops the app's
 * stylesheet altogether. This test drives a real Vite build through Tailwind
 * and the plugin, listed in the order the app's configs list them, and reads
 * the stylesheet that comes out.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { build, type Plugin } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { selectorAncestorFilter } from "../vite/selector-ancestor-filter";

/**
 * Tailwind scans every file of the project, this one included, so a class
 * written out here would become a rule in the app's own stylesheet. The app
 * ships `space-y-1` and `*:shrink-0`; this one it does not, so it is assembled.
 */
const FOCUS_DESCENDANT_UTILITY = [
  "focus",
  "**",
  ["text", "red", "500"].join("-"),
].join(":");
const FOCUS_DESCENDANT_CLASS = `.${FOCUS_DESCENDANT_UTILITY.replace(/[:*]/g, "\\$&")}`;

const INDEX_HTML = [
  "<!doctype html>",
  "<html>",
  "  <body>",
  `    <div class="space-y-1 ${FOCUS_DESCENDANT_UTILITY}">`,
  '      <span class="*:shrink-0">a</span>',
  "      <span>b</span>",
  "    </div>",
  '    <script type="module" src="/main.js"></script>',
  "  </body>",
  "</html>",
  "",
].join("\n");

const STYLE_CSS = [
  '@import "tailwindcss";',
  '@source "./index.html";',
  "",
  // A rule written by hand in the shape typography uses.
  ".prose { & :where(ul ul, ol ol) { margin: 0 } }",
  "",
].join("\n");

/** How Tailwind writes the three utilities the markup uses, whole-wrapped. */
const WRAPPED_FORMS = [
  ":where(.space-y-1 > :not(:last-child))",
  ":is(.\\*\\:shrink-0 > *)",
  `:is(${FOCUS_DESCENDANT_CLASS}:focus *)`,
] as const;

/** The same three, spread over their compounds. */
const SPREAD_FORMS = [
  ":where(.space-y-1) > :where(:not(:last-child))",
  ".\\*\\:shrink-0 > *",
  `${FOCUS_DESCENDANT_CLASS}:focus *`,
] as const;

let fixtureDir: string | null = null;
let withPlugin: string | null = null;
let withoutPlugin: string | null = null;
let minifiedWithPlugin: string | null = null;
let minifiedWithoutPlugin: string | null = null;

/** Where this test's fixtures go: inside the package, so `tailwindcss` resolves. */
const FIXTURE_PARENT = resolve(import.meta.dirname, "../node_modules/.cache");

async function buildCss(
  root: string,
  outDir: string,
  plugins: Plugin[],
  minify: boolean,
): Promise<string> {
  await build({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: [tailwindcss(), ...plugins],
    build: { outDir, emptyOutDir: true, minify },
  });
  const assets = join(outDir, "assets");
  const css = readdirSync(assets).filter((name) => name.endsWith(".css"));
  if (css.length !== 1) {
    throw new Error(`expected one emitted stylesheet, found ${css.length}`);
  }
  return readFileSync(join(assets, css[0] ?? ""), "utf8");
}

/**
 * Every innermost `{...}` block of the sheet, in order: the declarations, with
 * their vendor prefixes, spacing and comments. Selector preludes and the
 * at-rules around them are outside every one of them.
 */
function declarationBlocks(css: string): string[] {
  return Array.from(css.matchAll(/\{([^{}]*)\}/g), (match) => match[1]);
}

beforeAll(async () => {
  mkdirSync(FIXTURE_PARENT, { recursive: true });
  const dir = mkdtempSync(join(FIXTURE_PARENT, "selector-filter-build-"));
  fixtureDir = dir;
  writeFileSync(join(dir, "index.html"), INDEX_HTML);
  writeFileSync(join(dir, "main.js"), 'import "./style.css";\n');
  writeFileSync(join(dir, "style.css"), STYLE_CSS);
  const plugin = (): Plugin[] => [selectorAncestorFilter()];
  withPlugin = await buildCss(dir, join(dir, "dist-with"), plugin(), false);
  withoutPlugin = await buildCss(dir, join(dir, "dist-without"), [], false);
  minifiedWithPlugin = await buildCss(
    dir,
    join(dir, "dist-min"),
    plugin(),
    true,
  );
  minifiedWithoutPlugin = await buildCss(
    dir,
    join(dir, "dist-min-base"),
    [],
    true,
  );
}, 60_000);

afterAll(() => {
  if (fixtureDir !== null) rmSync(fixtureDir, { recursive: true, force: true });
});

function builtCss(): { readonly with: string; readonly without: string } {
  if (withPlugin === null || withoutPlugin === null) {
    throw new Error("the fixture builds have not run");
  }
  return { with: withPlugin, without: withoutPlugin };
}

function minifiedCss(): { readonly with: string; readonly without: string } {
  if (minifiedWithPlugin === null || minifiedWithoutPlugin === null) {
    throw new Error("the minified fixture builds have not run");
  }
  return { with: minifiedWithPlugin, without: minifiedWithoutPlugin };
}

/** How the packaged (minified) sheet writes the three, whole-wrapped. */
const MINIFIED_WRAPPED_FORMS = [
  ":where(.space-y-1>:not(:last-child))",
  ":is(.\\*\\:shrink-0>*)",
  `:is(${FOCUS_DESCENDANT_CLASS}:focus *)`,
] as const;

/** And spread. */
const MINIFIED_SPREAD_FORMS = [
  ":where(.space-y-1)>:where(:not(:last-child))",
  ".\\*\\:shrink-0>*",
  `${FOCUS_DESCENDANT_CLASS}:focus *`,
] as const;

describe("selectorAncestorFilter (real Vite build, after tailwindcss())", () => {
  it("emits the utilities as the three whole-wrapped forms without the plugin", () => {
    // The control: the fixture really produces what the plugin rewrites.
    const css = builtCss().without;
    for (const form of WRAPPED_FORMS) expect(css).toContain(form);
  });

  it("emits their spread selectors and none of the whole-wrapped forms", () => {
    const css = builtCss().with;
    for (const form of WRAPPED_FORMS) expect(css).not.toContain(form);
    for (const form of SPREAD_FORMS) expect(css).toContain(form);
    // The hand-written typography list, split into one selector per argument.
    expect(css).toContain(".prose :where(ul ul), .prose :where(ol ol)");
  });

  it("keeps the stylesheet otherwise intact: every declaration block as written", () => {
    const { with: spread, without } = builtCss();
    // Without the plugin's ordering right, the stylesheet is empty or absent.
    const blocks = declarationBlocks(without);
    expect(blocks.length).toBeGreaterThan(50);
    expect(declarationBlocks(spread)).toEqual(blocks);
  });

  it("ships the spread selectors in the minified, packaged sheet", () => {
    const css = minifiedCss().with;
    for (const form of MINIFIED_WRAPPED_FORMS) expect(css).not.toContain(form);
    for (const form of MINIFIED_SPREAD_FORMS) expect(css).toContain(form);
    expect(css).toContain(".prose :where(ul ul),.prose :where(ol ol)");
  });

  it("changes nothing else in the minified sheet: its declaration blocks are the minifier's own", () => {
    const { with: spread, without } = minifiedCss();
    const blocks = declarationBlocks(without);
    expect(blocks.length).toBeGreaterThan(50);
    expect(declarationBlocks(spread)).toEqual(blocks);
  });
});
