import type { JsonContent } from "@traycer/protocol/common/registry";
import { describe, expect, it } from "vitest";
import { contentHasInput } from "@/lib/composer/composer-content";

const paragraph = (text: string | undefined): JsonContent =>
  text === undefined
    ? { type: "paragraph" }
    : { type: "paragraph", content: [{ type: "text", text }] };

const doc = (...content: JsonContent[]): JsonContent => ({
  type: "doc",
  content,
});

describe("contentHasInput", () => {
  it.each([
    { what: "an empty doc", content: { type: "doc" } as JsonContent },
    { what: "one empty paragraph", content: doc(paragraph(undefined)) },
  ])("is false for $what", ({ content }) => {
    expect(contentHasInput(content)).toBe(false);
  });

  it.each([
    { what: "text", content: doc(paragraph("hello")) },
    { what: "whitespace only", content: doc(paragraph("   ")) },
    {
      what: "two paragraphs",
      content: doc(paragraph(undefined), paragraph(undefined)),
    },
    {
      what: "a hard break",
      content: doc({
        type: "paragraph",
        content: [{ type: "hardBreak" }],
      }),
    },
    {
      what: "an image atom",
      content: doc({
        type: "paragraph",
        content: [{ type: "imageAttachment", attrs: { hash: "h" } }],
      }),
    },
  ])("is true for $what", ({ content }) => {
    expect(contentHasInput(content)).toBe(true);
  });
});
