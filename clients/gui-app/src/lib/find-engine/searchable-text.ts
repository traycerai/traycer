/**
 * Chat find reads text as LINES: a paragraph, a list item, a cell, a heading,
 * a line of code. A line runs on through bold, links and inline code, and
 * through a line break inside it, which reads as a space. A match never leaves
 * its line. The text that is counted holds one line per line of the string;
 * the highlighter reads the same lines off the screen (`drawn-text-lines.ts`).
 */

/** One line's text: a run of whitespace is one space, with none at its ends. */
export function searchableLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Where each character of {@link searchableLine} sits in `text`. */
export function searchableLineOffsets(text: string): ReadonlyArray<number> {
  const offsets: number[] = [];
  for (const run of text.matchAll(/\s+|\S+/g)) {
    const [characters] = run;
    if (characters.trim().length === 0) {
      if (offsets.length > 0) offsets.push(run.index);
      continue;
    }
    for (let index = 0; index < characters.length; index += 1) {
      offsets.push(run.index + index);
    }
  }
  return offsets;
}

/** Text drawn with its own line breaks: each of its lines is one of find's. */
export function normalizeSearchableText(value: string): string {
  return value
    .split(/\r\n?|\n/)
    .map(searchableLine)
    .filter((line) => line.length > 0)
    .join("\n");
}

/** Gathers text in the order it is drawn into the lines find reads. */
export class SearchableLines {
  private readonly lines: string[] = [];
  private current = "";

  /** Goes on with the current line; a line break in `text` reads as a space. */
  add(text: string): void {
    this.current += text;
  }

  endLine(): void {
    const line = searchableLine(this.current);
    if (line.length > 0) this.lines.push(line);
    this.current = "";
  }

  /** Text drawn with its own line breaks, as a code block's is. */
  addLines(text: string): void {
    this.endLine();
    const lines = normalizeSearchableText(text);
    if (lines.length > 0) this.lines.push(lines);
  }

  text(): string {
    this.endLine();
    return this.lines.join("\n");
  }
}
