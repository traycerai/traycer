import { describe, expect, it } from "vitest";

import { liftArtifactImageBlocks } from "../artifact-image-blocks";
import type { JsonContent } from "../registry";

function text(value: string): JsonContent {
  return { type: "text", text: value };
}

function codeText(value: string): JsonContent {
  return { type: "text", text: value, marks: [{ type: "code" }] };
}

function image(): JsonContent {
  return { type: "image", attrs: { src: "a.png", alt: "a" } };
}

function hardBreak(): JsonContent {
  return { type: "hardBreak" };
}

function paragraph(content: JsonContent[]): JsonContent {
  return { type: "paragraph", content };
}

function emptyParagraph(): JsonContent {
  return { type: "paragraph" };
}

function doc(content: JsonContent[]): JsonContent {
  return { type: "doc", content };
}

function listItem(content: JsonContent[]): JsonContent {
  return { type: "listItem", content };
}

function bulletList(items: JsonContent[]): JsonContent {
  return { type: "bulletList", content: items };
}

function deepFreeze(node: JsonContent): JsonContent {
  node.content?.forEach(deepFreeze);
  node.marks?.forEach((mark) => Object.freeze(mark));
  if (node.attrs !== undefined) Object.freeze(node.attrs);
  if (node.content !== undefined) Object.freeze(node.content);
  if (node.marks !== undefined) Object.freeze(node.marks);
  return Object.freeze(node);
}

