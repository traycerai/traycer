import hljs from "highlight.js/lib/core";
import type { Emitter } from "highlight.js";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import graphql from "highlight.js/lib/languages/graphql";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import makefile from "highlight.js/lib/languages/makefile";
import markdown from "highlight.js/lib/languages/markdown";
import php from "highlight.js/lib/languages/php";
import powershell from "highlight.js/lib/languages/powershell";
import python from "highlight.js/lib/languages/python";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { TextCache } from "./cache";

/** The reference app highlights nothing longer than this either. */
export const MAX_HIGHLIGHT_CHARS = 100_000;

// The reference app's set of grammars. A grammar compiles on its first use.
const GRAMMARS = {
  bash,
  c,
  cpp,
  csharp,
  css,
  diff,
  dockerfile,
  go,
  graphql,
  ini,
  java,
  javascript,
  json,
  kotlin,
  makefile,
  markdown,
  php,
  powershell,
  python,
  ruby,
  rust,
  sql,
  swift,
  typescript,
  xml,
  yaml,
};
for (const [name, grammar] of Object.entries(GRAMMARS))
  hljs.registerLanguage(name, grammar);
hljs.registerAliases(["jsonc", "json5"], { languageName: "json" });
hljs.registerAliases(["shell", "console", "shellscript", "fish"], {
  languageName: "bash",
});
hljs.registerAliases(["scss", "less"], { languageName: "css" });
hljs.registerAliases(["vue", "svelte"], { languageName: "xml" });
hljs.registerAliases(["mdx"], { languageName: "markdown" });

export type Scope =
  | "comment"
  | "keyword"
  | "string"
  | "constant"
  | "function"
  | "tag"
  | "variable"
  | "added"
  | "removed";

export interface Span {
  readonly text: string;
  readonly scope: Scope | null;
}
export type Line = readonly Span[];

const SCOPES: Record<string, Scope> = {
  comment: "comment",
  quote: "comment",
  doctag: "keyword",
  keyword: "keyword",
  "template-tag": "keyword",
  "selector-tag": "tag",
  "selector-class": "function",
  "selector-id": "function",
  "selector-attr": "function",
  "selector-pseudo": "function",
  operator: "keyword",
  string: "string",
  regexp: "string",
  "char.escape": "constant",
  link: "string",
  number: "constant",
  literal: "constant",
  symbol: "constant",
  bullet: "variable",
  section: "constant",
  attr: "constant",
  attribute: "constant",
  property: "constant",
  meta: "keyword",
  "meta.string": "string",
  built_in: "constant",
  type: "constant",
  "variable.language": "constant",
  "variable.constant": "constant",
  "template-variable": "variable",
  variable: "variable",
  title: "function",
  "title.class": "function",
  "title.class.inherited": "function",
  "title.function": "function",
  "title.function.invoke": "function",
  name: "tag",
  addition: "added",
  deletion: "removed",
};

/** Writes tokens straight into lines, so no tree or markup is made of them. */
class LineEmitter implements Emitter {
  readonly lines: Span[][] = [[]];
  private readonly scopes: (Scope | null)[] = [];

  addText(text: string) {
    const scope = this.scopes.at(-1) ?? null;
    const parts = text.split("\n");
    parts.forEach((part, index) => {
      if (index > 0) this.lines.push([]);
      if (part) this.put(part, scope);
    });
  }
  private put(text: string, scope: Scope | null) {
    const line = this.lines[this.lines.length - 1];
    const last = line.at(-1);
    if (last?.scope === scope)
      line[line.length - 1] = { text: last.text + text, scope };
    else line.push({ text, scope });
  }
  startScope(name: string) {
    this.scopes.push(SCOPES[name] ?? this.scopes.at(-1) ?? null);
  }
  endScope() {
    this.scopes.pop();
  }
  // highlight.js calls these two for whole modes, though its types leave them out.
  openNode(name: string) {
    this.startScope(name);
  }
  closeNode() {
    this.endScope();
  }
  __addSublanguage(other: Emitter) {
    if (!(other instanceof LineEmitter)) return;
    other.lines.forEach((line, index) => {
      if (index > 0) this.lines.push([]);
      for (const span of line)
        this.put(span.text, span.scope ?? this.scopes.at(-1) ?? null);
    });
  }
  finalize() {
    this.scopes.length = 0;
  }
  toHTML() {
    return "";
  }
}
hljs.configure({ __emitter: LineEmitter });

function plain(code: string): readonly Line[] {
  return code
    .split("\n")
    .map((text): Line => (text ? [{ text, scope: null }] : []));
}

const highlighted = new TextCache<readonly Line[]>(400_000);

