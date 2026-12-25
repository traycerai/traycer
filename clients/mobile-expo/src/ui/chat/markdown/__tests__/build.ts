import type { Block, Inline } from "../types";

export function words(
  value: string,
  marks: number,
  href: string | null,
): Inline {
  return { kind: "text", text: value, marks, href };
}

export function plain(value: string): Inline {
  return words(value, 0, null);
}

export function line(inlines: readonly Inline[]): Block {
  return { kind: "paragraph", inlines, align: null, rtl: false };
}

export function paragraph(value: string): Block {
  return line([plain(value)]);
}
