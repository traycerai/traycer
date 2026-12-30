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

// Only the innermost delimiters can touch marked whitespace. Keep the
// references separate so a large single paragraph can still stream.
function markedSpaces(open: string, text: string, close: string) {
  const first =
    emphasis.test(open) && space.test(text[0]) ? reference(text[0]) : "";
  const last =
    emphasis.test(close) &&
    space.test(text[text.length - 1]) &&
    (!first || text.length > 1)
      ? reference(text[text.length - 1])
      : "";
  return { first, last };
}

function lastScalar(text: string) {
  return /.$/su.exec(text.slice(-2))?.[0] ?? "";
}
function firstScalar(text: string) {
  const code = text.codePointAt(0);
  return code === undefined ? "" : String.fromCodePoint(code);
}

function blocked(fence: string, inside: string, outside: string) {
  if (!outside || space.test(outside) || punctuation.test(outside))
    return false;
  return fence[0] === "_" || punctuation.test(inside);
}

function protect(text: string, atEnd: boolean) {
  const char = atEnd ? lastScalar(text) : firstScalar(text);
  const encoded = reference(char);
  if (encoded === char) return text;
  if (!atEnd) return encoded + text.slice(char.length);
  const before = text.slice(0, -char.length);
  // A literal backslash before a letter now faces an ampersand.
  let i = before.length;
  while (before[i - 1] === "\\") i--;
  return before + ((before.length - i) % 2 ? "\\" : "") + encoded;
}

const schemaOrder = ["**", "*", "~~", "["];