function grammar(language: string | null): string | null {
  const name = language?.toLowerCase() ?? "";
  return name && hljs.getLanguage(name) ? name : null;
}

/** The lines of `code` when they were read before, or need no reading. */
export function knownLines(
  code: string,
  language: string | null,
): readonly Line[] | null {
  const name = grammar(language);
  if (name === null || code.length > MAX_HIGHLIGHT_CHARS) return plain(code);
  return highlighted.get(name + "\n" + code) ?? null;
}

/**
 * One array of spans per line of `code`. A token that runs over several lines
 * keeps its scope on each. Takes the thread for as long as it needs: during
 * scrolling use `requestHighlight`.
 */
export function highlightLines(
  code: string,
  language: string | null,
): readonly Line[] {
  const known = knownLines(code, language);
  if (known) return known;
  const name = grammar(language);
  if (name === null) return plain(code);
  // A grammar that fails leaves the rest of the text out, and does not throw.
  const { _emitter: emitter, errorRaised } = hljs.highlight(code, {
    language: name,
    ignoreIllegals: true,
  });
  const lines =
    emitter instanceof LineEmitter && !errorRaised
      ? emitter.lines
      : plain(code);
  highlighted.set(name + "\n" + code, lines);
  return lines;
}

export function forgetHighlights() {
  highlighted.clear();
}

interface Job {
  readonly code: string;
  readonly language: string | null;
  readonly ready: (lines: readonly Line[]) => void;
}
const jobs = new Set<Job>();
let scheduled = false;

function work() {
  scheduled = false;
  // The newest request is the block on screen: older ones have scrolled away.
  const job = Array.from(jobs).at(-1);
  if (!job) return;
  jobs.delete(job);
  job.ready(highlightLines(job.code, job.language));
  schedule();
}
function schedule() {
  if (scheduled || jobs.size === 0) return;
  scheduled = true;
  requestIdleCallback(work, { timeout: 300 });
}

/** Reads one block per idle slot. Returns the cancel. */
export function requestHighlight(
  code: string,
  language: string | null,
  ready: (lines: readonly Line[]) => void,
): () => void {
  const job: Job = { code, language, ready };
  jobs.add(job);
  schedule();
  return () => {
    jobs.delete(job);
  };
}

const FILES: Record<string, string> = {
  dockerfile: "dockerfile",
  containerfile: "dockerfile",
  makefile: "makefile",
  gnumakefile: "makefile",
  gemfile: "ruby",
  rakefile: "ruby",
  podfile: "ruby",
  ".bashrc": "bash",
  ".zshrc": "bash",
  ".profile": "bash",
  ".env": "ini",
  ".gitconfig": "ini",
  ".editorconfig": "ini",
};
const EXTENSIONS: Record<string, string> = {
  mts: "typescript",
  cts: "typescript",
  mjs: "javascript",
  cjs: "javascript",
  pyi: "python",
  htm: "xml",
  svg: "xml",
  plist: "xml",
  zsh: "bash",
  h: "cpp",
  hh: "cpp",
  hpp: "cpp",
  cxx: "cpp",
  mm: "cpp",
  m: "c",
  kts: "kotlin",
  gql: "graphql",
  toml: "ini",
  conf: "ini",
  cfg: "ini",
  env: "ini",
  properties: "ini",
  patch: "diff",
  gradle: "java",
  mk: "makefile",
  psm1: "powershell",
};

/** The grammar for a file name or path, or `null` when there is none. */
export function languageFor(path: string): string | null {
  const name = (path.split(/[\\/]/).at(-1) ?? "").toLowerCase();
  if (FILES[name]) return FILES[name];
  const extension = name.includes(".") ? (name.split(".").at(-1) ?? "") : "";
  return EXTENSIONS[extension] ?? grammar(extension);
}

// GitHub's light and dark themes, which the reference app uses for Neutral and
// AMOLED. The dark comment is lighter so it stays readable on a phone.
const LIGHT: Record<Scope, string> = {
  comment: "#6a737d",
  keyword: "#cf222e",
  string: "#0a3069",
  constant: "#0550ae",
  function: "#6f42c1",
  tag: "#116329",
  variable: "#953800",
  added: "#116329",
  removed: "#b31d28",
};
const DARK: Record<Scope, string> = {
  comment: "#8b949e",
  keyword: "#ff7b72",
  string: "#a5d6ff",
  constant: "#79c0ff",
  function: "#d2a8ff",
  tag: "#7ee787",
  variable: "#ffa657",
  added: "#7ee787",
  removed: "#ffa198",
};
/** `undefined` means the ordinary text colour. */
export function syntaxColor(
  scope: Scope | null,
  dark: boolean,
): string | undefined {
  return scope === null ? undefined : (dark ? DARK : LIGHT)[scope];
}
