import { withoutMarkdownMarks } from "@/lib/composer/mentions/mention-names-in-text";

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
