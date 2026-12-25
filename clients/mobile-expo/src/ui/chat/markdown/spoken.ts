import { parse } from "../parse-markdown";
import type { Block, Inline } from "./types";

function wordsOf(inlines: readonly Inline[]): string {
  return inlines
    .map((part) => part.text)
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

function paragraphsOf(block: Block): readonly string[] {
  switch (block.kind) {
    case "paragraph":
    case "heading":
      return [wordsOf(block.inlines)];
    case "quote":
    case "indent":
      return block.blocks.flatMap(paragraphsOf);
    case "note":
      return [block.label, ...block.blocks.flatMap(paragraphsOf)];
    case "details":
      return [
        wordsOf(block.summary),
        ...(block.open ? block.blocks.flatMap(paragraphsOf) : []),
      ];
    case "list":
      return block.items.flatMap((item) => item.blocks.flatMap(paragraphsOf));
    case "table":
      return [block.table.head, ...block.table.rows].map((row) =>
        row
          .map((cell) => cell.text.replace(/\s+/g, " ").trim())
          .filter((cell) => cell !== "")
          .join(", "),
      );
    case "code":
    case "diagram":
    case "wireframe":
    case "pictures":
    case "rule":
      return [];
  }
}

/**
 * A reply as it is read aloud, one entry a paragraph. Code, diagrams and
 * pictures are not read, and a closed section only by its title.
 */
export function spokenParagraphs(markdown: string): readonly string[] {
  return parse(markdown, false)
    .flatMap(paragraphsOf)
    .filter((paragraph) => paragraph !== "");
}