// Each entry pairs a written opening delimiter with its closing delimiter.
// Only plain text immediately outside a run may be replaced by a reference.
export function protectMarkEdges(
  parts: string[],
  ends: Map<number, number>,
  streaming: boolean,
) {
  const starts = new Map<number, number>();
  for (const [start, end] of ends) starts.set(end, start);
  const text = (i: number) => !ends.has(i) && !starts.has(i);
  const left = (i: number) => parts[i - 1] ?? "";
  const right = (i: number) => parts[i + 1] ?? "";

  function failures(start: number, end: number) {
    const fence = parts[start];
    let a = start,
      b = end;
    while (ends.has(a + 1) && parts[a + 1][0] === fence[0]) a++;
    while (starts.has(b - 1) && parts[b - 1][0] === fence[0]) b--;
    // GFM treats strike delimiters as words beside asterisks. Marked checks
    // the last UTF-16 unit before an opener, but the full scalar after a closer.
    return {
      before:
        text(start - 1) &&
        !(fence[0] === "*" && right(a) === "~~") &&
        blocked(fence, firstScalar(right(a)), left(start).slice(-1)),
      after:
        text(end + 1) &&
        !(fence[0] === "*" && left(b) === "~~") &&
        blocked(fence, lastScalar(left(b)), firstScalar(right(end))),
    };
  }

  function needsRepair(start: number, end: number, inner: number) {
    const edge = failures(start, end);
    if (emphasis.test(parts[start]) && (edge.before || edge.after)) return true;
    if (!emphasis.test(parts[inner])) return false;
    const first = firstScalar(right(inner));
    const last = lastScalar(left(end - (inner - start)));
    if (space.test(first) || space.test(last)) return true;
    // In GFM the tildes count as letters to the outer asterisks.
    // An inner closing run can then look like an opener, or vice versa.
    return (
      inner >= start + 2 &&
      parts[inner - 1] === "~~" &&
      parts[inner - 2].startsWith("*") &&
      parts[inner].startsWith("*") &&
      ((parts[inner].length > parts[inner - 2].length &&
        punctuation.test(first)) ||
        (punctuation.test(last) &&
          (!punctuation.test(first) ||
            parts[inner].length > parts[inner - 2].length)))
    );
  }

  for (const [start, end] of ends) {
    if (ends.get(start - 1) === end + 1 || ends.get(start + 1) !== end - 1)
      continue;
    // Try equal spans in canonical storage order first, then lexicographically
    // by that same rank. Code and autolinks must stay innermost.
    const pairs: { rank: number; open: string; close: string }[] = [];
    for (let i = start; ends.get(i) === end - (i - start); i++) {
      const rank = schemaOrder.indexOf(parts[i]);
      if (rank < 0) break;
      pairs.push({ rank, open: parts[i], close: parts[end - (i - start)] });
    }
    if (pairs.length < 2 || pairs.length > schemaOrder.length) continue;
    const inner = start + pairs.length - 1;
    if (!needsRepair(start, end, inner)) continue;
    const ordered = pairs.slice().sort((a, b) => a.rank - b.rank);
    function choose(depth: number): boolean {
      if (depth === ordered.length) return !needsRepair(start, end, inner);
      for (const pair of ordered) {
        if (parts.slice(start, start + depth).includes(pair.open)) continue;
        parts[start + depth] = pair.open;
        parts[end - depth] = pair.close;
        if (choose(depth + 1)) return true;
      }
      return false;
    }
    if (!choose(0))
      ordered.forEach((pair, i) => {
        parts[start + i] = pair.open;
        parts[end - i] = pair.close;
      });
  }

  if (streaming) {
    const i = ends.size;
    return markedSpaces(left(i), parts[i], right(i));
  }
  for (const [i, value] of parts.entries()) {
    if (!text(i)) continue;
    const { first, last } = markedSpaces(
      ends.has(i - 1) ? left(i) : "",
      value,
      starts.has(i + 1) ? right(i) : "",
    );
    if (first || last)
      parts[i] =
        first + value.slice(first ? 1 : 0, last ? -1 : undefined) + last;
    if (right(i) === "[" && parts[i].endsWith("!"))
      parts[i] = parts[i].slice(0, -1) + "\\!";
  }
  // A long close/reopen run, or a close between punctuation and a
  // following word or strike, can consume the next span. Separate them.
  for (const [end, start] of starts) {
    if (!parts[end].startsWith("*") || !ends.has(end + 1)) continue;
    const next = parts[end + 1];
    const inner = lastScalar(left(end));
    if (next === "~~" && punctuation.test(inner) && inner !== "~") {
      parts[start] = parts[end] = "_".repeat(parts[end].length);
    } else if (next.startsWith("*")) {
      let first = end;
      while (starts.has(first - 1) && parts[first - 1].startsWith("*")) first--;
      const after = right(end + 1);
      if (
        (first !== end && punctuation.test(lastScalar(left(first)))) ||
        (!punctuation.test(firstScalar(after)) &&
          (first !== end || punctuation.test(inner)))
      ) {
        const other = ends.get(end + 1);
        if (other !== undefined)
          parts[end + 1] = parts[other] = "_".repeat(next.length);
      }
    }
  }
  // A nested * and ** sum to three. When only one inner run can
  // face both ways, marked can pair it with the outer run instead.
  for (const [start, end] of ends) {
    if (!parts[start].startsWith("*") || !text(start - 1) || !text(end + 1))
      continue;
    const parent = ends.get(start - 2);
    if (
      parent === undefined ||
      parent !== end + 2 ||
      !parts[start - 2].startsWith("*")
    )
      continue;
    const before = lastScalar(left(start));
    const after = firstScalar(right(end));
    const opensOnly =
      space.test(before) ||
      (punctuation.test(before) &&
        !punctuation.test(firstScalar(right(start))));
    const closesOnly =
      space.test(after) ||
      (punctuation.test(after) && !punctuation.test(lastScalar(left(end))));
    if (opensOnly !== closesOnly && (opensOnly || parts[start] === "**"))
      parts[start] = parts[end] = "_".repeat(parts[start].length);
  }
  for (const [start, end] of ends) {
    if (!emphasis.test(parts[start])) continue;
    const { before, after } = failures(start, end);
    if (before) parts[start - 1] = protect(left(start), true);
    if (after) parts[end + 1] = protect(right(end), false);
  }
  return { first: "", last: "" };
}
