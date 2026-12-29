import type { HtmlSource } from "./html-source";
import { pageText, type PageTextPiece } from "./page-text";
import {
  passageFinder,
  SEARCHED_PAGE_MAX_CHARS,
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
  readonly passage: Passage;
}

function finderIn(html: string): FindPassage<PageTextPiece> {
  const pieces = html.length > SEARCHED_PAGE_MAX_CHARS ? null : pageText(html);
  return pieces === null
    ? () => null
    : passageFinder(pieces, SEARCHED_PAGE_MAX_CHARS);
}

function located(
  find: FindPassage<PageTextPiece>,
  passage: Passage,
  edited: boolean,
): LocatedPassage | null {
  const found = find(passage, edited);
  if (found === null) return null;
  const { start, before, after } = found;
  return {
    offset: start.piece.offset + start.at,
    passage: { quote: passage.quote, before, after },
  };
}

/** The one place where the quote stands with the words on both sides of it. */
export function findPassage(
  html: string,
  passage: Passage,
): LocatedPassage | null {
  return located(finderIn(html), passage, false);
}

interface SearchedPage {
  readonly find: FindPassage<PageTextPiece>;
  readonly located: Map<string, LocatedPassage | null>;
}
const searched = new WeakMap<HtmlSource, SearchedPage>();

/**
 * `findPassage` for a page that may have changed since the passage was read
 * from it. The page is read once, however many passages are looked for.
 */
export function locatePassage(
  source: HtmlSource,
  passage: Passage,
): LocatedPassage | null {
  let page = searched.get(source);
  if (page === undefined) {
    page = { find: finderIn(source.text), located: new Map() };
    searched.set(source, page);
  }
  const key = JSON.stringify([passage.quote, passage.before, passage.after]);
  let place = page.located.get(key);
  if (place === undefined) {
    place = located(page.find, passage, true);
    page.located.set(key, place);
  }
  return place;
}
