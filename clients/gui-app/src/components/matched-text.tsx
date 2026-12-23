import { Fragment, type ReactNode } from "react";
import { SEARCH_MATCH_CLASS } from "@/components/ui/search-match";
import { prSearchSegments, prSearchTerms } from "@/lib/pr/pr-list-projection";

/**
 * `text` with the words of `query` marked where they occur in it. One letter
 * marks nothing: it is in every row and answers none of them. A list that also
 * matches loosely (letters in order) shows no mark on such a row.
 */
export function MatchedText(props: {
  readonly text: string;
  readonly query: string;
}): ReactNode {
  const { text } = props;
  if (props.query.trim().length < 2) return text;
  return prSearchSegments(text, prSearchTerms(props.query)).map((segment) =>
    segment.match ? (
      <mark key={segment.start} className={SEARCH_MATCH_CLASS}>
        {segment.text}
      </mark>
    ) : (
      <Fragment key={segment.start}>{segment.text}</Fragment>
    ),
  );
}
