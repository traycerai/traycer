import type { JsonContent } from "@traycer/protocol/common/registry";
import { describe, expect, it } from "vitest";
import {
  editText,
  EMPTY_DOCUMENT,
  fromContent,
  insertToken,
  toContent,
  type DraftDocument,
} from "../document";
import { FILE_MENTION, mentioned, plain } from "./fixtures";

const IMAGE: JsonContent = {
  type: "imageAttachment",
  attrs: { id: "image-1", fileName: "diagram.png" },
};
const FILE: JsonContent = {
  type: "fileAttachment",
  attrs: { id: "file-1", fileName: "notes.txt" },
};

function reopened(doc: DraftDocument): DraftDocument {
  return fromContent(toContent(doc));
}

describe("editText", () => {
  it.each([
    ["its last letter", "see @app.t now"],
    ["a letter in the middle", "see @ap.ts now"],
    ["its @", "see app.ts now"],
  ])("removes the whole mention on deleting %s", (_which, next) => {
    const doc = editText(mentioned("see ", "now"), next, 0);
    expect(doc.text).toBe("see  now");
    expect(doc.tokens).toEqual([]);
  });

  it("removes the whole mention when a selection cuts into it", () => {
    const doc = editText(mentioned("see ", "now"), "see.ts now", 8);
    expect(doc.text).toBe("see now");
    expect(doc.tokens).toEqual([]);
  });

  it("shifts a mention when words are typed before it", () => {
    const doc = editText(mentioned("see ", ""), "please see @app.ts ", 0);
    expect(doc.tokens).toEqual([{ start: 11, end: 18, node: FILE_MENTION }]);
  });

  it("leaves plain text after typing inside a mention", () => {
    const doc = editText(mentioned("see ", ""), "see @apXp.ts ", 7);
    expect(doc.text).toBe("see @apXp.ts ");
    expect(doc.tokens).toEqual([]);
  });

  it("keeps a mention when its last letter is typed again after it", () => {
    const before = editText(mentioned("", ""), "@app.ts", 8);
    const doc = editText(before, "@app.tss", 7);
    expect(doc.tokens).toEqual([{ start: 0, end: 7, node: FILE_MENTION }]);
  });

  it("keeps a mention when an @ is typed directly before it", () => {
    const doc = editText(mentioned("see ", ""), "see @@app.ts ", 4);
    expect(doc.text).toBe("see @@app.ts ");
    expect(doc.tokens).toEqual([{ start: 5, end: 12, node: FILE_MENTION }]);
  });

  it("keeps the next mention when a selected mention before it is deleted", () => {
    const first = insertToken(plain("hi "), 3, 3, {
      type: "mention",
      attrs: { contextType: "file", path: "docs.md", relPath: "docs.md" },
    });
    const both = insertToken(first.doc, first.caret, first.caret, FILE_MENTION);
    expect(both.doc.text).toBe("hi @docs.md @app.ts ");
    const doc = editText(both.doc, "hi @app.ts ", 12);
    expect(doc.text).toBe("hi @app.ts ");
    expect(doc.tokens).toEqual([{ start: 3, end: 10, node: FILE_MENTION }]);
  });

  it("deletes the mention at the caret when two have the same name", () => {
    const other: JsonContent = {
      type: "mention",
      attrs: { ...FILE_MENTION.attrs, path: "lib/app.ts" },
    };
    const both = insertToken(mentioned("", ""), 8, 8, other).doc;
    expect(both.text).toBe("@app.ts @app.ts ");
    expect(editText(both, "@app.ts ", 8).tokens).toEqual([
      { start: 0, end: 7, node: other },
    ]);
    expect(editText(both, "@app.ts ", 16).tokens).toEqual([
      { start: 0, end: 7, node: FILE_MENTION },
    ]);
  });
});

describe("insertToken", () => {
  it("adds one space after the mention and puts the caret after it", () => {
    const { doc, caret } = insertToken(plain("ask @ap"), 4, 7, FILE_MENTION);
    expect(doc.text).toBe("ask @app.ts ");
    expect(caret).toBe(12);
    expect(doc.tokens).toEqual([{ start: 4, end: 11, node: FILE_MENTION }]);
  });

  it("uses the space already there", () => {
    const { doc, caret } = insertToken(
      plain("ask @ap today"),
      4,
      7,
      FILE_MENTION,
    );
    expect(doc.text).toBe("ask @app.ts today");
    expect(caret).toBe(12);
  });
});

describe("a stored draft reopens as it was", () => {
  it("with nested lists", () => {
    const doc = plain("- one\n   1. inner\n   2. second\n- two");
    expect(toContent(doc).content?.map((block) => block.type)).toEqual([
      "bulletList",
    ]);
    expect(reopened(doc)).toEqual(doc);
  });

  it("with a fenced code block", () => {
    const doc = plain("Run this:\n```ts\nconst a = 1;\n\n- b\n```\nthen stop");
    expect(toContent(doc).content?.map((block) => block.type)).toEqual([
      "paragraph",
      "codeBlock",
      "paragraph",
    ]);
    expect(reopened(doc)).toEqual(doc);
  });

  it("with bold and code marks", () => {
    const doc = plain("a **bold** word and `code` here");
    expect(toContent(doc).content?.[0]?.content).toEqual([
      { type: "text", text: "a " },
      { type: "text", text: "bold", marks: [{ type: "bold" }] },
      { type: "text", text: " word and " },
      { type: "text", text: "code", marks: [{ type: "code" }] },
      { type: "text", text: " here" },
    ]);
    expect(reopened(doc)).toEqual(doc);
  });

  it("with a reply quote", () => {
    const doc: DraftDocument = {
      ...plain("Agreed"),
      reply: {
        author: "Ada",
        text: "First line\n\nThird line",
        quoted: { kind: "message", messageId: "message-1" },
      },
    };
    expect(reopened(doc)).toEqual(doc);
  });

  it("with attachments", () => {
    const doc: DraftDocument = {
      ...plain("Look at these"),
      attachments: [IMAGE, FILE],
    };
    expect(reopened(doc)).toEqual(doc);
  });

  it.each([
    ["a code block", "```\nconst a = 1;\n```"],
    ["a list", "- one\n- two"],
    ["a quoted line", "> quoted"],
  ])("with an attachment under %s", (_which, text) => {
    const doc: DraftDocument = { ...plain(text), attachments: [IMAGE] };
    expect(reopened(doc)).toEqual(doc);
  });

  it("with a mention inside a list item", () => {
    const doc = mentioned("- read ", "first");
    expect(toContent(doc).content?.[0]?.type).toBe("bulletList");
    expect(reopened(doc)).toEqual(doc);
  });
});

describe("toContent", () => {
  it("puts attachments after the text", () => {
    const content = toContent({
      ...plain("Look"),
      attachments: [IMAGE, FILE],
    });
    expect(content.content).toEqual([
      {
        type: "paragraph",
        content: [{ type: "text", text: "Look" }, IMAGE, FILE],
      },
    ]);
  });

  it("keeps an unclosed code fence as text", () => {
    const doc = plain("```js\nconst a = 1;");
    expect(toContent(doc).content?.map((block) => block.type)).toEqual([
      "paragraph",
      "paragraph",
    ]);
    expect(reopened(doc)).toEqual({ ...EMPTY_DOCUMENT, text: doc.text });
  });
});
