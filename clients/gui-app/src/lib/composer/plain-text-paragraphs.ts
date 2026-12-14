import type { JsonContent } from "@traycer/protocol/common/registry";

export function plainTextParagraphs(text: string): JsonContent[] {
  return text
    .split(/\r\n?|\n/)
    .map((line) =>
      line.length === 0
        ? { type: "paragraph" }
        : { type: "paragraph", content: [{ type: "text", text: line }] },
    );
}
