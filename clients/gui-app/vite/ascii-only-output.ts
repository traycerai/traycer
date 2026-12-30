import { Buffer } from "node:buffer";
import {
  parseSync,
  Visitor,
  type ESTree,
  type Plugin,
  type Rolldown,
} from "vite";

/**
 * # ASCII-only JavaScript output
 *
 * JavaScriptCore (and V8) keep a script's source as an 8-bit string only while
 * every character in it fits in Latin-1. One character above U+00FF - an
 * ellipsis in a UI string, an em dash in a comment, a table of HTML entities -
 * stores the WHOLE chunk as UTF-16, doubling what its source costs to keep
 * resident. Minified output keeps such characters raw, so a handful of them
 * doubles megabytes of boot source.
 *
 * Neither rolldown nor its oxc minifier has an ASCII-only charset option, and
 * the minifier runs AFTER `renderChunk` and prints escapes back out as raw
 * characters. So the rewrite runs in `generateBundle`, on the final code.
 *
 * Each character above U+007F is rewritten by where it sits:
 *
 * - inside a string or untagged template: `\uXXXX`, the same character by
 *   the spec in both (an astral character becomes its surrogate pair). A
 *   backslash that was escaping the character is folded in - `\…` is the
 *   character itself, and escaping only the character would leave
 *   `\\u2026`, a backslash;
 * - a regular expression literal: the whole literal becomes
 *   `(new RegExp("<pattern>", "<flags>"))`, its pattern text in an escaped
 *   string. Escaping inside the literal would match the same, but a program
 *   can read the pattern text back: `/…/.source` is `…`, `/\u2026/.source`
 *   is `\u2026`, and `toString()` follows `source`. The string's escapes are
 *   gone once it is evaluated, so the construction's `source`, `flags` and
 *   `toString()` are the literal's. Each evaluation of a literal already
 *   makes a new object, as the construction does;
 * - inside a TAGGED template: left alone. The tag can read the raw text
 *   (`String.raw`), and an escape would change it;
 * - elsewhere - identifiers and comments - `\uXXXX` for a non-whitespace
 *   character, and a plain space for Unicode whitespace, which an escape
 *   would turn into an identifier character. An astral character becomes one
 *   `\u{XXXXX}` code point escape: an identifier cannot be spelled with the
 *   two halves of a surrogate pair;
 * - U+2028 and U+2029: left alone everywhere. They can be line terminators,
 *   and replacing one would change the chunk's line structure - and every
 *   source-map line after it.
 *
 * What a program can still tell apart is narrow, and it is this:
 *
 * - `Function.prototype.toString()` of a function that holds a rewritten
 *   literal returns the rewritten text: the escapes, and a regex literal as
 *   its construction;
 * - a construction looks `RegExp` up where it stands, and a literal does not.
 *   A page that replaces `globalThis.RegExp` before the chunk runs gets its
 *   replacement from the construction, where the literal would have made a
 *   built-in `RegExp`. A chunk that binds or assigns the name `RegExp` itself
 *   - a declaration, a parameter, a destructured or imported name, an
 *   assignment - would do the same inside it, and so could one that runs a
 *   `with` statement or a direct `eval`. The build fails instead of
 *   rewriting a regex literal in such a chunk.
 *
 * Nothing here adds or removes a line, so a chunk's source map only needs its
 * columns shifted along each edited line (see {@link shiftMappingColumns}).
 * The rewritten chunk is parsed again and the build fails if it does not
 * parse, rather than shipping a chunk that might not load.
 *
 * A chunk's map lives in two places, and both are shifted. The `.map` asset is
 * what gets written. `output.map` is what LATER `generateBundle` hooks build
 * on: Vite's own run after every `post` plugin, and its import analysis, on
 * rewriting a chunk's preload list, composes that edit onto `output.map` and
 * rewrites the asset from the result. With only the asset shifted, that
 * rewrite silently brings back the unshifted columns.
 *
 * JavaScript that a library ships prebuilt - pdf.js's worker - reaches the
 * bundle as an ASSET, not a chunk, and is rewritten the same way.
 */
