import { describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  attachmentRemovalStands,
  contentBeforeRemoval,
} from "@/lib/composer/attachment-removal";

describe("undoing a removal", () => {
  it("keeps the stored bytes of an image that was not removed", () => {
    const removal = {
      content: documentOf(pending("taken"), pending("kept")),
      recordIds: [],
      removedImageIds: new Set(["taken"]),
      removedRecordIds: new Set<string>(),
      removedQuotes: new Set<number>(),
    };
    const now = documentOf(stored("kept"));

    expect(attachmentRemovalStands(removal, now, [])).toBe(true);
    expect(contentBeforeRemoval(removal, now)).toEqual(
      documentOf(pending("taken"), stored("kept")),
    );
  });

  it("is not offered once a word that stayed was made bold", () => {
    const words = (marks: JsonContent["marks"]): JsonContent => ({
      type: "text",
      text: "keep",
      marks,
    });
    const removal = {
      content: documentOf(words([]), pending("taken")),
      recordIds: [],
      removedImageIds: new Set(["taken"]),
      removedRecordIds: new Set<string>(),
      removedQuotes: new Set<number>(),
    };

    expect(attachmentRemovalStands(removal, documentOf(words([])), [])).toBe(
      true,
    );
    expect(
      attachmentRemovalStands(
        removal,
        documentOf(words([{ type: "bold" }])),
        [],
      ),
    ).toBe(false);
  });
});

function documentOf(...images: ReadonlyArray<JsonContent>): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [...images] }],
  };
}

function image(id: string, bytes: JsonContent["attrs"]): JsonContent {
  return {
    type: "imageAttachment",
    attrs: { id, fileName: "a.png", mimeType: "image/png", size: 1, ...bytes },
  };
}

function pending(id: string): JsonContent {
  return image(id, { hash: null, b64content: "aW1hZ2U=" });
}

function stored(id: string): JsonContent {
  return image(id, { hash: `hash-${id}`, b64content: null });
}
