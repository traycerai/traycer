import { Fragment, type ReactNode } from "react";
import { SEARCH_MATCH_CLASS } from "@/components/ui/search-match";
import { textMatchSegments, textSearchTerms } from "@/lib/text-match-segments";

/**
 * `text` with the words of `query` marked where they occur in it. One letter
 * marks nothing: it is in every row and answers none of them. A list that also
 * matches loosely (letters in order) shows no mark on such a row.
 */
export function MatchedText(props: {
  readonly text: string;
  readonly query: string;
  /**
   * The part of `text` to draw, for text drawn in two styles: a match that
   * runs across the seam is marked on both sides of it. `null` for all of it.
   */
  readonly part: { readonly from: number; readonly to: number } | null;
}): ReactNode {
  const { text } = props;
  const { from, to } = props.part ?? { from: 0, to: text.length };
  if (props.query.trim().length < 2) return text.slice(from, to);
  return textMatchSegments(text, textSearchTerms(props.query)).map(
    (segment) => {
      const shown = text.slice(
        Math.max(segment.start, from),
        Math.min(segment.start + segment.text.length, to),
      );
      if (shown === "") return null;
      return segment.match ? (
        <mark key={segment.start} className={SEARCH_MATCH_CLASS}>
          {shown}
        </mark>
      ) : (
        <Fragment key={segment.start}>{shown}</Fragment>
      );
    },
  );
}
