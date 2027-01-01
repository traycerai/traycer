import { markdownToProseBlocks } from "@/lib/markdown/markdown-to-plain-text";
import { hasSpokenWords } from "./said-words";

/** What the voice says in place of a part of a reply that can only be seen. */
export const MORE_ON_SCREEN_LINE = "There's more on screen.";

/**
 * A reply's markdown as plain speech: no emphasis or heading marks, a link by
 * its text, and one fixed line for a code block or a table, said once where
 * several stand together. A reply with nothing to read aloud is that line.
 */
export function spokenReply(markdown: string): string {
  const blocks = markdownToProseBlocks(markdown, MORE_ON_SCREEN_LINE);
  const said = blocks.filter(
    (block, index) =>
      block !== MORE_ON_SCREEN_LINE || blocks[index - 1] !== block,
  );
  const text = said.join("\n").trim();
  return hasSpokenWords(text) ? text : MORE_ON_SCREEN_LINE;
}
