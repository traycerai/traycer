import type { HtmlSource } from "./html-source";
import { pageText, type PageTextPiece } from "./page-text";
import {
  joinText,
  passageFinder,
  SEARCHED_PAGE_MAX_CHARS,
  textDigest,
  type FindPassage,
  type FoundPassage,
  type JoinedText,
  type Passage,
} from "./passages";
import type { HtmlElement, HtmlTextNode } from "./types";

/**
 * A passage as a part of one element. A page on show has it there while that
 * element has the same text and the same words stand beside the passage. The
 * text of both is one stretch of the page's, as `joinText` reads it, with the
 * character on each side: what stands there can make another word of the last.
 * It is told by its length and digest, as it can be the whole page.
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

interface SearchedPage {
  readonly page: JoinedText<HtmlTextNode>;
  readonly digestOf: (first: number, last: number) => number;
  readonly find: FindPassage<PageTextPiece>;
  readonly located: Map<string, LocatedPassage | null>;
}
const searched = new WeakMap<HtmlSource, SearchedPage>();

function searchedPage(source: HtmlSource): SearchedPage {
  const pieces =
    source.text.length > SEARCHED_PAGE_MAX_CHARS
      ? []
      : Array.from(pageText(source.document));
  const { text, starts } = joinText(pieces, SEARCHED_PAGE_MAX_CHARS);
  const digests = new Map<string, number>();
  return {
    page: {
      text,
      starts: new Map(Array.from(starts, ([{ node }, start]) => [node, start])),
    },
    // Most passages of a page are in few elements.
    digestOf: (first, last) => {
      const key = `${String(first)}:${String(last)}`;
      const digest = digests.get(key) ?? textDigest(text.slice(first, last));
      digests.set(key, digest);
      return digest;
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
  { page, digestOf }: SearchedPage,
  { start, end, from, to }: FoundPassage<PageTextPiece>,
): PassagePlace | null {
  const element = elementAround(start.piece, end.piece);
  if (element === null) return null;
  const startOf = ({ node }: PageTextPiece): number =>
    page.starts.get(node) ?? 0;
  const own = Array.from(pageText(element)).filter(({ text }) => text !== "");
  const elementStart = startOf(own[0]);
  const lastOwn = own[own.length - 1];
  const elementEnd = startOf(lastOwn) + lastOwn.text.length;
  // There is always a line feed before the first text and after the last.
  const first = Math.min(elementStart, startOf(from.piece) + from.at) - 1;
  const last = Math.max(elementEnd, startOf(to.piece) + to.at) + 1;
  return {
    marker:
      element.tagName === "body" ? null : (element.startTag?.start ?? null),
    length: last - first,
    digest: digestOf(first, last),
    elementStart: elementStart - first,
    elementEnd: elementEnd - first,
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
  let page = searched.get(source);
  if (page === undefined) {
    page = searchedPage(source);
    searched.set(source, page);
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
