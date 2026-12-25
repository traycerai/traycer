import { createContext, use, useMemo, type ReactNode } from "react";
import { findTextMatches } from "@traycer/protocol/common/find-text";
import { FOUND, type Inline } from "./types";

export interface FindSearch {
  /** "" finds nothing. */
  readonly query: string;
  readonly matchCase: boolean;
}

const FindContext = createContext<FindSearch>({ query: "", matchCase: false });

/** Marks `value` wherever Markdown below shows it. "" marks nothing. */
export function MarkdownFindProvider({
  value: query,
  matchCase,
  children,
}: {
  value: string;
  matchCase: boolean;
  children: ReactNode;
}) {
  const search = useMemo(() => ({ query, matchCase }), [matchCase, query]);
  return <FindContext value={search}>{children}</FindContext>;
}

export function useFindSearch(): FindSearch {
  return use(FindContext);
}

export interface Piece {
  readonly text: string;
  readonly found: boolean;
}

/**
 * Cuts each text where a match begins or ends. The texts are read as one, so a
 * match may run over several. `null` when there is none.
 */
export function foundPieces(
  texts: readonly string[],
  { query, matchCase }: FindSearch,
): readonly (readonly Piece[])[] | null {
  if (!query.trim()) return null;
  const matches = findTextMatches(texts.join(""), query, matchCase);
  if (!matches.length) return null;
  let at = 0;
  let next = 0;
  return texts.map((text) => {
    const pieces: Piece[] = [];
    const end = at + text.length;
    while (at < end) {
      while (
        next < matches.length &&
        matches[next].offset + matches[next].length <= at
      )
        next++;
      const match = matches.at(next);
      const found = match !== undefined && match.offset <= at;
      const stop = !match
        ? end
        : Math.min(end, found ? match.offset + match.length : match.offset);
      pieces.push({
        text: text.slice(text.length - (end - at)).slice(0, stop - at),
        found,
      });
      at = stop;
    }
    return pieces;
  });
}

export function markFound(
  inlines: readonly Inline[],
  search: FindSearch,
): readonly Inline[] {
  const cut = foundPieces(
    inlines.map((part) => part.text),
    search,
  );
  if (!cut) return inlines;
  return inlines.flatMap((part, index): Inline[] => {
    const pieces = cut[index];
    if (!pieces.some((piece) => piece.found)) return [part];
    // A name is one thing: it is marked as a whole.
    if (part.kind === "mention")
      return [{ ...part, marks: part.marks | FOUND }];
    return pieces.map(({ text, found }) => ({
      ...part,
      text,
      marks: found ? part.marks | FOUND : part.marks,
    }));
  });
}
