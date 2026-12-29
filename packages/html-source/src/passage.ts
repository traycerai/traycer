import type { HtmlSource } from "./html-source";
import { pageText, type PageTextPiece } from "./page-text";
import {
  passageFinder,
  SEARCHED_PAGE_MAX_CHARS,
  type FindPassage,
  type FoundPassage,
  type Passage,
} from "./passages";
import type { HtmlElement } from "./types";

/**
 * A passage as a part of one element. A page on show has it there while that
 * element has the same text and the same words stand beside the passage.
 */
export interface PassagePlace {
  /** Where the element's start tag is in the file. Null for the page's body. */
  readonly marker: number | null;
  /** All text of the element, and what is beside it of the words that stand
   * beside the passage. */
  readonly text: string;
  /** Where the element's text is in `text`. */
  readonly elementStart: number;
  readonly elementEnd: number;
  /** Where the passage is in `text`. */
  readonly start: number;
  readonly end: number;
}

export interface LocatedPassage {
  /**
   * Where it starts in the page's file, to order passages by: an entity before
   * it in the same text counts as the character it stands for.
   */
  readonly offset: number;
  readonly place: PassagePlace;
}

interface SearchedPage {
  readonly text: string;
  readonly find: FindPassage<PageTextPiece>;
  readonly located: Map<string, LocatedPassage | null>;
}
const searched = new WeakMap<HtmlSource, SearchedPage>();

function searchedPage(source: HtmlSource): SearchedPage {
  const pieces =
    source.text.length > SEARCHED_PAGE_MAX_CHARS
      ? []
      : Array.from(pageText(source.document));
  return {
    text: pieces.map(({ text }) => text).join(""),
    find: passageFinder(pieces, SEARCHED_PAGE_MAX_CHARS),
    located: new Map(),
  };
}

/** The smallest element around both that a page on show can be asked for. */
function elementAround(
  start: PageTextPiece,
  end: PageTextPiece,
): HtmlElement | null {
  const around = new Set<HtmlElement>();
  for (let node = start.node.parent; node !== null; node = node.parent)
    around.add(node);
  let element = end.node.parent;
  while (
    element !== null &&
    !(
      around.has(element) &&
      (element.isUniqueSource || element.tagName === "body")
    )
  )
    element = element.parent;
  return element;
}

function placeOf(
  page: string,
  { start, end, from, to }: FoundPassage<PageTextPiece>,
): PassagePlace | null {
  const element = elementAround(start.piece, end.piece);
  if (element === null) return null;
  let elementStart = 0;
  let length = 0;
  for (const piece of pageText(element)) {
    if (piece.node === start.piece.node)
      elementStart = start.piece.start - piece.start;
    length = piece.start + piece.text.length;
  }
  const elementEnd = elementStart + length;
  const first = Math.min(elementStart, from.piece.start + from.at);
  const last = Math.max(elementEnd, to.piece.start + to.at);
  return {
    marker:
      element.tagName === "body" ? null : (element.startTag?.start ?? null),
    text: page.slice(first, last),
    elementStart: elementStart - first,
    elementEnd: elementEnd - first,
    start: start.piece.start + start.at - first,
    end: end.piece.start + end.at - first,
  };
}

/**
 * Where a passage that was kept from a page stands in its file, which may have
 * changed since. The page is read once, however many passages are looked for.
 */
export function locatePassage(
  source: HtmlSource,
  { quote, before, after }: Passage,
): LocatedPassage | null {
  let page = searched.get(source);
  if (page === undefined) {
    page = searchedPage(source);
    searched.set(source, page);
  }
  const key = JSON.stringify([quote, before, after]);
  let located = page.located.get(key);
  if (located === undefined) {
    const found = page.find({ quote, before, after }, "edited");
    const place = found === null ? null : placeOf(page.text, found);
    located =
      found === null || place === null
        ? null
        : {
            offset: found.start.piece.node.range.start + found.start.at,
            place,
          };
    page.located.set(key, located);
  }
  return located;
}
