import type { HtmlSource } from "./html-source";
import { pageText, type PageTextPiece } from "./page-text";
import {
  joinText,
  passageFinder,
  pastUnseen,
  SEARCHED_PAGE_MAX_CHARS,
  textDigest,
  type FindPassage,
  type FoundPassage,
  type JoinedText,
  type Passage,
} from "./passages";
import type { HtmlReading } from "./source-tree";
import type { HtmlElement, HtmlTextNode } from "./types";

/**
 * A passage as a part of one element. A page on show has it there while that
 * element has the same text and the same words stand beside the passage. The
 * text of both is one stretch of the page's, as `joinText` reads it, up to the
 * first character on each side that is seen or white space: another one there
 * can make another word of the last. It is told by its length and digest, as it
 * can be the whole page.
 */
export interface PassagePlace {
  /** Where the element's start tag is in the file. Null for the page's body. */
  readonly marker: number | null;
  readonly length: number;
  readonly digest: number;
  /** Where all of the element's own text is in the stretch. */
  readonly elementStart: number;
  readonly elementEnd: number;
  /** Where the passage is in the stretch. */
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

interface TextRange {
  readonly start: number;
  readonly end: number;
}

interface SearchedPage {
  readonly page: JoinedText<HtmlTextNode>;
  readonly digestOf: (first: number, last: number) => number;
  /** Where all of an element's own text is in the page's. */
  readonly ownTextOf: (element: HtmlElement) => TextRange;
  readonly find: FindPassage<PageTextPiece>;
  readonly located: Map<string, LocatedPassage | null>;
}
/** Kept by the tree and not by the source, which can let go of its tree. */
const searched = new WeakMap<HtmlReading, SearchedPage>();

function searchedPage({ document }: HtmlReading): SearchedPage {
  const pieces = Array.from(pageText(document));
  const joined = joinText(pieces, SEARCHED_PAGE_MAX_CHARS);
  const { text } = joined;
  const starts = new Map(
    Array.from(joined.starts, ([{ node }, start]) => [node, start]),
  );
  const digests = new Map<string, number>();
  const ownTexts = new Map<HtmlElement, TextRange>();
  return {
    page: { text, starts },
    // Most passages of a page are in few elements.
    digestOf: (first, last) => {
      const key = `${String(first)}:${String(last)}`;
      const digest = digests.get(key) ?? textDigest(text.slice(first, last));
      digests.set(key, digest);
      return digest;
    },
    ownTextOf: (element) => {
      const known = ownTexts.get(element);
      if (known !== undefined) return known;
      const own = Array.from(pageText(element)).filter(
        (piece) => piece.text !== "",
      );
      const last = own[own.length - 1];
      const range = {
        start: starts.get(own[0].node) ?? 0,
        end: (starts.get(last.node) ?? 0) + last.text.length,
      };
      ownTexts.set(element, range);
      return range;
    },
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
  { page, digestOf, ownTextOf }: SearchedPage,
  { start, end, from, to }: FoundPassage<PageTextPiece>,
): PassagePlace | null {
  const element = elementAround(start.piece, end.piece);
  if (element === null) return null;
  const startOf = ({ node }: PageTextPiece): number =>
    page.starts.get(node) ?? 0;
  const own = ownTextOf(element);
  const first = pastUnseen(
    page.text,
    Math.min(own.start, startOf(from.piece) + from.at),
    "before",
  );
  const last = pastUnseen(
    page.text,
    Math.max(own.end, startOf(to.piece) + to.at),
    "after",
  );
  if (first === null || last === null) return null;
  return {
    marker:
      element.tagName === "body" ? null : (element.startTag?.start ?? null),
    length: last - first,
    digest: digestOf(first, last),
    elementStart: own.start - first,
    elementEnd: own.end - first,
    start: startOf(start.piece) + start.at - first,
    end: startOf(end.piece) + end.at - first,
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
  if (source.text.length > SEARCHED_PAGE_MAX_CHARS) return null;
  const { reading } = source;
  let page = searched.get(reading);
  if (page === undefined) {
    page = searchedPage(reading);
    searched.set(reading, page);
  }
  const key = JSON.stringify([quote, before, after]);
  let located = page.located.get(key);
  if (located === undefined) {
    const found = page.find({ quote, before, after }, "edited");
    const place = found === null ? null : placeOf(page, found);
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
