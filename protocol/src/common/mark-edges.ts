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
  return /.$/su.exec(text.slice(-2))?.[0] ?? "";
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

// The streaming path hasn't escaped the source yet. It will double all but
// the last backslash before a letter or space. The stack path already has.
function afterText(text: string, end: number, raw: boolean, encoded: string) {
  let i = end;
  while (text[i - 1] === "\\") i--;
  return (raw ? i < end : (end - i) % 2 !== 0) ? "\\" + encoded : encoded;
}

function markedSpaces(
  open: string,
  value: string,
  close: string,
  raw: boolean,
) {
  const first =
    emphasis.test(open) && space.test(value[0]) ? reference(value[0]) : "";
  const n = value.length - 1;
  const last =
    emphasis.test(close) && space.test(value[n]) && (!first || n > 0)
      ? afterText(value, n, raw, reference(value[n]))
      : "";
  return { first, last };
}

function protect(value: string, atEnd: boolean) {
  const char = atEnd ? lastScalar(value) : firstScalar(value);
  const encoded = reference(char);
  if (char === encoded) return value;
  if (!atEnd) return encoded + value.slice(char.length);
  const end = value.length - char.length;
  return value.slice(0, end) + afterText(value, end, false, encoded);
}

const schemaOrder = ["**", "*", "~~", "["];
function flag(mark: string) {
  if (mark === "**" || mark === "__") return 1;
  if (mark === "*" || mark === "_") return 2;
  if (mark === "~~") return 4;
  if (mark === "[") return 8;
  return 0;
}

// Keep both flanking characters, including escapes, around a word standing
// for the interior. Neither code contents nor destinations take part in
// emphasis pairing. The probe stays small even for a file-sized paragraph.
function sample(text: string) {
  const first = firstScalar(text),
    last = lastScalar(text);
  // A supplementary character must retain both UTF-16 units. Marked
  // inspects only the last one on the left of an opener.
  const edge = (c: string) => (c.length === 1 && punctuation.test(c) ? "?" : c);
  const a = first === "\\" ? "\\?" : edge(first);
  const b = last === "\\" ? "\\?" : edge(last);
  return a + "q" + b;
}

const tokenFlags = new Map([
  ["strong", 1],
  ["em", 2],
  ["del", 4],
  ["link", 8],
]);

// Each text segment contributes exactly one word containing q. Any raw
// delimiter left in a text token means pairing failed, even if the words
// themselves picked up the expected marks.
function matchingPrefix(tokens: Token[], expected: number[]) {
  let index = 0;
  function visit(nodes: Token[], marks: number): boolean {
    for (const token of nodes) {
      if ("tokens" in token && token.tokens) {
        const bit = tokenFlags.get(token.type);
        if (!bit || !visit(token.tokens, marks | bit)) return false;
      } else {
        if (token.type === "text" && /[*_~]/.test(token.raw)) return false;
        if (token.raw.includes("q")) {
          if (expected[index] !== marks) return false;
          index++;
        }
      }
    }
    return true;
  }
  return visit(tokens, 0) ? index : Math.min(index, expected.length - 1);
}

interface Span {
  start: number;
  open: string;
  close: string;
  rank: number;
}

function* permutations(group: Span[]): Generator<Span[]> {
  if (group.length === 1) {
    yield group;
    return;
  }
  for (const first of group) {
    for (const rest of permutations(group.filter((x) => x !== first)))
      yield [first, ...rest];
  }
}