export function asciiOnlyOutput(): Plugin {
  return {
    name: "traycer-ascii-only-output",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type === "chunk") {
          const rewrite = escapeNonAsciiJavaScript(
            output.code,
            output.fileName,
          );
          if (rewrite === null) continue;
          output.code = rewrite.code;
          if (output.map !== null) {
            const originalMappings = output.map.mappings;
            const shifted = withShiftedSourceMap(output.map, rewrite.lineEdits);
            output.map = shifted;
            shiftMapAsset(bundle, output.fileName, rewrite.lineEdits, {
              originalMappings,
              shiftedMappings: shifted.mappings,
            });
          } else {
            shiftMapAsset(bundle, output.fileName, rewrite.lineEdits, null);
          }
        } else if (JAVASCRIPT_FILE_RE.test(output.fileName)) {
          const rewrite = escapeNonAsciiJavaScript(
            assetText(output.source),
            output.fileName,
          );
          if (rewrite === null) continue;
          output.source = rewrite.code;
          shiftMapAsset(bundle, output.fileName, rewrite.lineEdits, null);
        }
      }
    },
  };
}

const JAVASCRIPT_FILE_RE = /\.m?js$/;

/** Strict UTF-8: a JavaScript asset that is not valid UTF-8 fails the build. */
const UTF8 = new TextDecoder("utf-8", { fatal: true });

function assetText(source: string | Uint8Array): string {
  return typeof source === "string" ? source : UTF8.decode(source);
}

interface PrecomputedMapShift {
  readonly originalMappings: string;
  readonly shiftedMappings: string;
}

/** Shifts the columns of `<fileName>.map`, when the bundle carries one. */
function shiftMapAsset(
  bundle: Rolldown.OutputBundle,
  fileName: string,
  lineEdits: ReadonlyMap<number, readonly ColumnEdit[]>,
  precomputed: PrecomputedMapShift | null,
): void {
  const mapFileName = `${fileName}.map`;
  if (!(mapFileName in bundle)) return;
  const mapAsset = bundle[mapFileName];
  if (mapAsset.type !== "asset") return;
  // An asset's source can be bytes as well as text; both carry the mappings.
  mapAsset.source = withShiftedMappings(
    assetText(mapAsset.source),
    lineEdits,
    precomputed,
  );
}

/**
 * `map` with its columns shifted. A new object, assigned back to the chunk:
 * rolldown hands the next hook the map it was given, and `toString` and
 * `toUrl` must serialise the shifted mappings, not the original ones.
 */
function withShiftedSourceMap(
  map: Rolldown.SourceMap,
  lineEdits: ReadonlyMap<number, readonly ColumnEdit[]>,
): Rolldown.SourceMap {
  const shifted: Rolldown.SourceMap = {
    ...map,
    mappings: shiftMappingColumns(map.mappings, lineEdits),
    toString: () => JSON.stringify(shifted),
    toUrl: () =>
      `data:application/json;charset=utf-8;base64,${Buffer.from(JSON.stringify(shifted), "utf-8").toString("base64")}`,
  };
  return shifted;
}

/** One replacement, on one line of the ORIGINAL code, in UTF-16 columns. */
export interface ColumnEdit {
  readonly column: number;
  readonly removed: number;
  readonly inserted: number;
}

export interface AsciiRewrite {
  readonly code: string;
  /** Edits per original line index, in column order. */
  readonly lineEdits: ReadonlyMap<number, readonly ColumnEdit[]>;
}

const NON_ASCII_RE = /[\u0080-\uffff]/g;
const HAS_NON_ASCII_RE = /[\u0080-\uffff]/;
const WHITESPACE_RE = /\s/;
const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const LINE_SEPARATOR = 0x2028;
const PARAGRAPH_SEPARATOR = 0x2029;
const BACKSLASH = 0x5c;
const DOUBLE_QUOTE = 0x22;
const PRINTABLE_ASCII_MIN = 0x20;
const PRINTABLE_ASCII_MAX = 0x7e;
const HIGH_SURROGATE_MIN = 0xd800;
const HIGH_SURROGATE_MAX = 0xdbff;
const LOW_SURROGATE_MIN = 0xdc00;
const LOW_SURROGATE_MAX = 0xdfff;

type SpanKind = "literal" | "raw" | "regex";

interface Span {
  readonly start: number;
  readonly end: number;
  readonly kind: SpanKind;
}

