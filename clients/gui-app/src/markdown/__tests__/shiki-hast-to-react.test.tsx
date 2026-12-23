import type { ReactNode } from "react";
import { cleanup, render } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { hastToHtml, type ThemeRegistration } from "shiki/core";
import type { Root } from "hast";
import { bundledThemes, type BundledTheme } from "shiki/themes";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { trustedMarkupToReactNodes } from "@/lib/trusted-markup";
import {
  getOrCreateHighlighter,
  type CuratedHighlighter,
  type ShikiThemeId,
} from "@/markdown/shiki-highlighter";
import { TraycerMarkdown } from "@/markdown/traycer-markdown";
import { drawShikiTree } from "@/markdown/test-support/draw-shiki-tree";
import { waitForHighlighterReady } from "@/markdown/test-support/wait-for-highlighter-ready";

/** Every built-in theme a preset can pick; a new id fails to compile here. */
const BUILT_IN_THEMES: Record<
  ShikiThemeId,
  (typeof bundledThemes)[BundledTheme]
> = {
  "github-dark": bundledThemes["github-dark"],
  "github-light-default": bundledThemes["github-light-default"],
  dracula: bundledThemes["dracula"],
  "dracula-soft": bundledThemes["dracula-soft"],
  "catppuccin-mocha": bundledThemes["catppuccin-mocha"],
  "catppuccin-latte": bundledThemes["catppuccin-latte"],
  nord: bundledThemes["nord"],
  "tokyo-night": bundledThemes["tokyo-night"],
  "gruvbox-dark-medium": bundledThemes["gruvbox-dark-medium"],
  "gruvbox-light-medium": bundledThemes["gruvbox-light-medium"],
  "everforest-dark": bundledThemes["everforest-dark"],
  "everforest-light": bundledThemes["everforest-light"],
  "ayu-dark": bundledThemes["ayu-dark"],
  "min-light": bundledThemes["min-light"],
};

const CUSTOM_THEME_NAME = "p12-custom";

/** A syntax theme a person brings: every font style, and a raw background. */
const CUSTOM_THEME: ThemeRegistration = {
  name: CUSTOM_THEME_NAME,
  type: "dark",
  colors: {
    "editor.background": "#101010",
    "editor.foreground": "#eeeeee",
  },
  tokenColors: [
    {
      scope: ["comment"],
      settings: {
        foreground: "#999999",
        fontStyle: "italic underline strikethrough",
      },
    },
    {
      scope: ["keyword"],
      settings: { foreground: "#ff5555", fontStyle: "bold" },
    },
    { scope: ["string"], settings: { foreground: "#55ff55" } },
  ],
};

/** Constructs most grammars give scopes to, plus what HTML escapes. */
const SAMPLE = [
  "#!/usr/bin/env node",
  "// line comment <b>&amp;</b> \"quoted\" 'single'",
  "/* block",
  "   comment */",
  "# hash comment",
  "-- sql comment",
  "<div class=\"x\" data-y='z'>&lt;tag&gt; & text</div>",
  "function add(a: number, b = 2) { return a + b * 0x1F; }",
  'def greet(name): return f"hi {name}"',
  'SELECT id, "name" FROM users WHERE id > 10;',
  "key: value",
  "[section]",
  "\ttabbed\tline \\ backslash",
  "中文 émoji 🙂 nbsp here",
  "const tpl = `x ${1 + 2} y`;",
  "",
].join("\n");

/** The neutral presets' pair, and a person's own theme. */
const DEFAULT_THEMES: readonly string[] = [
  "github-light-default",
  "github-dark",
  CUSTOM_THEME_NAME,
];

/** Where a theme's italic, bold and underline scopes turn up most. */
const COMMON_GRAMMARS = [
  "typescript",
  "python",
  "html",
  "css",
  "markdown",
  "diff",
  "json",
  "yaml",
];

/*
 * Both paths draw one tree: Shiki can tokenize a grammar's first call
 * differently from later ones (cpp's first line does), and what these tests
 * compare is the drawing, not the tokenizing.
 */
let core: CuratedHighlighter;