describe("liftArtifactImageBlocks", () => {
  describe("outside lists and tables", () => {
    it("leaves a lone top-level image unchanged", () => {
      expect(liftArtifactImageBlocks(doc([image()]))).toEqual(doc([image()]));
    });

    it("returns a document without an image structurally equal", () => {
      const input = doc([
        {
          type: "heading",
          attrs: { level: 1 },
          content: [text("Title")],
        },
        paragraph([
          text("plain "),
          { ...text("bold"), marks: [{ type: "bold" }] },
        ]),
        bulletList([listItem([paragraph([text("item")])])]),
      ]);
      expect(liftArtifactImageBlocks(input)).toEqual(input);
    });

    it("splits a paragraph around an image and trims the edge whitespace", () => {
      expect(
        liftArtifactImageBlocks(
          doc([paragraph([text("before "), image(), text(" after")])]),
        ),
      ).toEqual(
        doc([paragraph([text("before")]), image(), paragraph([text("after")])]),
      );
    });

    it("turns a paragraph holding only an image into the image", () => {
      expect(liftArtifactImageBlocks(doc([paragraph([image()])]))).toEqual(
        doc([image()]),
      );
    });

    it("drops a whitespace-only run between two images", () => {
      expect(
        liftArtifactImageBlocks(
          doc([paragraph([image(), text(" "), image()])]),
        ),
      ).toEqual(doc([image(), image()]));
    });

    it("drops a hard break at the edge of a side", () => {
      expect(
        liftArtifactImageBlocks(
          doc([paragraph([text("x"), hardBreak(), image()])]),
        ),
      ).toEqual(doc([paragraph([text("x")]), image()]));
    });

    it("carries the paragraph attributes to every split piece", () => {
      const attrs = { textAlign: "center" };
      expect(
        liftArtifactImageBlocks(
          doc([
            {
              type: "paragraph",
              attrs,
              content: [text("a "), image(), text(" b")],
            },
          ]),
        ),
      ).toEqual(
        doc([
          { type: "paragraph", attrs, content: [text("a")] },
          image(),
          { type: "paragraph", attrs, content: [text("b")] },
        ]),
      );
    });

    it("splits a heading into a heading of the same level and the image", () => {
      expect(
        liftArtifactImageBlocks(
          doc([
            {
              type: "heading",
              attrs: { level: 2 },
              content: [text("Title "), image()],
            },
          ]),
        ),
      ).toEqual(
        doc([
          { type: "heading", attrs: { level: 2 }, content: [text("Title")] },
          image(),
        ]),
      );
    });

    it("keeps the spaces of code text at a split edge", () => {
      expect(
        liftArtifactImageBlocks(doc([paragraph([codeText(" x "), image()])])),
      ).toEqual(doc([paragraph([codeText(" x ")]), image()]));
    });
  });

  describe("list and task items", () => {
    it("opens an item whose paragraph is one image with an empty paragraph", () => {
      expect(
        liftArtifactImageBlocks(
          doc([bulletList([listItem([paragraph([image()])])])]),
        ),
      ).toEqual(doc([bulletList([listItem([emptyParagraph(), image()])])]));
    });

    it("adds no empty paragraph when text comes before the image", () => {
      expect(
        liftArtifactImageBlocks(
          doc([
            bulletList([
              listItem([paragraph([text("item "), image(), text(" tail")])]),
            ]),
          ]),
        ),
      ).toEqual(
        doc([
          bulletList([
            listItem([
              paragraph([text("item")]),
              image(),
              paragraph([text("tail")]),
            ]),
          ]),
        ]),
      );
    });

    it("opens an item whose first child is an image with an empty paragraph", () => {
      expect(
        liftArtifactImageBlocks(
          doc([
            {
              type: "orderedList",
              content: [listItem([image()])],
            },
          ]),
        ),
      ).toEqual(
        doc([
          {
            type: "orderedList",
            content: [listItem([emptyParagraph(), image()])],
          },
        ]),
      );
    });

    it("adds no empty paragraph for an image in a later paragraph of an item", () => {
      expect(
        liftArtifactImageBlocks(
          doc([
            bulletList([
              listItem([paragraph([text("a")]), paragraph([image()])]),
            ]),
          ]),
        ),
      ).toEqual(
        doc([bulletList([listItem([paragraph([text("a")]), image()])])]),
      );
    });

    it("keeps the attributes of a task item", () => {
      expect(
        liftArtifactImageBlocks(
          doc([
            {
              type: "taskList",
              content: [
                {
                  type: "taskItem",
                  attrs: { checked: false },
                  content: [paragraph([image()])],
                },
              ],
            },
          ]),
        ),
      ).toEqual(
        doc([
          {
            type: "taskList",
            content: [
              {
                type: "taskItem",
                attrs: { checked: false },
                content: [emptyParagraph(), image()],
              },
            ],
          },
        ]),
      );
    });

    it("lifts an image in an item nested under another item", () => {
      expect(
        liftArtifactImageBlocks(
          doc([
            bulletList([
              listItem([
                paragraph([text("outer")]),
                bulletList([listItem([paragraph([image()])])]),
              ]),
            ]),
          ]),
        ),
      ).toEqual(
        doc([
          bulletList([
            listItem([
              paragraph([text("outer")]),
              bulletList([listItem([emptyParagraph(), image()])]),
            ]),
          ]),
        ]),
      );
    });
  });

  describe("table cells", () => {
    function cellOf(type: string, content: JsonContent[]): JsonContent {
      return {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [{ type, content }],
          },
        ],
      };
    }

    it.each(["tableCell", "tableHeader"])(
      "keeps the edge whitespace of text beside an image in a %s",
      (cellType) => {
        expect(
          liftArtifactImageBlocks(
            doc([
              cellOf(cellType, [paragraph([text("x "), image(), text(" y")])]),
            ]),
          ),
        ).toEqual(
          doc([
            cellOf(cellType, [
              paragraph([text("x ")]),
              image(),
              paragraph([text(" y")]),
            ]),
          ]),
        );
      },
    );

    it("keeps a whitespace-only run between two images in a cell", () => {
      expect(
        liftArtifactImageBlocks(
          doc([
            cellOf("tableCell", [paragraph([image(), text(" "), image()])]),
          ]),
        ),
      ).toEqual(
        doc([cellOf("tableCell", [image(), paragraph([text(" ")]), image()])]),
      );
    });
  });

  it("does not mutate its input", () => {
    const input = deepFreeze(
      doc([
        paragraph([text("before "), image(), text(" after")]),
        bulletList([listItem([paragraph([image()])])]),
      ]),
    );
    const before = structuredClone(input);
    liftArtifactImageBlocks(input);
    expect(input).toEqual(before);
  });
});