interface LiteralScan {
  readonly spans: readonly Span[];
  /**
   * Whether the chunk binds or assigns the bare name `RegExp` anywhere, or
   * could at run time through `with` or a direct `eval`.
   */
  readonly bindsRegExp: boolean;
}

/**
 * The rewrite of `code`, or `null` when it is already ASCII. Throws when
 * `code` - or the rewrite - does not parse.
 */
export function escapeNonAsciiJavaScript(
  code: string,
  filename: string,
): AsciiRewrite | null {
  NON_ASCII_RE.lastIndex = 0;
  if (!NON_ASCII_RE.test(code)) return null;
  const { spans, bindsRegExp } = scanLiterals(code, filename);
  if (bindsRegExp) refuseRegExpConstructions(code, filename, spans);
  const lineStarts = lineStartOffsets(code);
  const parts: string[] = [];
  const lineEdits = new Map<number, ColumnEdit[]>();
  let copiedThrough = 0;
  let spanIndex = 0;
  NON_ASCII_RE.lastIndex = 0;
  for (
    let match = NON_ASCII_RE.exec(code);
    match !== null;
    match = NON_ASCII_RE.exec(code)
  ) {
    const offset = match.index;
    const unit = code.charCodeAt(offset);
    if (unit === LINE_SEPARATOR || unit === PARAGRAPH_SEPARATOR) continue;
    while (spanIndex < spans.length && spans[spanIndex].end <= offset) {
      spanIndex += 1;
    }
    const inSpan = spanIndex < spans.length && spans[spanIndex].start <= offset;
    const span = spans[spanIndex];
    if (inSpan && span.kind === "raw") continue;
    const { start, end, text } = replacementAt(
      code,
      offset,
      inSpan ? span : null,
    );
    NON_ASCII_RE.lastIndex = end;
    parts.push(code.slice(copiedThrough, start), text);
    copiedThrough = end;
    const line = lineIndexOf(lineStarts, start);
    const edits = lineEdits.get(line) ?? [];
    edits.push({
      column: start - lineStarts[line],
      removed: end - start,
      inserted: text.length,
    });
    lineEdits.set(line, edits);
  }
  if (lineEdits.size === 0) return null;
  parts.push(code.slice(copiedThrough));
  const rewritten = parts.join("");
  const reparsed = parseSync(filename, rewritten);
  if (reparsed.errors.length > 0) {
    throw new Error(
      `ascii-only-output: ${filename} does not parse after escaping: ${reparsed.errors[0].message}`,
    );
  }
  return { code: rewritten, lineEdits };
}

/**
 * Fails when a regex literal would become a construction in a chunk that
 * binds or assigns `RegExp`: there the construction could resolve to that
 * binding, where the literal always makes a built-in `RegExp`.
 */
function refuseRegExpConstructions(
  code: string,
  filename: string,
  spans: readonly Span[],
): void {
  for (const span of spans) {
    if (span.kind !== "regex") continue;
    if (!HAS_NON_ASCII_RE.test(code.slice(span.start, span.end))) continue;
    throw new Error(
      `ascii-only-output: ${filename} binds or assigns the name RegExp, or can through \`with\` or a direct \`eval\`, so its regular expression literal at offset ${span.start} cannot become a RegExp construction. Rename that binding, or escape the character in the source.`,
    );
  }
}

interface Replacement {
  /** First code unit replaced: an escaping backslash, when one is folded in. */
  readonly start: number;
  /** One past the last code unit replaced. */
  readonly end: number;
  readonly text: string;
}

/** How the character at `offset` is rewritten, inside `span` or outside any. */
function replacementAt(
  code: string,
  offset: number,
  span: Span | null,
): Replacement {
  const unit = code.charCodeAt(offset);
  if (span !== null && span.kind === "regex") {
    return {
      start: span.start,
      end: span.end,
      text: regExpConstruction(code.slice(span.start, span.end)),
    };
  }
  if (span !== null) {
    const start = escapedByBackslash(code, offset, span.start)
      ? offset - 1
      : offset;
    return { start, end: offset + 1, text: unicodeEscape(unit) };
  }
  if (isSurrogatePairAt(code, offset)) {
    return {
      start: offset,
      end: offset + 2,
      text: codePointEscape(code.codePointAt(offset) ?? unit),
    };
  }
  return {
    start: offset,
    end: offset + 1,
    text: WHITESPACE_RE.test(code[offset]) ? " " : unicodeEscape(unit),
  };
}

