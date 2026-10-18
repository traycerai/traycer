import { describe, expect, it } from "vitest";

import type { JsonContent } from "../registry";
import { jsonContentToMarkdown } from "../json-content-serializer";

describe("jsonContentToMarkdown ordered lists", () => {
  it("preserves an explicit starting number and increments later items", () => {
    expect(toMarkdown(orderedList(["First", "Second"], 2))).toBe(
      "2. First\n3. Second",
    );
  });

  it("keeps the default start at one when the attribute is absent", () => {
    expect(toMarkdown(orderedList(["First", "Second"], null))).toBe(
      "1. First\n2. Second",
    );
  });
});

function orderedList(
  items: ReadonlyArray<string>,
  start: number | null,
): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "orderedList",
        attrs: start === null ? undefined : { start },
        content: items.map((text) => ({
          type: "listItem",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text }],
            },
          ],
        })),
      },
    ],
  };
}

function toMarkdown(content: JsonContent): string {
  return jsonContentToMarkdown(content, {
    mentionFormat: "llm",
    platform: "POSIX",
  });
}

describe("jsonContentToMarkdown list items that open with an image", () => {
  const image: JsonContent = {
    type: "image",
    attrs: { src: "a.png", alt: "a" },
  };
  const emptyParagraph: JsonContent = { type: "paragraph" };

  function paragraphOf(value: string): JsonContent {
    return { type: "paragraph", content: [{ type: "text", text: value }] };
  }

  it("writes the image on the marker line of a bullet item", () => {
    expect(
      toMarkdown({
        type: "doc",
        content: [
          {
            type: "bulletList",
            content: [{ type: "listItem", content: [emptyParagraph, image] }],
          },
        ],
      }),
    ).toBe("- ![a](a.png)");
  });

  it("writes the image on the marker line of an ordered item", () => {
    expect(
      toMarkdown({
        type: "doc",
        content: [
          {
            type: "orderedList",
            content: [{ type: "listItem", content: [emptyParagraph, image] }],
          },
        ],
      }),
    ).toBe("1. ![a](a.png)");
  });

  it("writes the image on the marker line of a nested item", () => {
    expect(
      toMarkdown({
        type: "doc",
        content: [
          {
            type: "bulletList",
            content: [
              {
                type: "listItem",
                content: [
                  paragraphOf("outer"),
                  {
                    type: "bulletList",
                    content: [
                      {
                        type: "listItem",
                        content: [emptyParagraph, image],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      }),
    ).toBe("- outer\n  - ![a](a.png)");
  });

  it("does not move a paragraph that follows an empty paragraph onto the marker line", () => {
    const markdown = toMarkdown({
      type: "doc",
      content: [
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [emptyParagraph, paragraphOf("x")],
            },
          ],
        },
      ],
    });
    expect(markdown).toBe("-\n  x");
  });
});
