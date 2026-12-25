import type { JsonContent } from "@traycer/protocol/common/registry";
import { describe, expect, it } from "vitest";
import { pictureNumbers } from "../picture-numbers";

function picture(id: string): JsonContent {
  return { type: "imageAttachment", attrs: { id } };
}
function paragraph(...content: JsonContent[]): JsonContent {
  return { type: "paragraph", content };
}
function text(value: string): JsonContent {
  return { type: "text", text: value };
}
function doc(...content: JsonContent[]): JsonContent {
  return { type: "doc", content };
}

const first = picture("first");
const second = picture("second");

describe("pictureNumbers", () => {
  it("numbers every picture in reading order when one stands among words", () => {
    const third = picture("third");
    const content = doc(
      paragraph(first),
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [paragraph(text("like "), second)],
          },
        ],
      },
      paragraph(third),
    );

    expect([...(pictureNumbers(content) ?? [])]).toEqual([
      [first, 1],
      [second, 2],
      [third, 3],
    ]);
  });

  it("counts a picture beside a mention as among words", () => {
    const content = doc(
      paragraph({ type: "mention", attrs: { id: "m" } }, first),
      paragraph(second),
    );

    expect(pictureNumbers(content)?.get(second)).toBe(2);
  });

  it("is null for a single picture", () => {
    expect(pictureNumbers(doc(paragraph(text("see "), first)))).toBeNull();
  });

  it("is null when the pictures stand on lines of their own", () => {
    const content = doc(
      paragraph(text("two shots")),
      paragraph(first, text("  "), { type: "hardBreak" }, second),
    );

    expect(pictureNumbers(content)).toBeNull();
  });
});
