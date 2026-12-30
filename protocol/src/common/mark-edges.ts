import { Lexer, type Token } from "marked";

// Bit n is set when both readers decode the numeric reference for
// U+0080 + n unchanged. Generated from the scalar round-trip and checked
// against the readers in artifact-mark-edges.test.ts.
const unchangedC1 = 0x2001a002;

const punctuation = /[\p{P}\p{S}]/u;
const space = /\s/u;
const emphasis = /^[*~_]+$/;

function reference(char: string): string {
  const value = char.codePointAt(0);
  // HTML rewrites NUL and some C1 controls. Preserve the original text there.
  if (!value || (value >= 0xd800 && value <= 0xdfff)) return char;
  if (value >= 128 && value <= 159 && !(unchangedC1 & (1 << (value - 128))))
    return char;
  return "&#" + value + ";";
}

function lastScalar(text: string) {
  const end = text.length - 1;
  const unit = text.charCodeAt(end);
  if (unit >= 0xdc00 && unit <= 0xdfff)
    return /.$/su.exec(text.slice(-2))?.[0] ?? "";
  return text.charAt(end);
}
function firstScalar(text: string) {
  const code = text.codePointAt(0);
  return code === undefined ? "" : String.fromCodePoint(code);
}

function blocked(fence: string, inside: string, outside: string) {
  return (
    !!outside &&
    !space.test(outside) &&
    !punctuation.test(outside) &&
    (fence.startsWith("_") || punctuation.test(inside))
  );
}

function afterText(text: string, end: number, encoded: string) {
  let i = end;
  while (text[i - 1] === "\\") i--;
  return (end - i) % 2 !== 0 ? "\\" + encoded : encoded;
}

function markedSpaces(open: string, value: string, close: string) {
  const first =
    emphasis.test(open) && space.test(value[0]) ? reference(value[0]) : "";
  const n = value.length - 1;
  const last =
    emphasis.test(close) && space.test(value[n]) && (!first || n > 0)
      ? afterText(value, n, reference(value[n]))
      : "";
  return { first, last };
}

function protect(value: string, atEnd: boolean) {
  const char = atEnd ? lastScalar(value) : firstScalar(value);
  const encoded = reference(char);
  if (char === encoded) return value;
  if (!atEnd) return encoded + value.slice(char.length);
  const end = value.length - char.length;
  return value.slice(0, end) + afterText(value, end, encoded);
}

interface Segment {
  text: string;
  marks: { type: string; href: string | null; title: string | null }[];
  break?: boolean;
}