/**
 * A regular expression literal as a construction with the same pattern text
 * and flags. The parentheses keep it one primary expression wherever the
 * literal stood: `return/—/.test(s)` becomes `return(new RegExp(...)).test(s)`.
 */
function regExpConstruction(literal: string): string {
  const close = literal.lastIndexOf("/");
  const pattern = asciiStringLiteral(literal.slice(1, close));
  const flags = literal.slice(close + 1);
  return flags === ""
    ? `(new RegExp(${pattern}))`
    : `(new RegExp(${pattern},${asciiStringLiteral(flags)}))`;
}

/** `text` as a double-quoted string literal that is printable ASCII. */
function asciiStringLiteral(text: string): string {
  let body = "";
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit === BACKSLASH || unit === DOUBLE_QUOTE) {
      body += `\\${text[index]}`;
    } else if (unit < PRINTABLE_ASCII_MIN || unit > PRINTABLE_ASCII_MAX) {
      body += unicodeEscape(unit);
    } else {
      body += text[index];
    }
  }
  return `"${body}"`;
}

function unicodeEscape(unit: number): string {
  return `\\u${unit.toString(16).padStart(4, "0")}`;
}

function codePointEscape(codePoint: number): string {
  return `\\u{${codePoint.toString(16)}}`;
}

function isSurrogatePairAt(code: string, offset: number): boolean {
  const high = code.charCodeAt(offset);
  const low = code.charCodeAt(offset + 1);
  return (
    high >= HIGH_SURROGATE_MIN &&
    high <= HIGH_SURROGATE_MAX &&
    low >= LOW_SURROGATE_MIN &&
    low <= LOW_SURROGATE_MAX
  );
}

