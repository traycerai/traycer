import { waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createHighlighterCore, hastToHtml } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import * as shikiHighlighter from "@/markdown/shiki-highlighter";
import {
  getOrCreateHighlighter,
  highlightCode,
  MAX_HIGHLIGHT_CHARS,
  resolveActiveShikiTheme,
} from "@/markdown/shiki-highlighter";
import { waitForHighlighterReady } from "@/markdown/test-support/wait-for-highlighter-ready";
import {
  createCodeBlockHighlighter,
  resetTraycerStreamingHighlighterForTests,
} from "@/markdown/traycer-streaming-highlighter";

// The real curated-core highlighter doubles as a smoke test of the
// `shiki/core` + explicit-grammar setup (no full-bundle registry).
beforeAll(async () => {
  await getOrCreateHighlighter();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// Shiki's `tokenizeTimeLimit` of 0 means "no limit" (installed
// @shikijs/vscode-textmate checks elapsed time only when the limit is non-zero).
const COMPLETE_TOKENIZATION = 0;

describe("curated core highlighter (smoke)", () => {
  it("registers curated grammars without compiling them, then compiles requested aliases synchronously", async () => {
    const core = await getOrCreateHighlighter();
    const themes = core.getLoadedThemes();
    expect(themes).toHaveLength(2);
    expect(themes).toContain("github-dark");
    expect(themes).toContain("github-light-default");

    expect(core.getLoadedLanguages()).toEqual([]);
    expect(core.supportedLanguages).toContain("typescript");
    expect(core.supportedLanguages).toContain("ts");
    expect(core.supportedLanguages).toContain("ruby");
    expect(core.supportedLanguages).not.toContain("haskell");

    // The first request compiles TypeScript and its aliases synchronously.
    expect(core.ensureLanguage("ts")).toBe(true);
    const langs = core.getLoadedLanguages();
    expect(langs).toContain("typescript");
    expect(langs).toContain("ts");
    expect(langs).not.toContain("ruby");

    expect(core.ensureLanguage("ruby")).toBe(true);
    expect(core.getLoadedLanguages()).toContain("ruby");
    expect(core.ensureLanguage("haskell")).toBe(false);
    expect(
      highlightCode(core, {
        code: 'main = putStrLn \\"hello\\"',
        lang: "haskell",
        theme: resolveActiveShikiTheme(),
        startState: null,
      }),
    ).toBeNull();
  });

  it("matches an eager Shiki oracle for HTML with embedded script and style", async () => {
    const core = await getOrCreateHighlighter();
    const htmlCode = `<script>const answer = "ok";</script>
<style>.card { color: red; }</style>`;
    const theme = "github-dark";
    const themeRegistration = (await import("shiki/themes/github-dark.mjs"))
      .default;
    if (!core.getLoadedThemes().includes(theme)) {
      await core.loadTheme(themeRegistration);
    }
    const highlighted = highlightCode(core, {
      code: htmlCode,
      lang: "html",
      theme,
      startState: null,
    });
    if (highlighted === null) throw new Error("HTML highlight was unavailable");
    const productionText = hastToHtml(highlighted.tree).replace(/<[^>]*>/g, "");
    expect(productionText).toContain('const answer = "ok";');
    expect(productionText).toContain(".card { color: red; }");
    expect(core.getLoadedLanguages()).toContain("html");
    expect(core.getLoadedLanguages()).toContain("javascript");
    expect(core.getLoadedLanguages()).toContain("css");

    const [html, javascript, css, xml] = await Promise.all([
      import("shiki/langs/html.mjs"),
      import("shiki/langs/javascript.mjs"),
      import("shiki/langs/css.mjs"),
      import("shiki/langs/xml.mjs"),
    ]);
    const eager = await createHighlighterCore({
      langs: [html, javascript, css, xml].flatMap((module) => module.default),
      themes: [themeRegistration],
      engine: createJavaScriptRegexEngine(),
    });
    const curated = core.codeToHast(htmlCode, {
      lang: "html",
      theme,
      tokenizeTimeLimit: COMPLETE_TOKENIZATION,
    });
    const oracle = eager.codeToHast(htmlCode, {
      lang: "html",
      theme,
      tokenizeTimeLimit: COMPLETE_TOKENIZATION,
    });

    expect(hastToHtml(curated)).toBe(hastToHtml(oracle));
  });

  it.each(["cpp-macro-first", "cpp-first"] as const)(
    "matches eager Shiki output for cpp-macro and cpp when requested %s",
    async (order) => {
      // The production singleton normally lasts for the session. Reload its
      // module so each ordering starts with a distinct, empty curated core.
      vi.resetModules();
      const shikiHighlighterModule =
        await import("@/markdown/shiki-highlighter");
      const core = await shikiHighlighterModule.getOrCreateHighlighter();
      const theme = "github-dark";
      const macroCode =
        "#define ADD_ONE(value) ((value) + 1)\nint answer = ADD_ONE(41);\n";

      const cppRegistration = (await import("shiki/langs/cpp.mjs")).default;
      const themeRegistration = (await import("shiki/themes/github-dark.mjs"))
        .default;
      const eager = await createHighlighterCore({
        langs: cppRegistration,
        themes: [themeRegistration],
        engine: createJavaScriptRegexEngine(),
      });

      function assertCppApiParity() {
        const highlighted = shikiHighlighterModule.highlightCode(core, {
          code: "return true;",
          lang: "cpp",
          theme,
          startState: null,
        });
        if (highlighted === null)
          throw new Error("C++ highlight was unavailable");
        const apiHtml = hastToHtml(highlighted.tree);
        expect(apiHtml).toContain("return");
        expect(apiHtml).toContain("true");
      }

      function assertCppOracleParity() {
        expect(core.ensureLanguage("cpp")).toBe(true);
        expect(
          hastToHtml(
            core.codeToHast("return true;", {
              lang: "cpp",
              theme,
              tokenizeTimeLimit: COMPLETE_TOKENIZATION,
            }),
          ),
        ).toBe(
          hastToHtml(
            eager.codeToHast("return true;", {
              lang: "cpp",
              theme,
              tokenizeTimeLimit: COMPLETE_TOKENIZATION,
            }),
          ),
        );
      }

      function assertMacroOracleParity() {
        expect(core.ensureLanguage("cpp-macro")).toBe(true);
        expect(
          hastToHtml(
            core.codeToHast(macroCode, {
              lang: "cpp-macro",
              theme,
              tokenizeTimeLimit: COMPLETE_TOKENIZATION,
            }),
          ),
        ).toBe(
          hastToHtml(
            eager.codeToHast(macroCode, {
              lang: "cpp-macro",
              theme,
              tokenizeTimeLimit: COMPLETE_TOKENIZATION,
            }),
          ),
        );
      }

      expect(core.getLoadedLanguages()).toEqual([]);
      if (order === "cpp-macro-first") {
        expect(core.ensureLanguage("cpp-macro")).toBe(true);
        expect(core.getLoadedLanguages()).toContain("cpp");
        assertCppApiParity();
        assertCppOracleParity();
        assertMacroOracleParity();
      } else {
        expect(core.ensureLanguage("cpp")).toBe(true);
        assertCppApiParity();
        assertCppOracleParity();
        assertMacroOracleParity();
      }
    },
  );
});

describe("code block highlighter engine", () => {
  it("highlights a block", async () => {
    await waitForHighlighterReady();
    const hl = createCodeBlockHighlighter();

    const output = hl.highlight("const a = 1;", "ts");

    expect(output).not.toBeNull();
  });

  it("renders out-of-set languages as plain (null)", async () => {
    await waitForHighlighterReady();
    const hl = createCodeBlockHighlighter();
    expect(hl.highlight("main = putStrLn", "haskell")).toBeNull();
  });

  it("skips highlighting past the char cap", async () => {
    await waitForHighlighterReady();
    const hl = createCodeBlockHighlighter();
    expect(hl.highlight("x".repeat(MAX_HIGHLIGHT_CHARS + 1), "ts")).toBeNull();
  });
});

describe("code block highlighter boot retry", () => {
  afterEach(() => {
    resetTraycerStreamingHighlighterForTests();
  });

  it("retries core load after a transient getOrCreateHighlighter failure", async () => {
    resetTraycerStreamingHighlighterForTests();
    const realCore = await getOrCreateHighlighter();
    const getOrCreate = vi
      .spyOn(shikiHighlighter, "getOrCreateHighlighter")
      .mockRejectedValueOnce(new Error("transient load failure"))
      .mockResolvedValue(realCore);
    vi.spyOn(shikiHighlighter, "ensureActiveThemePair").mockResolvedValue(
      undefined,
    );

    const hl = createCodeBlockHighlighter();
    expect(hl.highlight("const x = 1;", "ts")).toBeNull();
    await waitFor(() => {
      expect(getOrCreate).toHaveBeenCalledTimes(1);
    });
    // Failure cleared the latch; another call must try again.
    expect(hl.highlight("const x = 1;", "ts")).toBeNull();
    await waitFor(() => {
      expect(getOrCreate.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
    await waitFor(() => {
      expect(hl.highlight("const x = 1;", "ts")).not.toBeNull();
    });
  });
});