// Try the existing spelling first. For a failed run try equal spans in
// schema order, then lexicographically by that rank. Only after exhausting
// working orders do we add references or change delimiter families.
export function protectMarkEdges(
  parts: string[],
  ends: Map<number, number>,
  streaming: boolean,
) {
  const starts = new Map<number, number>();
  for (const [start, end] of ends) starts.set(end, start);
  const spaces = decide(parts, ends, starts, streaming);
  // Reordering a link can put its opening bracket directly after a bang.
  for (const start of ends.keys()) {
    if (parts[start] === "[" && parts[start - 1]?.endsWith("!"))
      parts[start - 1] = parts[start - 1].slice(0, -1) + "\\!";
  }
  return spaces;
}
function decide(
  parts: string[],
  ends: Map<number, number>,
  starts: Map<number, number>,
  streaming: boolean,
) {
  const empty = { first: "", last: "" };
  const text = (i: number) => !ends.has(i) && !starts.has(i);
  const leaves: number[] = [];
  let hasEmphasis = false;
  for (let i = 0; i < parts.length; i++) {
    if (ends.has(i) && emphasis.test(parts[i])) hasEmphasis = true;
    if (!text(i)) continue;
    leaves.push(i);
  }
  if (!hasEmphasis) return empty;
  const expected: number[] = [];
  const groups: Span[][] = [];
  const switches: number[] = [];
  let active = 0;
  for (let i = 0; i < parts.length; i++) {
    const end = ends.get(i),
      start = starts.get(i);
    if (end !== undefined) {
      active |= flag(parts[i]);
      if (ends.get(i - 1) === end + 1) continue;
      const group: Span[] = [];
      for (let j = i; ends.get(j) === end - (j - i); j++) {
        const rank = schemaOrder.indexOf(parts[j]);
        if (rank < 0) break;
        group.push({
          start: j,
          rank,
          open: parts[j],
          close: parts[end - (j - i)],
        });
      }
      if (group.length > 1 && group.length <= schemaOrder.length)
        groups.push(group.sort((a, b) => a.rank - b.rank));
    } else if (start !== undefined) active &= ~flag(parts[start]);
    else expected.push(active);
  }
  const original = parts.slice();
  const at = (i: number) => parts[i] ?? "";
  let prefix = 0;
  function works() {
    let source = "";
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (text(i)) source += sample(part);
      else if (part.startsWith("`")) source += "`";
      else if (part.startsWith("]")) source += "](h)";
      else if (part === "<" || part === ">") source += "?";
      else source += part;
    }
    prefix = matchingPrefix(
      new Lexer({ gfm: true }).inlineTokens(source),
      expected,
    );
    return prefix === leaves.length;
  }
  if (works()) return empty;
  // A substituted control would lose data. Keep the entire original run.
  for (const i of leaves) {
    for (const c of [firstScalar(at(i)), lastScalar(at(i))])
      if (c && reference(c) === c) return empty;
  }
  function order(group: Span[], choice: Span[]) {
    const first = Math.min(...group.map((s) => s.start));
    for (const [i, span] of choice.entries()) {
      parts[first + i] = span.open;
      const end = ends.get(first + i);
      if (end !== undefined) parts[end] = span.close;
    }
  }
  const choices = groups.map((group) => Array.from(permutations(group)));
  function arrange(n: number) {
    for (let i = groups.length - 1; i >= 0; i--) {
      const list = choices[i];
      order(groups[i], list[n % list.length]);
      n = Math.floor(n / list.length);
    }
  }
  // Bound permutations across disjoint groups. A single equal span
  // has at most four movable marks (24 orders).
  const limit = Math.max(1, Math.floor(1024 / parts.length));
  const count = choices.reduce(
    (n, list) => Math.min(limit, n * list.length),
    1,
  );
  if (groups.length)
    for (let n = 0; n < count; n++) {
      arrange(n);
      if (works()) return empty;
    }
  let spaces = empty;
  function repair() {
    for (const i of leaves) {
      const value = original[i];
      spaces = markedSpaces(at(i - 1), value, at(i + 1), streaming);
      const { first, last } = spaces;
      parts[i] =
        first || last
          ? first + value.slice(first ? 1 : 0, last ? -1 : undefined) + last
          : value;
    }
    for (const [start, end] of ends) {
      const fence = parts[start];
      if (!emphasis.test(fence)) continue;
      let a = start,
        b = end;
      while (ends.has(a + 1) && at(a + 1)[0] === fence[0]) a++;
      while (starts.has(b - 1) && at(b - 1)[0] === fence[0]) b--;
      if (
        text(start - 1) &&
        blocked(fence, firstScalar(at(a + 1)), at(start - 1).slice(-1))
      )
        parts[start - 1] = protect(at(start - 1), true);
      if (
        text(end + 1) &&
        blocked(fence, lastScalar(at(b - 1)), firstScalar(at(end + 1)))
      )
        parts[end + 1] = protect(at(end + 1), false);
    }
    return works();
  }
  for (let n = 0; n < count; n++) {
    arrange(n);
    if (repair()) return spaces;
  }
  arrange(0);
  for (const start of ends.keys())
    if (parts[start].startsWith("*")) switches.push(start);
  switches.sort((a, b) => b - a);
  function alternate(i: number, alternate: boolean) {
    const end = ends.get(i);
    if (end !== undefined)
      parts[i] = parts[end] = (alternate ? "_" : "*").repeat(parts[i].length);
  }
  // Separate close/reopen runs along the entire chain. Each delimiter
  // pair can meet at most one succeeding pair at its closing edge.
  function color(first: boolean, avoidStrike: boolean) {
    for (const i of switches) {
      const end = ends.get(i);
      if (end === undefined) continue;
      const next = at(end + 1);
      const mirror = ends.has(end + 1) && emphasis.test(next) && next !== "~~";
      const besideStrike = next === "~~" || at(i - 1) === "~~";
      alternate(
        i,
        mirror ? !next.startsWith("_") : (besideStrike && avoidStrike) || first,
      );
    }
  }
  // Use a whole-chain assignment on longer runs instead of enumerating
  // 2^n possible spellings. Validate it with the same lexer as short runs.
  if (repair()) return spaces;
  let best = prefix;
  let saved = parts.slice();
  if (switches.length > 8) {
    for (const first of [true, false])
      for (const avoidStrike of [true, false]) {
        color(first, avoidStrike);
        if (repair()) return spaces;
        if (prefix > best) {
          best = prefix;
          saved = parts.slice();
        }
      }
  }
  for (const i of switches) alternate(i, saved[i].startsWith("_"));

  // At a bad join there can be an enclosing span and a pair on either
  // side. Only keep changes that extend the correctly read prefix.
  function improve(near: number[], from: number, left: number): boolean {
    if (left === 0) {
      repair();
      if (prefix <= best) return false;
      saved = parts.slice();
      best = prefix;
      return true;
    }
    for (let j = from; j <= near.length - left; j++) {
      const i = near[j];
      alternate(i, saved[i].startsWith("*"));
      if (improve(near, j + 1, left - 1)) return true;
      alternate(i, saved[i].startsWith("_"));
    }
    return false;
  }
  while (best < leaves.length) {
    const a = leaves[Math.max(best - 3, 0)];
    const b = leaves[Math.min(best + 3, leaves.length - 1)];
    const near = switches.filter((i) => i <= b && (ends.get(i) ?? -1) >= a);
    const prev = best;
    for (let size = 1; size <= 3 && prev === best; size++)
      improve(near, 0, size);
    if (best === leaves.length) return spaces;
    if (best === prev) break;
  }
  for (const [i, piece] of original.entries()) parts[i] = piece;
  return empty;
}