/** An odd run of backslashes right before `offset`, within the literal. */
function escapedByBackslash(
  code: string,
  offset: number,
  literalStart: number,
): boolean {
  let backslashes = 0;
  for (
    let index = offset - 1;
    index >= literalStart && code.charCodeAt(index) === BACKSLASH;
    index -= 1
  ) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

/**
 * Where the literals are: strings and untagged template text are `literal`;
 * regular expressions are `regex`; the text of a tagged template is `raw`.
 * Sorted, non-overlapping. Also whether the chunk binds or assigns the name
 * `RegExp`, which a regex construction would then resolve to.
 */
function scanLiterals(code: string, filename: string): LiteralScan {
  const parsed = parseSync(filename, code);
  if (parsed.errors.length > 0) {
    throw new Error(
      `ascii-only-output: ${filename} does not parse: ${parsed.errors[0].message}`,
    );
  }
  const spans: Span[] = [];
  const rawStarts = new Set<number>();
  let bindsRegExp = false;
  const bindsIn = (pattern: NamePattern | null): void => {
    if (pattern !== null && namesRegExp(pattern)) bindsRegExp = true;
  };
  const bindsFunction = (node: ESTree.Function): void => {
    bindsIn(node.id);
    for (const param of node.params) bindsIn(param);
  };
  new Visitor({
    VariableDeclarator: (node) => bindsIn(node.id),
    FunctionDeclaration: bindsFunction,
    FunctionExpression: bindsFunction,
    ArrowFunctionExpression: (node) => {
      for (const param of node.params) bindsIn(param);
    },
    ClassDeclaration: (node) => bindsIn(node.id),
    ClassExpression: (node) => bindsIn(node.id),
    CatchClause: (node) => bindsIn(node.param),
    ImportSpecifier: (node) => bindsIn(node.local),
    ImportDefaultSpecifier: (node) => bindsIn(node.local),
    ImportNamespaceSpecifier: (node) => bindsIn(node.local),
    AssignmentExpression: (node) => bindsIn(node.left),
    ForInStatement: (node) => {
      if (node.left.type !== "VariableDeclaration") bindsIn(node.left);
    },
    ForOfStatement: (node) => {
      if (node.left.type !== "VariableDeclaration") bindsIn(node.left);
    },
    UpdateExpression: (node) => bindsIn(node.argument),
    // Either can put a `RegExp` in scope at run time that no declaration
    // shows: a `with` object's property, or a `var` that sloppy direct
    // `eval` declares in the calling function.
    WithStatement: () => {
      bindsRegExp = true;
    },
    CallExpression: (node) => {
      // `(eval)(...)` is still a direct eval; `(0, eval)(...)` is not.
      let callee = node.callee;
      while (callee.type === "ParenthesizedExpression") {
        callee = callee.expression;
      }
      if (callee.type === "Identifier" && callee.name === "eval") {
        bindsRegExp = true;
      }
    },
    TaggedTemplateExpression(node) {
      for (const quasi of node.quasi.quasis) rawStarts.add(quasi.start);
    },
    TemplateElement(node) {
      spans.push({
        start: node.start,
        end: node.end,
        kind: rawStarts.has(node.start) ? "raw" : "literal",
      });
    },
    Literal(node) {
      if ("regex" in node) {
        spans.push({ start: node.start, end: node.end, kind: "regex" });
      } else if (typeof node.value === "string") {
        spans.push({ start: node.start, end: node.end, kind: "literal" });
      }
    },
  }).visit(parsed.program);
  return {
    spans: spans.sort((left, right) => left.start - right.start),
    bindsRegExp,
  };
}

/** Anything that can bind or assign a name: a declaration's or parameter's pattern, or an assignment target. */
type NamePattern =
  | ESTree.BindingPattern
  | ESTree.BindingRestElement
  | ESTree.ParamPattern
  | ESTree.AssignmentTarget
  | ESTree.AssignmentTargetMaybeDefault
  | ESTree.AssignmentTargetRest
  | ESTree.SimpleAssignmentTarget;

/** Whether `pattern` binds or assigns the bare name `RegExp`, however deep. */
function namesRegExp(pattern: NamePattern): boolean {
  switch (pattern.type) {
    case "Identifier":
      return pattern.name === "RegExp";
    case "AssignmentPattern":
      return namesRegExp(pattern.left);
    case "RestElement":
      return namesRegExp(pattern.argument);
    case "TSParameterProperty":
      return namesRegExp(pattern.parameter);
    case "ArrayPattern":
      for (const element of pattern.elements) {
        if (element !== null && namesRegExp(element)) return true;
      }
      return false;
    case "ObjectPattern":
      for (const property of pattern.properties) {
        if (
          namesRegExp(
            property.type === "RestElement"
              ? property.argument
              : property.value,
          )
        ) {
          return true;
        }
      }
      return false;
    default:
      // A member expression or a TypeScript wrapper assigns no bare name.
      return false;
  }
}

/**
 * Where each line of `code` starts, by ECMAScript's line terminators: LF, CR,
 * CRLF (one break), U+2028 and U+2029. That is how rolldown numbers a map's
 * lines - a separator kept in a tagged template starts a new `mappings` line -
 * so counting LF alone would put every edit after one on the wrong line.
 */
function lineStartOffsets(code: string): readonly number[] {
  const starts = [0];
  for (let index = 0; index < code.length; index += 1) {
    const unit = code.charCodeAt(index);
    if (unit === CARRIAGE_RETURN && code.charCodeAt(index + 1) === LINE_FEED) {
      continue;
    }
    if (
      unit === LINE_FEED ||
      unit === CARRIAGE_RETURN ||
      unit === LINE_SEPARATOR ||
      unit === PARAGRAPH_SEPARATOR
    ) {
      starts.push(index + 1);
    }
  }
  return starts;
}

function lineIndexOf(lineStarts: readonly number[], offset: number): number {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (lineStarts[middle] <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}

function withShiftedMappings(
  source: string,
  lineEdits: ReadonlyMap<number, readonly ColumnEdit[]>,
  precomputed: PrecomputedMapShift | null,
): string {
  const map: unknown = JSON.parse(source);
  if (
    typeof map !== "object" ||
    map === null ||
    !("mappings" in map) ||
    typeof map.mappings !== "string"
  ) {
    return source;
  }
  const mappings =
    precomputed !== null && map.mappings === precomputed.originalMappings
      ? precomputed.shiftedMappings
      : shiftMappingColumns(map.mappings, lineEdits);
  return JSON.stringify({
    ...map,
    mappings,
  });
}

/**
 * `mappings` with every generated column moved to where its character sits
 * after the edits on its line. A column inside a replaced range lands on the
 * start of its replacement.
 *
 * Only the first VLQ field of each segment is the generated-column delta; the
 * remaining fields (source index, original line/column, name index) are copied
 * verbatim, and the sorted `edits` cursor advances monotonically in O(N + M).
 */
export function shiftMappingColumns(
  mappings: string,
  lineEdits: ReadonlyMap<number, readonly ColumnEdit[]>,
): string {
  if (lineEdits.size === 0 || mappings.length === 0) return mappings;
  const lines = mappings.split(";");
  return lines
    .map((line, lineIndex) => {
      const edits = lineEdits.get(lineIndex);
      if (edits === undefined || edits.length === 0 || line.length === 0) {
        return line;
      }
      return shiftLineSegments(line, edits);
    })
    .join(";");
}

function shiftLineSegments(line: string, edits: readonly ColumnEdit[]): string {
  const out: string[] = [];
  let previousColumn = 0;
  let previousShifted = 0;
  let editIndex = 0;
  let delta = 0;
  let segStart = 0;
  while (segStart < line.length) {
    const comma = line.indexOf(",", segStart);
    const segEnd = comma === -1 ? line.length : comma;
    const { deltaColumn, restStart } = decodeFirstVlqField(
      line,
      segStart,
      segEnd,
    );
    const column = previousColumn + deltaColumn;
    if (column < previousColumn) {
      editIndex = 0;
      delta = 0;
    }
    previousColumn = column;
    while (editIndex < edits.length) {
      const edit = edits[editIndex];
      if (edit.column >= column || column < edit.column + edit.removed) break;
      delta += edit.inserted - edit.removed;
      editIndex += 1;
    }
    const current = editIndex < edits.length ? edits[editIndex] : undefined;
    const shifted =
      current !== undefined && current.column < column
        ? current.column + delta
        : column + delta;
    const shiftedDelta = shifted - previousShifted;
    previousShifted = shifted;
    out.push(
      restStart < segEnd
        ? `${encodeVlqInt(shiftedDelta)}${line.slice(restStart, segEnd)}`
        : encodeVlqInt(shiftedDelta),
    );
    if (comma === -1) break;
    segStart = comma + 1;
  }
  return out.join(",");
}

const BASE64 =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_DIGITS = (() => {
  const table = new Int8Array(128).fill(-1);
  for (let index = 0; index < BASE64.length; index += 1) {
    table[BASE64.charCodeAt(index)] = index;
  }
  return table;
})();

function vlqDigitAt(line: string, index: number): number {
  const code = line.charCodeAt(index);
  const digit = code < 128 ? BASE64_DIGITS[code] : -1;
  if (digit < 0) {
    throw new Error(`ascii-only-output: bad VLQ digit ${line[index]}`);
  }
  return digit;
}

function decodeFirstVlqField(
  line: string,
  segStart: number,
  segEnd: number,
): { readonly deltaColumn: number; readonly restStart: number } {
  let value = 0;
  let shift = 0;
  let cursor = segStart;
  while (cursor < segEnd) {
    const digit = vlqDigitAt(line, cursor);
    cursor += 1;
    value += (digit & 31) << shift;
    if ((digit & 32) !== 0) {
      shift += 5;
      continue;
    }
    let tailContinuation = false;
    for (let index = cursor; index < segEnd; index += 1) {
      tailContinuation = (vlqDigitAt(line, index) & 32) !== 0;
    }
    if (tailContinuation) {
      throw new Error("ascii-only-output: truncated VLQ segment");
    }
    return {
      deltaColumn: (value & 1) === 1 ? -(value >>> 1) : value >>> 1,
      restStart: cursor,
    };
  }
  throw new Error("ascii-only-output: truncated VLQ segment");
}

function encodeVlqInt(signed: number): string {
  let out = "";
  let value = signed < 0 ? (-signed << 1) | 1 : signed << 1;
  do {
    let digit = value & 31;
    value >>>= 5;
    if (value > 0) digit |= 32;
    out += BASE64[digit];
  } while (value > 0);
  return out;
}
