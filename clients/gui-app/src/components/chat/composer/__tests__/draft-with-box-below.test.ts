import "../../../../../__tests__/test-browser-apis";
import { describe, expect, it } from "vitest";
import { getSchema } from "@tiptap/core";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { buildComposerExtensions } from "@/components/chat/composer/editor/editor-config";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { draftWithBoxBelow } from "@/components/chat/composer/draft-with-box-below";

const schema = getSchema(
  buildComposerExtensions({
    pickerStore: createComposerPickerStore(),
    getPlaceholder: () => "",
    onSubmit: { current: () => undefined },
    slashProviderId: "claude",
    getHasPastedImageBytes: () => null,
    getIngestPastedComposerImages: () => null,
  }),
);

function paragraph(...inline: JsonContent[]): JsonContent {
  return inline.length === 0
    ? { type: "paragraph" }
    : { type: "paragraph", content: inline };
}

const text = (value: string): JsonContent => ({ type: "text", text: value });

const MENTION: JsonContent = {
  type: "mention",
  attrs: {
    contextType: "file",
    id: "src/app.tsx",
    path: "src/app.tsx",
    relPath: "src/app.tsx",
    pathKind: "file",
  },
};

const FILE: JsonContent = {
  type: "fileAttachment",
  attrs: {
    id: "file-1",
    hash: "ab".repeat(32),
    fileName: "notes.pdf",
    mediaType: "application/pdf",
    size: 48213,
  },
};

const BREAK: JsonContent = { type: "hardBreak" };

function doc(...blocks: JsonContent[]): JsonContent {
  return { type: "doc", content: blocks };
}

/** What the editor counts for `blocks`, from the composer's own schema. */
function positionsIn(blocks: ReadonlyArray<JsonContent>): number {
  return blocks.reduce(
    (total, block) => total + schema.nodeFromJSON(block).nodeSize,
    0,
  );
}

const BOX = doc(paragraph(text("mine")), paragraph(text("and more")));
const BOX_BLOCKS = BOX.content ?? [];
const SELECTION = { from: 3, to: 6 };

const ABOVE: ReadonlyArray<
  readonly [string, ReadonlyArray<JsonContent>, number]
> = [
  ["a paragraph of text", [paragraph(text("earlier"))], 2 + "earlier".length],
  ["a paragraph holding a mention", [paragraph(MENTION)], 3],
  [
    "a paragraph holding a line break",
    [paragraph(text("a"), BREAK, text("b"))],
    5,
  ],
  ["a paragraph holding a file attachment", [paragraph(FILE)], 3],
  [
    "several blocks of each",
    [paragraph(text("see "), MENTION, BREAK, FILE), paragraph(text("x"))],
    2 + 4 + 1 + 1 + 1 + (2 + 1),
  ],
];

describe("draftWithBoxBelow", () => {
  describe("with nothing typed", () => {
    it.each([
      ["an empty box", doc(paragraph())],
      ["a box with no blocks", { type: "doc" } satisfies JsonContent],
    ])("is the draft as it is, with no caret, for %s", (_name, box) => {
      const draft = doc(paragraph(text("earlier")));

      expect(draftWithBoxBelow(draft, box, SELECTION)).toEqual({
        content: draft,
        selection: null,
      });
    });
  });

  describe("when the draft already ends with the box's blocks", () => {
    it("is the draft unchanged, with the caret where it was when nothing is above", () => {
      expect(draftWithBoxBelow(BOX, BOX, SELECTION)).toEqual({
        content: BOX,
        selection: SELECTION,
      });
    });

    it.each(ABOVE)(
      "keeps the draft, and moves the caret down by %s above",
      (_name, above, expectedShift) => {
        const draft = doc(...above, ...BOX_BLOCKS);

        const kept = draftWithBoxBelow(draft, BOX, SELECTION);

        expect(positionsIn(above)).toBe(expectedShift);
        expect(kept.content).toBe(draft);
        expect(kept.selection).toEqual({
          from: SELECTION.from + expectedShift,
          to: SELECTION.to + expectedShift,
        });
      },
    );

    it("moves the caret down by an empty paragraph above, which spans two", () => {
      const kept = draftWithBoxBelow(
        doc(paragraph(), ...BOX_BLOCKS),
        BOX,
        SELECTION,
      );

      expect(positionsIn([paragraph()])).toBe(2);
      expect(kept.selection).toEqual({ from: 5, to: 8 });
    });
  });

  describe("when the draft does not end with them", () => {
    it.each(ABOVE)(
      "puts the box's blocks below the draft once, and moves the caret down by %s",
      (_name, above, expectedShift) => {
        const draft = doc(...above);

        const kept = draftWithBoxBelow(draft, BOX, SELECTION);

        expect(kept.content).toEqual(doc(...above, ...BOX_BLOCKS));
        expect(kept.selection).toEqual({
          from: SELECTION.from + expectedShift,
          to: SELECTION.to + expectedShift,
        });
      },
    );

    it("drops one trailing empty paragraph of the draft, which is not counted above the caret", () => {
      const draft = doc(paragraph(text("earlier")), paragraph());

      const kept = draftWithBoxBelow(draft, BOX, SELECTION);

      expect(kept.content).toEqual(
        doc(paragraph(text("earlier")), ...BOX_BLOCKS),
      );
      expect(kept.selection).toEqual({
        from: SELECTION.from + positionsIn([paragraph(text("earlier"))]),
        to: SELECTION.to + positionsIn([paragraph(text("earlier"))]),
      });
    });

    it("is the box's blocks with no shift when the draft held nothing", () => {
      expect(draftWithBoxBelow(doc(paragraph()), BOX, SELECTION)).toEqual({
        content: BOX,
        selection: SELECTION,
      });
      expect(draftWithBoxBelow({ type: "doc" }, BOX, SELECTION)).toEqual({
        content: BOX,
        selection: SELECTION,
      });
    });
  });

  it("leaves a missing caret missing", () => {
    expect(
      draftWithBoxBelow(doc(paragraph(text("earlier"))), BOX, null),
    ).toEqual({
      content: doc(paragraph(text("earlier")), ...BOX_BLOCKS),
      selection: null,
    });
    expect(
      draftWithBoxBelow(
        doc(paragraph(text("earlier")), ...BOX_BLOCKS),
        BOX,
        null,
      ).selection,
    ).toBeNull();
  });
});
