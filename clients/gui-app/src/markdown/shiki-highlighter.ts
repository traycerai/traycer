import type { Root } from "hast";
import type {
  GrammarState,
  HighlighterCore,
  LanguageRegistration,
  ThemeRegistrationRaw,
} from "shiki/core";
import type { ThemePreset } from "@/lib/theme-presets";
import { getActiveThemePreset } from "@/lib/theme-applier";
import { getActiveSyntaxTheme } from "@/lib/themes/syntax-theme";

/**
 * Content longer than this (in characters) skips syntax highlighting -
 * Shiki's highlighting is synchronous and runs on the main thread; above
 * this size it would freeze the UI for seconds. Callers fall back to a
 * plain `<pre>` instead.
 */
export const MAX_HIGHLIGHT_CHARS = 100_000;

/**
 * The curated grammar set. This is the ceiling: anything outside it renders
 * as plaintext - there is deliberately NO dynamic registry fallback, which is
 * what lets the build drop shiki's full ~200-grammar bundle wiring. Each
 * entry is an explicit lazy importer so Vite emits one analyzable chunk per
 * grammar. Its registration arrives with the engine so a later first use of
 * any supported language can prepare its grammar synchronously.
 * Aliases ship inside each registration (`ts`, `js`, `py`, `sh`, `golang`,
 * `c#`, `docker`, `makefile`, ...), so common fence infos resolve for free.
 * `make` is included because `languageForFileName` emits it for Makefiles.
 */
const CURATED_LANG_IMPORTERS = [
  () => import("shiki/langs/typescript.mjs"),
  () => import("shiki/langs/javascript.mjs"),
  () => import("shiki/langs/tsx.mjs"),
  () => import("shiki/langs/jsx.mjs"),
  () => import("shiki/langs/python.mjs"),
  () => import("shiki/langs/json.mjs"),
  () => import("shiki/langs/html.mjs"),
  () => import("shiki/langs/css.mjs"),
  () => import("shiki/langs/bash.mjs"),
  () => import("shiki/langs/markdown.mjs"),
  () => import("shiki/langs/go.mjs"),
  () => import("shiki/langs/rust.mjs"),
  () => import("shiki/langs/java.mjs"),
  () => import("shiki/langs/c.mjs"),
  () => import("shiki/langs/cpp.mjs"),
  () => import("shiki/langs/yaml.mjs"),
  () => import("shiki/langs/toml.mjs"),
  () => import("shiki/langs/sql.mjs"),
  () => import("shiki/langs/diff.mjs"),
  () => import("shiki/langs/graphql.mjs"),
  () => import("shiki/langs/csharp.mjs"),
  () => import("shiki/langs/ruby.mjs"),
  () => import("shiki/langs/php.mjs"),
  () => import("shiki/langs/swift.mjs"),
  () => import("shiki/langs/kotlin.mjs"),
  () => import("shiki/langs/dockerfile.mjs"),
  () => import("shiki/langs/xml.mjs"),
  () => import("shiki/langs/powershell.mjs"),
  () => import("shiki/langs/ini.mjs"),
  () => import("shiki/langs/make.mjs"),
];

export type ShikiThemeId =
  | "github-dark"
  | "github-light-default"
  | "dracula"
  | "dracula-soft"
  | "catppuccin-mocha"
  | "catppuccin-latte"
  | "nord"
  | "tokyo-night"
  | "gruvbox-dark-medium"
  | "gruvbox-light-medium"
  | "everforest-dark"
  | "everforest-light"
  | "ayu-dark"
  | "min-light";

/**
 * Only the ACTIVE preset's light+dark pair is loaded (at highlighter
 * creation); switching presets dynamic-imports the new pair on demand via
 * `ensureThemePair`. The other ~12 themes stay as unfetched async chunks.
 */
const THEME_IMPORTERS: Record<
  ShikiThemeId,
  () => Promise<{ default: ThemeRegistrationRaw }>
> = {
  "github-dark": () => import("shiki/themes/github-dark.mjs"),
  "github-light-default": async () => {
    const theme = (await import("shiki/themes/github-light-default.mjs"))
      .default;
    // Its comments are the one colour under 4.5:1 on a code block's fill.
    return {
      default: { ...theme, colorReplacements: { "#6e7781": "#57606a" } },
    };
  },
  dracula: () => import("shiki/themes/dracula.mjs"),
  "dracula-soft": () => import("shiki/themes/dracula-soft.mjs"),
  "catppuccin-mocha": () => import("shiki/themes/catppuccin-mocha.mjs"),
  "catppuccin-latte": () => import("shiki/themes/catppuccin-latte.mjs"),
  nord: () => import("shiki/themes/nord.mjs"),
  "tokyo-night": () => import("shiki/themes/tokyo-night.mjs"),
  "gruvbox-dark-medium": () => import("shiki/themes/gruvbox-dark-medium.mjs"),
  "gruvbox-light-medium": () => import("shiki/themes/gruvbox-light-medium.mjs"),
  "everforest-dark": () => import("shiki/themes/everforest-dark.mjs"),
  "everforest-light": () => import("shiki/themes/everforest-light.mjs"),
  "ayu-dark": () => import("shiki/themes/ayu-dark.mjs"),
  "min-light": () => import("shiki/themes/min-light.mjs"),
};

