import { describe, expect, it } from "vitest";
import { insertStartupText } from "../startup-text";

describe("typing saved before the chat editor opens", () => {
  it("inserts after the saved selection without changing an attachment or the source document", () => {
    const attachment = { type: "fileAttachment", attrs: { name: "notes" } };
    const before = { type: "text", text: "ab😀cd" };
    const paragraph = { type: "paragraph", content: [attachment, before] };
    const content = { type: "doc", content: [paragraph] };
    const saved = insertStartupText(
      { content, selection: { from: 2, to: 6 } },
      "XY",
    );
    expect(saved.content.content?.[0]?.content).toEqual([
      attachment,
      { ...before, text: "ab😀XYcd" },
    ]);
    expect(saved.selection).toEqual({ from: 8, to: 8 });
    expect(before.text).toBe("ab😀cd");
  });
  it("creates a paragraph in an empty draft", () => {
    const saved = insertStartupText(
      { content: { type: "doc" }, selection: null },
      "hello",
    );
    expect(saved.content.content).toEqual([
      { type: "paragraph", content: [{ type: "text", text: "hello" }] },
    ]);
    expect(saved.selection).toEqual({ from: 6, to: 6 });
  });
  it("appends at the last paragraph when the saved caret is outside the new draft", () => {
    const content = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "one" }] },
        { type: "paragraph" },
      ],
    };
    const saved = insertStartupText(
      { content, selection: { from: 100, to: 100 } },
      "two",
    );
    expect(saved.content.content?.[1]?.content).toEqual([
      { type: "text", text: "two" },
    ]);
    expect(saved.selection).toEqual({ from: 9, to: 9 });
  });
});
