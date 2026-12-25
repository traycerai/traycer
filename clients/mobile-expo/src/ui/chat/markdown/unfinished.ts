/** Where a link that has no address yet points. Nothing opens it. */
export const INCOMPLETE_LINK = "streamdown:incomplete-link";

interface Opener {
  /** `*`, `_` or `~`, or `[` for a link. */
  readonly mark: string;
  count: number;
  readonly at: number;
}

const FENCE = /^[ \t]*(?:(?:[-*+>]|\d{1,9}[.)])[ \t]+)*(`{3,}|~{3,})/;
const ITEM = /^[ \t]*(?:>[ \t]*)*(?:[-*+]|\d{1,9}[.)])[ \t]+/;
const HEADING = /^[ \t]*(?:>[ \t]*)*#{1,6}[ \t]+/;
const ROW = /^[ \t]*(?:>[ \t]*)*\|/;
/** A box that says whether a task is done, partly typed. */
const PART_BOX = /^(\[[ xX]?)$/;
const PART_TAG =
  /<\/?(?:[a-z][a-z\d-]*(?:\s+[\w:-]+=(?:"[^"]*"|'[^']*'|[^\s"'>]+))*(?:\s+[\w:-]*(?:=(?:"[^"]*|'[^']*|[^\s"'>]*))?)?\s*)?$/i;

const isSpace = (letter: string) => letter === "" || /\s/.test(letter);
const isPunctuation = (letter: string) => /[\p{P}\p{S}]/u.test(letter);

/** Where the paragraph, item, heading or cell that is being written begins. */
function leafStart(text: string): number {
  let start = 0;
  let at = 0;
  for (const line of text.split("\n")) {
    const lead = ITEM.exec(line) ?? HEADING.exec(line);
    if (!line.trim()) start = at + line.length;
    else if (lead) start = at + lead[0].length;
    else if (ROW.test(line)) {
      const cell = /(?:^|[^\\])\|(?=[^|]*$)/.exec(line);
      start = at + (cell ? cell.index + cell[0].length : 0);
    }
    at += line.length + 1;
  }
  return start;
}

function insideFence(text: string): boolean {
  let fence = "";
  for (const line of text.split("\n")) {
    const mark = FENCE.exec(line)?.[1] ?? "";
    if (!fence) fence = mark;
    else if (mark.startsWith(fence) && line.trim().endsWith(mark)) fence = "";
  }
  return fence !== "";
}

/**
 * The end of a text that is still arriving, closed so it draws as what it will
 * be: bold words are bold from their first letter, and a marker with nothing
 * after it yet is left out.
 */
export function closeUnfinished(text: string): string {
  if (insideFence(text)) return text;
  const start = leafStart(text);
  const before = text.slice(0, start);
  let words = text.slice(start);
  // Leaving out one marker can uncover another: `**` and then a backtick.
  for (;;) {
    const closed = closeWords(words);
    if (closed.cut === null) return before + closed.text;
    words = words.slice(0, closed.cut);
  }
}

type Closed =
  | { readonly cut: number }
  | { readonly cut: null; readonly text: string };

function closeWords(text: string): Closed {
  if (PART_BOX.test(text)) return { cut: 0 };
  // The first letter of a picture.
  if (/(?:^|\s)!$/.test(text)) return { cut: text.length - 1 };
  const openers: Opener[] = [];
  const closed = (end: string, code: string): Closed => {
    const closers = openers
      .toReversed()
      .map(({ mark, count }) =>
        mark === "[" ? `](${INCOMPLETE_LINK})` : mark.repeat(count),
      )
      .join("");
    const kept = closers && !code ? end.trimEnd() : end;
    return { cut: null, text: kept + code + closers };
  };

  let at = 0;
  while (at < text.length) {
    const letter = text[at];
    if (letter === "\\") {
      if (!text.slice(at + 1).trim()) return { cut: at };
      at += 2;
    } else if (letter === "`") {
      const run = /^`+/.exec(text.slice(at))?.[0] ?? letter;
      const from = at + run.length;
      if (from === text.length) return { cut: at };
      const end = closingTicks(text, from, run.length);
      if (end === null) {
        // Part of a longer closing run has come.
        const part = /`+$/.exec(text)?.[0].length ?? 0;
        const inner = text.slice(0, text.length - part);
        return closed(inner, run);
      }
      at = end;
    } else if (letter === "<") {
      const part = PART_TAG.exec(text.slice(at));
      if (part?.index === 0) return { cut: at };
      at++;
    } else if (letter === "[") {
      if (/^\[\^[^\]\s]*$/.test(text.slice(at))) return { cut: at };
      // `list[0]` and `call(a[, b])` are no links.
      if (!/[\p{L}\p{N}]/u.test(text[at - 1] ?? "")) {
        if (at + 1 === text.length) return { cut: at };
        openers.push({ mark: "[", count: 1, at });
      }
      at++;
    } else if (letter === "]") {
      const index = openers.findLastIndex(({ mark }) => mark === "[");
      if (index < 0) {
        at++;
        continue;
      }
      const opener = openers[index];
      const picture = text[opener.at - 1] === "!";
      // Words in brackets at the very end are far more often a link to come.
      const bare = text.slice(opener.at, at + 1);
      if (at + 1 === text.length && !/^\[(?:\^.*|[ xX]?)\]$/s.test(bare)) {
        if (picture) return { cut: opener.at - 1 };
        openers.length = index + 1;
        return closed(text.slice(0, at), "");
      }
      if (text[at + 1] !== "(") {
        // A reference, or only brackets.
        openers.length = index;
        at++;
        continue;
      }
      const end = addressEnd(text, at + 1);
      if (end === null) {
        if (picture) return { cut: opener.at - 1 };
        // What was opened inside the words is never closed: it is text.
        openers.length = index + 1;
        return closed(text.slice(0, at), "");
      }
      openers.length = index;
      at = end;
    } else if (letter === "*" || letter === "_" || letter === "~") {
      let count = 1;
      while (text[at + count] === letter) count++;
      const end = at + count;
      const previous = text[at - 1] ?? "";
      const next = text[end] ?? "";
      const left =
        !isSpace(next) &&
        (!isPunctuation(next) || isSpace(previous) || isPunctuation(previous));
      const right =
        !isSpace(previous) &&
        (!isPunctuation(previous) || isSpace(next) || isPunctuation(next));
      const word = letter === "_";
      const opens = left && (!word || !right || isPunctuation(previous));
      const closes = right && (!word || !left || isPunctuation(next));
      if (end === text.length) {
        const waiting = openers.findLast(({ mark }) => mark === letter);
        // Half of a closing pair, or an opener with no words yet.
        if (waiting && closes && waiting.count > count) return { cut: at };
        if (!closes && (isSpace(previous) || isPunctuation(previous)))
          return { cut: at };
      }
      // One is allowed too, but `~30` for "about" is what people write.
      if (letter === "~" && count !== 2) {
        at = end;
        continue;
      }
      let rest = count;
      while (closes && rest > 0) {
        const index = openers.findLastIndex(({ mark }) => mark === letter);
        // A link's words close nothing outside them.
        if (index < 0 || openers.slice(index).some(({ mark }) => mark === "["))
          break;
        const used = Math.min(rest, openers[index].count);
        if (letter === "~" && used !== openers[index].count) break;
        openers[index].count -= used;
        rest -= used;
        openers.length = openers[index].count ? index + 1 : index;
      }
      if (opens && rest > 0) openers.push({ mark: letter, count: rest, at });
      at = end;
    } else at++;
  }
  // Brackets that never got an address are often only brackets.
  const picture = openers.find(
    ({ mark, at: from }) => mark === "[" && text[from - 1] === "!",
  );
  return picture ? { cut: picture.at - 1 } : closed(text, "");
}

/** Past the run of exactly `count` ticks that closes a code span. */
function closingTicks(text: string, from: number, count: number) {
  for (const run of text.slice(from).matchAll(/`+/g))
    if (run[0].length === count) return from + run.index + count;
  return null;
}

/** Past the bracket that ends a link's address, which may hold brackets. */
function addressEnd(text: string, from: number): number | null {
  let depth = 0;
  for (let at = from; at < text.length; at++) {
    if (text[at] === "\\") at++;
    else if (text[at] === "(") depth++;
    else if (text[at] === ")" && --depth === 0) return at + 1;
    else if (text[at] === "\n") return at;
  }
  return null;
}
