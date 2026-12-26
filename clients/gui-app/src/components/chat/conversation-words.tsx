import type { ReactNode } from "react";

/** Up to a numbered conversation's name, its number, and what follows it. */
const NUMBERED = /^(.*[^\s/]\/[^\s/]+)( #\d+)((?: .*)?)$/;

/**
 * Words that may name a conversation, for a line that is cut where it doesn't
 * fit. A conversation's number stays in sight: "Priya Shah · acme/che… #42".
 * `lead` and `tail` stand before and after `text`, on the same line, which
 * find reads as one only while its box is an inline one.
 */
export function ConversationWords(props: {
  readonly lead: ReactNode;
  readonly text: string;
  readonly tail: ReactNode;
}): ReactNode {
  const { lead, text, tail } = props;
  const parts = NUMBERED.exec(text);
  if (parts === null)
    return (
      <>
        {lead}
        {text}
        {tail}
      </>
    );
  const [, name, number, after] = parts;
  return (
    <span className="inline-flex max-w-full align-bottom whitespace-pre">
      <span className="min-w-0 overflow-hidden text-ellipsis">
        {lead}
        {name}
      </span>
      <span className="shrink-0">{number}</span>
      {after === "" ? null : (
        <span className="min-w-0 shrink-9999 overflow-hidden text-ellipsis">
          {after}
        </span>
      )}
      {tail === null ? null : <span className="shrink-0">{tail}</span>}
    </span>
  );
}
