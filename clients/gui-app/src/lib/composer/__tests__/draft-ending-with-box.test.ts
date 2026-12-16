import "../../../../__tests__/test-browser-apis";
import { describe, expect, it } from "vitest";
import { getSchema } from "@tiptap/core";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { buildComposerExtensions } from "@/components/chat/composer/editor/editor-config";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { draftEndingWithBox } from "@/lib/composer/draft-ending-with-box";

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
const SELECTION = { from: 3, to: 6 };

describe("draftEndingWithBox", () => {
  it("is null when the draft does not end with exactly the box's blocks", () => {
    expect(
      draftEndingWithBox(
        doc(paragraph(text("earlier")), paragraph(text("mine"))),
        BOX,
        SELECTION,
      ),
    ).toBeNull();
    expect(
      draftEndingWithBox(
        doc(paragraph(text("mine")), paragraph(text("and more edited"))),
        BOX,
        SELECTION,
      ),
    ).toBeNull();
    expect(
      draftEndingWithBox(doc(paragraph(text("and more"))), BOX, SELECTION),
    ).toBeNull();
  });

  it("is the box's own document and selection when nothing is above it", () => {
    const kept = draftEndingWithBox(BOX, BOX, SELECTION);

    expect(kept).toEqual({ content: BOX, selection: SELECTION });
  });

  it.each<readonly [string, ReadonlyArray<JsonContent>, number]>([
    ["an empty paragraph", [paragraph()], 2],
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
      [paragraph(), paragraph(text("see "), MENTION, BREAK, FILE), paragraph()],
      2 + (2 + 4 + 1 + 1 + 1) + 2,
    ],
  ])(
    "moves the selection down by %s above the box",
    (_name, above, expectedShift) => {
      const kept = draftEndingWithBox(
        doc(...above, ...(BOX.content ?? [])),
        BOX,
        SELECTION,
      );

      expect(positionsIn(above)).toBe(expectedShift);
      expect(kept?.selection).toEqual({
        from: SELECTION.from + expectedShift,
        to: SELECTION.to + expectedShift,
      });
    },
  );

  it("is the draft itself when something is above the box", () => {
    const draft = doc(paragraph(text("earlier")), ...(BOX.content ?? []));

    expect(draftEndingWithBox(draft, BOX, SELECTION)?.content).toBe(draft);
  });

  it("leaves a missing selection missing", () => {
    const draft = doc(paragraph(text("earlier")), ...(BOX.content ?? []));

    expect(draftEndingWithBox(draft, BOX, null)).toEqual({
      content: draft,
      selection: null,
    });
  });
});
