import type { DraftDocument } from "./document";

/** The `@`, `/` or `$` word the caret is in, which opens a menu. */
export interface Trigger {
  readonly kind: "mention" | "slash";
  readonly character: "@" | "/" | "$";
  /** Where the character is. The word runs from here to `end`. */
  readonly start: number;
  readonly end: number;
  /** The word without its character. */
  readonly query: string;
  /** Nothing comes before it, so a provider's own commands are allowed. */
  readonly leading: boolean;
}

// A mention may hold spaces, so a name of two words can be searched. A command
// may not. Both start a word of their own.
const MENTION = /(?:^|\s)(@)(?:(?!\s@).)*$/u;
const COMMAND = /(?:^|\s)([/$])([^\s/$]*)$/u;

export function triggerAt(doc: DraftDocument, caret: number): Trigger | null {
  const token = doc.tokens.findLast((item) => item.start < caret);
  if (token !== undefined && caret < token.end) return null;
  const from = Math.max(
    doc.text.lastIndexOf("\n", caret - 1) + 1,
    token?.end ?? 0,
  );
  const words = doc.text.slice(from, caret);
  const command = COMMAND.exec(words);
  const found = command ?? MENTION.exec(words);
  if (found === null) return null;
  const character = found[1];
  if (character !== "@" && character !== "/" && character !== "$") return null;
  const start = from + found.index + found[0].indexOf(character);
  return {
    kind: command === null ? "mention" : "slash",
    character,
    start,
    end: caret,
    query: doc.text.slice(start + 1, caret),
    leading:
      doc.reply === null &&
      doc.tokens.every((item) => item.start >= start) &&
      doc.text.slice(0, start).trim() === "",
  };
}

export function sameTrigger(left: Trigger | null, right: Trigger | null) {
  if (left === null || right === null) return left === right;
  return (
    left.character === right.character &&
    left.start === right.start &&
    left.end === right.end &&
    left.query === right.query &&
    left.leading === right.leading
  );
}