interface ShikiPresetThemes {
  light: ShikiThemeId;
  dark: ShikiThemeId;
}

const DEFAULT_SHIKI: ShikiPresetThemes = {
  light: "github-light-default",
  dark: "github-dark",
};

const SHIKI_BY_PRESET: Record<ThemePreset, ShikiPresetThemes> = {
  neutral: DEFAULT_SHIKI,
  "traycer-green": DEFAULT_SHIKI,
  amoled: DEFAULT_SHIKI,
  dracula: { light: "dracula-soft", dark: "dracula" },
  catppuccin: { light: "catppuccin-latte", dark: "catppuccin-mocha" },
  github: { light: "github-light-default", dark: "github-dark" },
  gruvbox: { light: "gruvbox-light-medium", dark: "gruvbox-dark-medium" },
  "tokyo-night": { light: "min-light", dark: "tokyo-night" },
  nord: { light: "min-light", dark: "nord" },
  ayu: { light: "min-light", dark: "ayu-dark" },
  everforest: { light: "everforest-light", dark: "everforest-dark" },
  rose: DEFAULT_SHIKI,
  blue: DEFAULT_SHIKI,
  violet: DEFAULT_SHIKI,
  green: DEFAULT_SHIKI,
  orange: DEFAULT_SHIKI,
  pink: DEFAULT_SHIKI,
};

function getDocIsDark(): boolean {
  if (typeof document === "undefined") return true;
  return document.documentElement.classList.contains("dark");
}

export interface CuratedHighlighter extends HighlighterCore {
  readonly supportedLanguages: readonly string[];
  ensureLanguage(language: string): boolean;
}

function withCuratedLanguages(
  core: HighlighterCore,
  registrations: readonly LanguageRegistration[],
): CuratedHighlighter {
  const byName = new Map(
    registrations.map((grammar) => [grammar.name, grammar]),
  );
  const byLanguage = new Map<string, LanguageRegistration>();
  const injections = new Map<string, LanguageRegistration[]>();
  for (const grammar of byName.values()) {
    byLanguage.set(grammar.name, grammar);
    for (const alias of grammar.aliases ?? []) byLanguage.set(alias, grammar);
    for (const scope of grammar.injectTo ?? []) {
      const entries = injections.get(scope) ?? [];
      entries.push(grammar);
      injections.set(scope, entries);
    }
  }

  return Object.assign(core, {
    supportedLanguages: [...byLanguage.keys()],
    ensureLanguage(language: string): boolean {
      const grammar = byLanguage.get(language);
      if (grammar === undefined) return false;
      if (core.getLoadedLanguages().includes(language)) return true;

      const required = new Set<LanguageRegistration>();
      function include(entry: LanguageRegistration): void {
        if (required.has(entry)) return;
        required.add(entry);
        // Include the lazy embeds already available in the old eager registry.
        // A fence must keep the same colors even if another language opens later.
        for (const name of [
          ...(entry.embeddedLanguages ?? entry.embeddedLangs ?? []),
          ...(entry.embeddedLangsLazy ?? []),
          // Shiki's cpp-macro includes source.cpp repository rules that its
          // embedded-language metadata does not declare.
          ...(entry.name === "cpp-macro" ? ["cpp"] : []),
        ]) {
          const dependency = byLanguage.get(name);
          if (dependency !== undefined) include(dependency);
        }
        // Shiki looks up injections along every prefix of the grammar's scope.
        let scope = "";
        for (const segment of entry.scopeName.split(".")) {
          scope = scope.length === 0 ? segment : `${scope}.${segment}`;
          for (const injection of injections.get(scope) ?? []) {
            include(injection);
          }
        }
      }
      include(grammar);
      const loaded = new Set(core.getLoadedLanguages());
      core.loadLanguageSync(
        ...[...byName.values()].filter(
          (entry) => required.has(entry) && !loaded.has(entry.name),
        ),
      );
      return true;
    },
  });
}

let highlighterPromise: Promise<CuratedHighlighter> | null = null;

