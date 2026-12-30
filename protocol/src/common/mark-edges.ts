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
function matches(source: string, expected: Run[]) {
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
        if (bits & bit || !visit(token.tokens, bits | bit, href, title))
          return false;
        continue;
      }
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
        run.title !== title
      )
        return false;
      let value: string;
      if (token.type === "text") {
        if (/&(?:#x|amp;|lt;|gt;|quot;)/i.test(token.text)) return false;
        value = decoded(token.text);
      } else if (token.type === "escape" || token.type === "codespan")
        value = token.text;
      else if (token.type === "br") value = "\n";
      else return false;
      if (!run.text.startsWith(value, offset)) return false;
      offset += value.length;
      if (offset === run.text.length) {
        index++;
        offset = 0;
      }
    }
    return true;
  }
  return (
    visit(new Lexer({ gfm: true }).inlineTokens(source), 0, null, null) &&
    index === expected.length
  );
}

const emphasisMarks = new Set(["bold", "italic", "strike"]);
const flankingPunctuation = Lexer.rules.inline.gfm.punctuation;
const delimiterOrEscape = /[*_~`\\\r\n\u2028\u2029]/;

function touchesSyntax(segment: Segment | undefined, left: boolean) {
  if (!segment) return false;
  return (
    segment.break ||
    segment.marks.length > 0 ||
    delimiterOrEscape.test(segment.text[left ? segment.text.length - 1 : 0])
  );
}

// Stars and tildes flank a nonspace, nonpunctuation inner edge regardless of outside prose.
// Marked excludes * and _ from its punctuation test. Treat those and adjacent syntax separately.
export function needsMarkCheck(
  text: string,
  marks: Segment["marks"],
  left: Segment | undefined,
  right: Segment | undefined,
) {
  if (!marks.length) return false;
  if (marks.length > 1) return marks.some((m) => emphasisMarks.has(m.type));
  if (!emphasisMarks.has(marks[0].type)) return false;
  if (
    touchesSyntax(left, true) ||
    touchesSyntax(right, false) ||
    // A closing angle can cause Marked to mask the entire span.
    (left?.text.endsWith("<") && right?.text.includes(">"))
  )
    return true;
  const last = lastScalar(text);
  return (
    flankingPunctuation.test(text) ||
    flankingPunctuation.test(last) ||
    delimiterOrEscape.test(text[0]) ||
    delimiterOrEscape.test(last) ||
    /[\r\n\u2028\u2029]/.test(text)
  );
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

// Try the original, then the two schema orders on equal spans. Only then
// try references and four whole-run delimiter choices, always from scratch.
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
  if (!fits(original)) return original;
  // With a single ASCII punctuation mark following ordinary words,
  // the opener cannot flank. Only the last letter needs protection.
  if (
    parts.length === 4 &&
    ends.get(1) === 3 &&
    emphasis.test(parts[1]) &&
    /^[a-zA-Z0-9][a-zA-Z0-9 ]*$/.test(parts[0]) &&
    /[a-zA-Z0-9]$/.test(parts[0]) &&
    /^[!?.,:]$/.test(parts[2]) &&
    original.length + 5 <= maxInlineUnits
  )
    return protect(parts[0], true) + original.slice(parts[0].length);
  const expected: Run[] = [];
  let units = 0;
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
    units +=
      s.text.length +
      1 +
      s.marks.length +
      (link?.href?.length ?? 0) +
      (link?.title?.length ?? 0);
  }
  const starts = new Set(ends.values());
  const leaves: number[] = [];
  let n = 0;
  for (let i = 0; i < parts.length; i++) {
    if (ends.has(i) || starts.has(i)) continue;
    const s = segments[n++];
    if (!s.break && !s.marks.some((m) => m.type === "code")) leaves.push(i);
  }
  const limit = Math.min(maxInlineUnits, units * 12);
  const simple = ends.size === 1 && leaves.length === segments.length;
  // A single isolated span gets its own allowance. Earlier paragraphs
  // cannot consume it. Charge complex runs by coalesced source, not retries.
  const key = JSON.stringify([inline(original), original, expected]);
  const prior = budget.decisions.get(key);
  if (prior !== undefined) return prior;
  if (!simple) {
    if (budget.remaining < limit * 8) return original;
    budget.remaining -= limit * 8;
  }
  // Each spelling is checked once, including when both schemas choose the same order.
  const seen = new Set<string>();
  function check(md: string) {
    if (seen.has(md) || !fits(md)) return false;
    seen.add(md);
    const body = inline(md);
    return (
      body.length <= limit &&
      fits(body) &&
      !/(^|[^\\])\n/.test(body) &&
      matches(body, expected)
    );
  }
  function attempt() {
    if (check(original)) return original;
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
      const md = join(sorted);
      if (check(md)) return md;
      if (order[0] === "**") canonical = sorted;
    }
    for (let v = 0; v < 5; v++) {
      const next = canonical.slice();
      repair(next, ends, leaves, v);
      const md = join(next);
      if (check(md)) return md;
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
