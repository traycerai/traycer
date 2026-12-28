import { toHtmlSource, type HtmlSource } from "./html-source";
import type { HtmlChild, HtmlElement, HtmlTextNode } from "./types";

/** A quote, and the words on each side of it where it was read. */
export interface Passage {
  readonly quote: string;
  /** "" where the quote starts the page. */
  readonly before: string;
  /** "" where the quote ends the page. */
  readonly after: string;
}

export interface LocatedPassage {
  /** The closest element around the quote's start with a start tag of its own. */
  readonly element: HtmlElement;
  /**
   * The part of the quote that is in the element, and where it is in the
   * element's text with each run of white space read as one space.
   */
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/**
 * Elements whose text is not part of the page's running text. A caller that
 * reads the words around a quote from a live page leaves out the same ones.
 */
export const TEXT_OUTSIDE_PASSAGES =
  "script,style,template,noscript,title,textarea,iframe,xmp";
const OUTSIDE = new Set(TEXT_OUTSIDE_PASSAGES.split(","));

/**
 * What a browser and a file can differ in for the same words: white space and
 * line breaks, characters nobody sees, and the case a style gives them.
 */
const NOT_COMPARED =
  /[\s\p{Cc}\p{Default_Ignorable_Code_Point}\u2800\uFFF9-\uFFFB]/gu;

function compared(text: string): string {
  return (
    text
      .replace(NOT_COMPARED, "")
      // Upper case first: a style makes "SS" of "ß".
      .toUpperCase()
      .toLowerCase()
      // Lower case depends on what follows for this letter alone.
      .replace(/ς/g, "σ")
  );
}

/** Fewer than this can stand beside another quote by chance: "one" ends "gone". */
const SIDE_MIN_CHARS = 16;

/** A quote of about six words tells its place when the words around it changed. */
const QUOTE_MIN_CHARS = 32;

interface PageText {
  /** What was looked for before in this tree, and found. */
  readonly located: Map<string, LocatedPassage | null>;
  readonly text: string;
  /** Each text node with some of it, in order, and where its part starts. */
  readonly nodes: readonly {
    readonly node: HtmlTextNode;
    readonly start: number;
  }[];
}

const pageTexts = new WeakMap<HtmlElement[], PageText>();

/** Read once for each tree, however many passages are looked for. */
function pageTextOf({ document }: HtmlSource): PageText {
  const known = pageTexts.get(document.elements);
  if (known !== undefined) return known;
  const chunks: string[] = [];
  const nodes: { node: HtmlTextNode; start: number }[] = [];
  let length = 0;
  const pending: HtmlChild[] = [...document.children].reverse();
  for (let child = pending.pop(); child; child = pending.pop()) {
    if (child.kind === "text") {
      const chunk = compared(child.value);
      if (chunk === "") continue;
      nodes.push({ node: child, start: length });
      chunks.push(chunk);
      length += chunk.length;
    } else if (child.kind === "element" && !OUTSIDE.has(child.tagName)) {
      for (let index = child.children.length - 1; index >= 0; index--) {
        pending.push(child.children[index]);
      }
    }
  }
  const read = { located: new Map(), text: chunks.join(""), nodes };
  pageTexts.set(document.elements, read);
  return read;
}

/** Where `part` is in `text`; null for nowhere and for more than one place. */
function onlyPlace(text: string, part: string): number | null {
  const place = text.indexOf(part);
  return place === -1 || text.indexOf(part, place + 1) !== -1 ? null : place;
}

function placeOf(text: string, passage: Passage): number | null {
  const quote = compared(passage.quote);
  if (quote === "") return null;
  const before = compared(passage.before);
  const after = compared(passage.after);
  const whole = onlyPlace(text, before + quote + after);
  if (whole !== null) return whole + before.length;
  // The words around it were edited, so the page's only such quote could be
  // another one, unless it is long or the words on one side still stand there.
  const alone = onlyPlace(text, quote);
  if (alone === null) return null;
  const follows =
    before.length >= SIDE_MIN_CHARS &&
    alone >= before.length &&
    text.startsWith(before, alone - before.length);
  const precedes =
    after.length >= SIDE_MIN_CHARS &&
    text.startsWith(after, alone + quote.length);
  return quote.length >= QUOTE_MIN_CHARS || follows || precedes ? alone : null;
}

/** The node with the compared character at `place`, and where it is in it. */
function positionOf(
  { nodes }: PageText,
  place: number,
): { readonly node: HtmlTextNode; readonly at: number; readonly end: number } {
  let low = 0;
  let high = nodes.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (nodes[middle].start <= place) low = middle;
    else high = middle - 1;
  }
  const { node, start } = nodes[low];
  let at = 0;
  let length = start;
  for (const character of node.value) {
    length += compared(character).length;
    if (length > place) return { node, at, end: at + character.length };
    at += character.length;
  }
  return { node, at, end: at };
}

function closestAround(node: HtmlTextNode): HtmlElement | null {
  let element = node.parent;
  while (
    element !== null &&
    (element.startTag === null || !element.isUniqueSource)
  ) {
    element = element.parent;
  }
  return element;
}

/** Every text in the element, as `textContent` reads them. */
function textsIn(element: HtmlElement): readonly HtmlTextNode[] {
  const texts: HtmlTextNode[] = [];
  const pending: HtmlChild[] = [...element.children].reverse();
  for (let child = pending.pop(); child; child = pending.pop()) {
    if (child.kind === "text") texts.push(child);
    else if (child.kind === "element" && child.tagName !== "template") {
      for (let index = child.children.length - 1; index >= 0; index--) {
        pending.push(child.children[index]);
      }
    }
  }
  return texts;
}

function locate(page: PageText, passage: Passage): LocatedPassage | null {
  const place = placeOf(page.text, passage);
  if (place === null) return null;
  const first = positionOf(page, place);
  const last = positionOf(page, place + compared(passage.quote).length - 1);
  const element = closestAround(first.node);
  if (element === null) return null;
  let content = "";
  let from = 0;
  let to: number | null = null;
  for (const node of textsIn(element)) {
    if (node === first.node) from = content.length + first.at;
    if (node === last.node) to = content.length + last.end;
    content += node.value;
  }
  const lengthTo = (end: number) => spaced(content.slice(0, end)).length;
  const start = lengthTo(from);
  const text = spaced(content.slice(from, to ?? content.length)).trimEnd();
  return { element, start, end: start + text.length, text };
}

function spaced(text: string): string {
  return text.replace(/\s+/g, " ").trimStart();
}

/**
 * The one place in the page where the quote stands with the words around it,
 * compared without white space, line breaks and case. Null when there is no
 * such place or more than one: part of a passage is never taken for it.
 */
export function locatePassage(
  source: string | HtmlSource,
  passage: Passage,
): LocatedPassage | null {
  const page = pageTextOf(toHtmlSource(source));
  const key = JSON.stringify([passage.quote, passage.before, passage.after]);
  const known = page.located.get(key);
  if (known !== undefined) return known;
  const located = locate(page, passage);
  page.located.set(key, located);
  return located;
}