/** Boot the engine and registrations together, then construct grammars on use. */
export function getOrCreateHighlighter(): Promise<CuratedHighlighter> {
  if (!highlighterPromise) {
    const preset = getActiveThemePreset();
    const pair = SHIKI_BY_PRESET[preset];
    const custom = getActiveSyntaxTheme();
    highlighterPromise = Promise.all([
      import("shiki/core"),
      import("shiki/engine/javascript"),
    ])
      .then(async ([core, engine]) => {
        const [languages, themes] = await Promise.all([
          Promise.all(CURATED_LANG_IMPORTERS.map((importer) => importer())),
          custom === null
            ? Promise.all(
                [pair.light, pair.dark].map(async (id) => {
                  const { default: theme } = await THEME_IMPORTERS[id]();
                  return theme;
                }),
              )
            : [custom],
        ]);
        const highlighter = core.createHighlighterCoreSync({
          themes,
          engine: engine.createJavaScriptRegexEngine(),
        });
        return withCuratedLanguages(
          highlighter,
          languages.flatMap((module) => module.default),
        );
      })
      .catch((err) => {
        highlighterPromise = null;
        throw err;
      });
  }
  return highlighterPromise;
}

/**
 * One in-flight/settled load per preset. A rejected load stays memoized
 * (mirrors the old `failedThemes` negative cache): the preset renders plain
 * code for the session instead of retrying forever.
 */
const themePairLoads = new Map<ThemePreset, Promise<void>>();

function ensureThemePair(
  highlighter: HighlighterCore,
  preset: ThemePreset,
): Promise<void> {
  const pair = SHIKI_BY_PRESET[preset];
  const loaded = highlighter.getLoadedThemes();
  if (loaded.includes(pair.light) && loaded.includes(pair.dark)) {
    return Promise.resolve();
  }
  const existing = themePairLoads.get(preset);
  if (existing !== undefined) return existing;
  const load = highlighter.loadTheme(
    THEME_IMPORTERS[pair.light](),
    THEME_IMPORTERS[pair.dark](),
  );
  themePairLoads.set(preset, load);
  return load;
}

/** Active Shiki theme for the current preset + document light/dark class. */
export function resolveActiveShikiTheme(): string {
  const custom = getActiveSyntaxTheme();
  if (custom?.name !== undefined) return custom.name;
  const preset = getActiveThemePreset();
  const pair = SHIKI_BY_PRESET[preset];
  return getDocIsDark() ? pair.dark : pair.light;
}

/** Ensure the active preset's light+dark pair is loaded on the core. */
export function ensureActiveThemePair(
  highlighter: HighlighterCore,
): Promise<void> {
  const custom = getActiveSyntaxTheme();
  if (custom?.name !== undefined) {
    return highlighter.getLoadedThemes().includes(custom.name)
      ? Promise.resolve()
      : highlighter.loadTheme(custom);
  }
  return ensureThemePair(highlighter, getActiveThemePreset());
}

/** Plaintext infos shiki's core handles natively without a grammar. */
const BUILTIN_ALIASES = new Set(["text", "txt", "plain", "plaintext"]);

/**
 * Shiki stops tokenizing a line after this long and carries on from wherever
 * the grammar stood, so a cold grammar (its regexes compile on first use) can
 * cut a line short and colour the lines after it from the wrong state.
 */
const TOKENIZE_TIME_LIMIT_MS = 500;

/** A run of code highlighted from where the grammar stood before it. */
export interface HighlightedRun {
  /** Shiki's tree, what `codeToHtml` would serialize. */
  readonly tree: Root;
  /**
   * Where the grammar stood after the run's last line, to highlight the next
   * run from; null for plaintext, which has no grammar.
   */
  readonly endState: GrammarState | null;
  /**
   * Whether the run took less than {@link TOKENIZE_TIME_LIMIT_MS} on the clock
   * the tokenizer times lines with, so that no line of it can have been cut.
   */
  readonly complete: boolean;
}

/** What to highlight: `code`, from `startState` (null: the start of the code). */
export interface CodeRun {
  readonly code: string;
  readonly lang: string;
  readonly theme: string;
  readonly startState: GrammarState | null;
}

/**
 * Synchronous highlight of a run against the curated core highlighter. Returns
 * `null` when the
 * requested theme pair hasn't finished loading (transient - the hook's
 * `themesVersion` bump re-renders consumers when it lands) or when the
 * language is outside the curated set (permanent - the caller's plain `<pre>`
 * fallback is the final rendering).
 */
export function highlightCode(
  highlighter: CuratedHighlighter,
  { code, lang, theme, startState }: CodeRun,
): HighlightedRun | null {
  if (!highlighter.getLoadedThemes().includes(theme)) return null;
  if (BUILTIN_ALIASES.has(lang)) {
    try {
      return {
        tree: highlighter.codeToHast(code, { lang, theme }),
        endState: null,
        complete: true,
      };
    } catch {
      return null;
    }
  }
  try {
    if (!highlighter.ensureLanguage(lang)) return null;
    const startedAt = Date.now();
    const tree = highlighter.codeToHast(code, {
      lang,
      theme,
      grammarState: startState ?? undefined,
      tokenizeTimeLimit: TOKENIZE_TIME_LIMIT_MS,
    });
    return {
      tree,
      endState: highlighter.getLastGrammarState(tree) ?? null,
      complete: Date.now() - startedAt < TOKENIZE_TIME_LIMIT_MS,
    };
  } catch {
    return null;
  }
}
