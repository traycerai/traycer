import type { LanguageRegistration } from "shiki/core";
import typescript from "shiki/langs/typescript.mjs";
import javascript from "shiki/langs/javascript.mjs";
import tsx from "shiki/langs/tsx.mjs";
import jsx from "shiki/langs/jsx.mjs";
import python from "shiki/langs/python.mjs";
import json from "shiki/langs/json.mjs";
import html from "shiki/langs/html.mjs";
import css from "shiki/langs/css.mjs";
import bash from "shiki/langs/bash.mjs";
import markdown from "shiki/langs/markdown.mjs";
import go from "shiki/langs/go.mjs";
import rust from "shiki/langs/rust.mjs";
import java from "shiki/langs/java.mjs";
import c from "shiki/langs/c.mjs";
import cpp from "shiki/langs/cpp.mjs";
import yaml from "shiki/langs/yaml.mjs";
import toml from "shiki/langs/toml.mjs";
import sql from "shiki/langs/sql.mjs";
import diff from "shiki/langs/diff.mjs";
import graphql from "shiki/langs/graphql.mjs";
import csharp from "shiki/langs/csharp.mjs";
import ruby from "shiki/langs/ruby.mjs";
import php from "shiki/langs/php.mjs";
import swift from "shiki/langs/swift.mjs";
import kotlin from "shiki/langs/kotlin.mjs";
import dockerfile from "shiki/langs/dockerfile.mjs";
import xml from "shiki/langs/xml.mjs";
import powershell from "shiki/langs/powershell.mjs";
import ini from "shiki/langs/ini.mjs";
import make from "shiki/langs/make.mjs";

export { createHighlighterCoreSync } from "shiki/core";
export { createJavaScriptRegexEngine } from "shiki/engine/javascript";

/**
 * What the highlighter starts with, in one module: a first code block needs the
 * engine and all grammars at once, and a browser would ask for each by itself.
 *
 * The curated grammar set is the ceiling: anything outside it renders as
 * plaintext - there is deliberately NO dynamic registry fallback, which is what
 * lets the build drop shiki's full ~200-grammar bundle wiring. Each grammar is
 * built on its first use, from the registration here.
 * Aliases ship inside each registration (`ts`, `js`, `py`, `sh`, `golang`,
 * `c#`, `docker`, `makefile`, ...), so common fence infos resolve for free.
 * `make` is included because `languageForFileName` emits it for Makefiles.
 */
export const CURATED_LANGUAGES: readonly LanguageRegistration[] = [
  ...typescript,
  ...javascript,
  ...tsx,
  ...jsx,
  ...python,
  ...json,
  ...html,
  ...css,
  ...bash,
  ...markdown,
  ...go,
  ...rust,
  ...java,
  ...c,
  ...cpp,
  ...yaml,
  ...toml,
  ...sql,
  ...diff,
  ...graphql,
  ...csharp,
  ...ruby,
  ...php,
  ...swift,
  ...kotlin,
  ...dockerfile,
  ...xml,
  ...powershell,
  ...ini,
  ...make,
];
