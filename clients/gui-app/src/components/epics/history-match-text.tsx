import type { ReactNode } from "react";
import { HighlightedText } from "@/components/epic-canvas/git-diff/highlighted-text";
import { splitAtMatch } from "@/components/epics/history-row-facts";

/** `text` with the part a search found marked; plain when it is not in it. */
export function HistoryMatchText(props: {
  readonly text: string;
  readonly query: string;
}): ReactNode {
  const { before, match } = splitAtMatch(props.text, props.query);
  return (
    <HighlightedText
      text={props.text}
      ranges={
        match.length === 0
          ? []
          : [[before.length, before.length + match.length - 1]]
      }
    />
  );
}
