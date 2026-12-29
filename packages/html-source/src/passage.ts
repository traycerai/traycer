import type { HtmlSource } from "./html-source";
import { pageText, type PageTextPiece } from "./page-text";
import {
  passageFinder,
  SEARCHED_PAGE_MAX_CHARS,
  type CountedPassage,
  type FindPassage,
  type Passage,
} from "./passages";

export interface LocatedPassage {
  /**
   * Where it starts in the page's file, to order passages by: an entity before
   * it in the same text counts as the character it stands for.
   */
  readonly offset: number;
  /** The quote with the words that are beside it in the page now. */
  readonly passage: CountedPassage;
}

interface SearchedPage {
  readonly find: FindPassage<PageTextPiece>;
  readonly located: Map<string, LocatedPassage | null>;
}
const searched = new WeakMap<HtmlSource, SearchedPage>();

function searchedPage(html: string): SearchedPage {
  const pieces = html.length > SEARCHED_PAGE_MAX_CHARS ? null : pageText(html);
  return {
    find:
      pieces === null
        ? () => null
        : passageFinder(pieces, SEARCHED_PAGE_MAX_CHARS),
    located: new Map(),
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
    page = searchedPage(source.text);
    searched.set(source, page);
  }
  const key = JSON.stringify([quote, before, after]);
  let place = page.located.get(key);
  if (place === undefined) {
    const found = page.find({ quote, before, after }, "edited");
    place =
      found === null
        ? null
        : {
            offset: found.start.piece.offset + found.start.at,
            passage: {
              quote,
              before: found.before,
              after: found.after,
              quoteCount: found.quoteCount,
            },
          };
    page.located.set(key, place);
  }
  return place;
}