// A stream of text with the same marks compares equal regardless of
// storage order or where the tokenizer split off escapes.
interface Run {
  text: string;
  flags: number;
  href: string | null;
  title: string | null;
}
const hardBreak = 32;
const flags: Record<string, number> = {
  bold: 1,
  italic: 2,
  strike: 4,
  code: 8,
  link: 16,
};
function decoded(value: string) {
  return value.replace(/&#(\d{1,7});/g, (s, digits: string) => {
    const n = Number(digits);
    if (n > 0x10ffff) return s;
    const c = String.fromCodePoint(n);
    return reference(c) === c ? s : c;
  });
}
function compareInline(source: string, expected: Run[]) {
  // A mismatch can precede an unsupported token. Visit the rest of the
  // spelling before deciding that we can try a different one.
  let mismatch = false;
  let index = 0,
    offset = 0;
  function visit(
    tokens: Token[] | undefined,
    bits: number,
    href: string | null,
    title: string | null,
  ): boolean {
    if (!tokens) return false;
    for (const token of tokens) {
      if (token.type === "link") {
        if (
          href !== null ||
          !visit(
            token.tokens,
            bits | flags.link,
            token.href,
            token.title || null,
          )
        )
          return false;
        continue;
      }
      if (
        token.type === "strong" ||
        token.type === "em" ||
        token.type === "del"
      ) {
        const bit =
          token.type === "strong"
            ? flags.bold
            : token.type === "em"
              ? flags.italic
              : flags.strike;
        if (bits & bit) mismatch = true;
        if (!visit(token.tokens, bits | bit, href, title)) return false;
        continue;
      }
      let value: string;
      if (token.type === "text") {
        if (/&(?:#x|amp;|lt;|gt;|quot;)/i.test(token.text)) return false;
        value = decoded(token.text);
      } else if (token.type === "escape" || token.type === "codespan")
        value = token.text;
      else if (token.type === "br") value = "\n";
      else return false;
      if (mismatch) continue;
      const run = expected[index];
      const mask =
        token.type === "codespan"
          ? bits | flags.code
          : token.type === "br"
            ? hardBreak
            : bits;
      if (
        !run ||
        run.flags !== mask ||
        run.href !== href ||
        run.title !== title ||
        !run.text.startsWith(value, offset)
      ) {
        mismatch = true;
        continue;
      }
      offset += value.length;
      if (offset === run.text.length) {
        index++;
        offset = 0;
      }
    }
    return true;
  }
  if (!visit(new Lexer({ gfm: true }).inlineTokens(source), 0, null, null))
    return "unsupported";
  return !mismatch && index === expected.length ? "exact" : "mismatch";
}

const emphasisMarks = new Set(["bold", "italic", "strike"]);
const wordEdge = /^[\p{L}\p{N}]/u;

// Isolated words have no edge space, punctuation or touching delimiters
// to repair. Keep their existing spelling regardless of surrounding syntax.
export function needsMarkCheck(segments: Segment[]) {
  if (
    !segments.some(({ marks }) => marks.some((m) => emphasisMarks.has(m.type)))
  )
    return false;
  return segments.some(({ marks, text }, i) => {
    if (/[\n\r\u2028\u2029]/.test(text)) return true;
    if (!marks.length) return false;
    return (
      marks.length !== 1 ||
      !emphasisMarks.has(marks[0].type) ||
      (i > 0 && segments[i - 1].marks.length > 0) ||
      !wordEdge.test(text) ||
      !wordEdge.test(lastScalar(text))
    );
  });
}

export class MarkBudget {
  remaining = 262144;
  // Rendering a list again with its chosen marker must reuse its decisions.
  readonly decisions = new Map<string, string>();
}

export const maxInlineUnits = 2048;
export const maxDelimiterCharacters = 96;
// Count the actual syntax, including closers, escaped and ambiguous runs.
// A length limit alone leaves Marked repeatedly scanning long suffixes.
function fits(md: string) {
  return (
    md.length <= maxInlineUnits &&
    (md.match(/[*~_`[\]<>]/g)?.length ?? 0) <= maxDelimiterCharacters
  );
}

function repair(
  parts: string[],
  ends: Map<number, number>,
  leaves: number[],
  variant: number,
) {
  const starts = new Set(ends.values());
  const source = parts.slice();
  for (const [i, j] of ends) {
    const mark = source[i];
    if (!mark.startsWith("*")) continue;
    if (
      (variant === 1 && starts.has(i - 1) && source[i - 1].startsWith("*")) ||
      (variant === 2 && mark === "*") ||
      (variant === 3 && mark === "**") ||
      (variant === 4 && source[j + 1] === "~~" && ends.has(j + 1))
    )
      parts[i] = parts[j] = "_".repeat(mark.length);
  }
  const writable = new Set(leaves);
  for (const i of leaves) {
    const v = parts[i];
    const { first, last } = markedSpaces(
      ends.has(i - 1) ? parts[i - 1] : "",
      v,
      starts.has(i + 1) ? parts[i + 1] : "",
    );
    if (first || last)
      parts[i] = first + v.slice(first ? 1 : 0, last ? -1 : undefined) + last;
  }
  for (const [start, end] of ends) {
    const fence = parts[start];
    if (!emphasis.test(fence)) continue;
    let a = start,
      b = end;
    while (ends.has(a + 1) && parts[a + 1][0] === fence[0]) a++;
    while (starts.has(b - 1) && parts[b - 1][0] === fence[0]) b--;
    if (
      writable.has(start - 1) &&
      blocked(fence, firstScalar(parts[a + 1]), parts[start - 1].slice(-1))
    )
      parts[start - 1] = protect(parts[start - 1], true);
    if (
      writable.has(end + 1) &&
      blocked(fence, lastScalar(parts[b - 1]), firstScalar(parts[end + 1]))
    )
      parts[end + 1] = protect(parts[end + 1], false);
  }
}

// Keep the original unless both readers recover the same text, marks and
// targets in this container and a second write preserves the new bytes.
export function protectMarkEdges(
  segments: Segment[],
  parts: string[],
  ends: Map<number, number>,
  budget: MarkBudget,
  inline: (source: string) => string,
) {
  function join(values: string[]) {
    const copy = values.slice();
    for (const i of ends.keys())
      if (copy[i] === "[" && copy[i - 1]?.endsWith("!"))
        copy[i - 1] = copy[i - 1].slice(0, -1) + "\\!";
    return copy.join("");
  }
  const original = join(parts);
  const markdown = checkedSpelling(
    segments,
    parts,
    ends,
    budget,
    inline,
    original,
    join,
  );
  return { markdown, repaired: markdown !== original };
}

function checkedSpelling(
  segments: Segment[],
  parts: string[],
  ends: Map<number, number>,
  budget: MarkBudget,
  inline: (source: string) => string,
  original: string,
  join: (parts: string[]) => string,
) {
  // Containers trim line ends, expand tabs and can read a final
  // backslash or spaces as a break before inline parsing begins.
  if (
    /^\s/.test(segments[0].text) ||
    /\s$/.test(segments[segments.length - 1].text) ||
    /^\s|[\\\s]$|\t/.test(original) ||
    !fits(original)
  )
    return original;

  // Charge complex runs by coalesced source, not retries. A replay can
  // still reuse its reservation, even when the page allowance is spent.
  let units = 0;
  let simple = ends.size === 1;
  for (const s of segments) {
    units += s.text.length + 1 + s.marks.length;
    if (s.break) simple = false;
    for (const mark of s.marks) {
      if (mark.type === "code") simple = false;
      if (mark.type === "link")
        units += (mark.href?.length ?? 0) + (mark.title?.length ?? 0);
    }
  }
  const limit = Math.min(maxInlineUnits, units * 12);
  const charge = simple ? 0 : limit * 8;
  if (budget.remaining < charge && !budget.decisions.size) return original;

  const expected: Run[] = [];
  for (const s of segments) {
    // The host resolves raw references even inside inline code. Angle
    // autolinks can enclose multiple segments and have no editable body.
    if (
      /(?:spec|ticket|story|review|epic|chat|terminal-agent|execution|file|workflow):|@|[\r\u2028\u2029]/.test(
        s.text,
      ) ||
      s.marks.some(
        (m) =>
          m.type === "autolink" ||
          /[\n\r\u2028\u2029]/.test((m.href ?? "") + (m.title ?? "")),
      ) ||
      [firstScalar(s.text), lastScalar(s.text)].some(
        (c) => c && reference(c) === c,
      )
    )
      return original;
    const link = s.marks.find((m) => m.type === "link");
    const bits = s.break
      ? hardBreak
      : s.marks.reduce((n, m) => n | flags[m.type], 0);
    expected.push({
      text: s.text,
      flags: bits,
      href: link?.href ?? null,
      title: link?.title || null,
    });
  }
  const key = JSON.stringify([inline(original), original, expected]);
  const prior = budget.decisions.get(key);
  if (prior !== undefined) return prior;
  if (budget.remaining < charge) return original;
  budget.remaining -= charge;

  // Each spelling is checked once, including when both schemas choose the same order.
  const seen = new Set<string>();
  // Only a supported mismatch allows another attempt.
  function check(md: string): string | null {
    if (seen.has(md)) return null;
    if (!fits(md)) return original;
    seen.add(md);
    const body = inline(md);
    if (body.length > limit || !fits(body)) return original;
    // Both document readers can consume an ordered marker (including
    // letters and Roman numerals) before the inline lexer sees the line.
    if (/^ {0,3}(?:\d+|[a-z]{1,2}|[ivxlcdm]+)[.)](?= |$)/im.test(body))
      return original;
    const result = compareInline(body, expected);
    if (result === "unsupported") return original;
    if (result === "mismatch") return null;
    // The readers disagree about bare line feeds. A repair can encode
    // one as marked whitespace but cannot leave one in the new spelling.
    // Only an odd run of backslashes makes a line feed a hard break.
    return /(^|[^\\])(?:\\\\)*\n/.test(body) ? original : md;
  }
  function attempt() {
    if (check(original) !== null) return original;
    let canonical = parts;
    for (const order of [
      ["**", "*", "~~", "["],
      ["[", "**", "*", "~~"],
    ]) {
      const sorted = parts.slice();
      for (const [i, j] of ends) {
        if (ends.get(i - 1) === j + 1) continue;
        const group: number[] = [];
        for (
          let k = i;
          ends.get(k) === j - (k - i) && order.includes(parts[k]);
          k++
        )
          group.push(k);
        group.sort((a, b) => order.indexOf(parts[a]) - order.indexOf(parts[b]));
        for (const [k, from] of group.entries()) {
          sorted[i + k] = parts[from];
          sorted[j - k] = parts[j - (from - i)];
        }
      }
      const accepted = check(join(sorted));
      if (accepted !== null) return accepted;
      if (order[0] === "**") canonical = sorted;
    }
    const starts = new Set(ends.values());
    const leaves: number[] = [];
    let n = 0;
    for (let i = 0; i < parts.length; i++) {
      if (ends.has(i) || starts.has(i)) continue;
      const s = segments[n++];
      if (!s.break && !s.marks.some((m) => m.type === "code")) leaves.push(i);
    }
    for (let v = 0; v < 5; v++) {
      const next = canonical.slice();
      repair(next, ends, leaves, v);
      const accepted = check(join(next));
      if (accepted !== null) return accepted;
    }
    return original;
  }
  let result: string;
  try {
    result = attempt();
  } catch {
    return original;
  }
  budget.decisions.set(key, result);
  return result;
}
