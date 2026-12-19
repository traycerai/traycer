import { withoutMarkdownMarks } from "@/lib/composer/mentions/mention-names-in-text";
import {
  BLOCK_SEPARATOR,
  markdownToPlainText,
} from "@/lib/markdown/markdown-to-plain-text";

const TITLE_MAX_CHARS = 48;

/** The first non-empty line, without its heading, quote or list marker. */
export function threadPreviewLine(text: string): string {
  return (
    text
      .split(/\r\n?|\n/)
      .map((candidate) =>
        candidate
          .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, "")
          .trim(),
      )
      .find((candidate) => withoutMarkdownMarks(candidate).trim().length > 0) ??
    ""
  );
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** A preview line cut to a tab's width. */
export function threadPreviewTitle(line: string): string {
  const trimmed = line.trim();
  if (trimmed.length <= TITLE_MAX_CHARS) return trimmed;
  // Cut between graphemes, so an emoji or an accented letter is never split.
  let cut = 0;
  for (const { index, segment } of GRAPHEMES.segment(trimmed)) {
    if (index + segment.length > TITLE_MAX_CHARS - 1) break;
    cut = index + segment.length;
  }
  return `${trimmed.slice(0, cut).trimEnd()}…`;
}

/**
 * A thread's title with a fork-mode preamble (e.g. `"Cross Question"` ->
 * `"Cross Question - …"`), using the first visible line of `text` when one
 * exists and the bare preamble otherwise.
 */
export function prefixedThreadTitle(prefix: string, text: string): string {
  const line = threadPreviewLine(text);
  return line.length > 0 ? `${prefix} - ${threadPreviewTitle(line)}` : prefix;
}

/**
 * The name a bot message gives the thread branched from it, which the thread
 * is created with and no reply changes: its first sentence of three words or
 * more, or the whole message when none has that many, cut to five words with
 * "…" when it had more, its closing punctuation dropped and its first letter
 * capitalised. Each block of the message reads as its own sentence. `""` for
 * a message with no text.
 */
export function threadNameFromAnchor(text: string): string {
  const blocks = markdownToPlainText(text)
    .split(BLOCK_SEPARATOR)
    .map((block) => block.replace(/\s+/g, " ").trim())
    .filter((block) => block.length > 0);
  const sentence =
    blocks
      .flatMap((block) => block.split(/(?<=[.?!])\s+/))
      .find((candidate) => candidate.split(" ").length >= 3) ??
    blocks.join(" ");
  const words = sentence.replace(/[.?!,:;]+$/, "").split(" ");
  const name = `${words.slice(0, 5).join(" ")}${words.length > 5 ? "…" : ""}`;
  return name.charAt(0).toUpperCase() + name.slice(1);
}