beforeAll(async () => {
  core = await getOrCreateHighlighter();
  for (const lang of core.supportedLanguages) {
    expect(core.ensureLanguage(lang), `curated grammar ${lang}`).toBe(true);
  }
  await core.loadTheme(...Object.values(BUILT_IN_THEMES).map((load) => load()));
  await core.loadTheme(CUSTOM_THEME);
});

afterEach(() => {
  cleanup();
});

function drawn(node: ReactNode): HTMLElement {
  return render(<>{node}</>).container;
}

/** One name per loaded grammar (the curated set and the grammars they embed). */
function loadedGrammars(): string[] {
  const names = new Set<string>();
  for (const loaded of core.getLoadedLanguages()) {
    names.add(core.getLanguage(loaded).name);
  }
  return [...names].sort();
}

function oracleTree(code: string, lang: string, theme: string): Root {
  expect(core.ensureLanguage(lang), `oracle grammar ${lang}`).toBe(true);
  return core.codeToHast(code, { lang, theme });
}

describe("Shiki's tree drawn as React", () => {
  it("draws the DOM the sanitized HTML path drew, for every grammar, counting its spans", () => {
    for (const theme of DEFAULT_THEMES) {
      for (const lang of loadedGrammars()) {
        const tree = oracleTree(SAMPLE, lang, theme);
        const sanitized = drawn(
          trustedMarkupToReactNodes(hastToHtml(tree), "html"),
        );
        const { node, spans } = drawShikiTree(tree);
        const direct = drawn(node);
        expect(direct.innerHTML, `${lang} in ${theme}`).toBe(
          sanitized.innerHTML,
        );
        expect(spans).toBe(direct.querySelectorAll("span").length);
        cleanup();
      }
    }
  });

  it("builds the elements the sanitized HTML path built, for every other theme", () => {
    const themes = Object.keys(BUILT_IN_THEMES).filter(
      (theme) => !DEFAULT_THEMES.includes(theme),
    );
    for (const theme of themes) {
      for (const lang of COMMON_GRAMMARS) {
        const tree = oracleTree(SAMPLE, lang, theme);
        const sanitized = renderToStaticMarkup(
          <>{trustedMarkupToReactNodes(hastToHtml(tree), "html")}</>,
        );
        const direct = renderToStaticMarkup(<>{drawShikiTree(tree).node}</>);
        expect(direct, `${lang} in ${theme}`).toBe(sanitized);
      }
    }
  });

  it("keeps a theme's raw background to the colour Shiki means by it", async () => {
    const injectedName = "p12-injected";
    // Fresh objects throughout: loading a theme makes Shiki write a global
    // setting into its `tokenColors`, which would answer the background
    // before the raw `editor.background` is read.
    const injected: ThemeRegistration = {
      name: injectedName,
      type: "dark",
      colors: {
        "editor.background": "#101010; position: fixed",
        "editor.foreground": "#eeeeee",
      },
      tokenColors: [
        { scope: ["comment"], settings: { foreground: "#999999" } },
      ],
    };
    await core.loadTheme(injected);

    const tree = oracleTree("// note\n", "typescript", injectedName);
    const treePre = tree.children[0];
    expect(
      treePre.type === "element" ? String(treePre.properties.style) : null,
    ).toContain("position");
    const { node } = drawShikiTree(tree);
    const pre = drawn(node).querySelector("pre");

    expect(pre?.style.backgroundColor).not.toBe("");
    expect(pre?.style.position).toBe("");
  });
});

describe("a fence from chat", () => {
  it("reaches the highlighter with no carriage return or NUL, which only the HTML parser normalized", async () => {
    await waitForHighlighterReady();
    const { container } = render(
      <TraycerMarkdown
        className={null}
        proseSize="normal"
        components={null}
        remarkPlugins={null}
        rehypePlugins={null}
        quotable={false}
        isStreaming={false}
      >
        {"```ts\r\nconst a = 1;\r\nconst b\u0000 = 2;\rconst c = 3;\r\n```\r\n"}
      </TraycerMarkdown>,
    );
    const code = container.querySelector("pre.shiki code");

    const text = code?.textContent ?? null;
    expect(text).not.toBe(null);
    expect(text?.includes("\r")).toBe(false);
    expect(text?.includes("\u0000")).toBe(false);
  });
});
