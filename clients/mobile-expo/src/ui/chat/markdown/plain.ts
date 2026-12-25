import type { Block, Inline } from "./types";

export function inlineText(inlines: readonly Inline[]): string {
  return inlines.map((part) => part.text).join("");
}

function lines(blocks: readonly Block[]): string[] {
  return blocks.flatMap((block): string[] => {
    switch (block.kind) {
      case "paragraph":
      case "heading":
        return [inlineText(block.inlines)];
      case "code":
        return [block.text];
      case "diagram":
      case "wireframe":
        return [block.source];
      case "quote":
      case "indent":
        return lines(block.blocks);
      case "note":
        return [block.label + ". " + lines(block.blocks).join("\n")];
      case "details":
        return [inlineText(block.summary), ...lines(block.blocks)];
      case "pictures":
        return block.pictures.flatMap((item) => (item.alt ? [item.alt] : []));
      case "table":
        return [
          [block.table.head, ...block.table.rows]
            .filter((row) => row.length > 0)
            .map((row) => row.map((cell) => cell.text.trim()).join("\t"))
            .join("\n"),
        ];
      case "list":
        return [
          block.items
            .map((item, index) => {
              const marker =
                item.checked !== null
                  ? item.checked
                    ? "☑"
                    : "☐"
                  : block.start === null
                    ? "•"
                    : block.start + index + ".";
              return (
                marker +
                " " +
                lines(item.blocks).join("\n").replace(/\n/g, "\n  ")
              );
            })
            .join("\n"),
        ];
      case "rule":
        return [];
    }
  });
}

/** The words of the blocks as a person would read them, without any syntax. */
export function plainBlocks(blocks: readonly Block[]): string {
  return lines(blocks)
    .filter((line) => line.length > 0)
    .join("\n\n");
}
