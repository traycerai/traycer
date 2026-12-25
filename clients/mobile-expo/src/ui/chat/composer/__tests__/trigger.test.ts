import { describe, expect, it } from "vitest";
import { insertToken, type DraftDocument } from "../document";
import { triggerAt } from "../trigger";
import { mentioned, plain } from "./fixtures";

function atEnd(doc: DraftDocument) {
  return triggerAt(doc, doc.text.length);
}

describe("triggerAt", () => {
  it("searches two words after @", () => {
    expect(atEnd(plain("ask @Ada Lovelace"))).toMatchObject({
      kind: "mention",
      start: 4,
      query: "Ada Lovelace",
    });
  });

  it.each(["/", "$"])("opens commands for %s mid-sentence", (character) => {
    expect(atEnd(plain(`please ${character}rev`))).toMatchObject({
      kind: "slash",
      character,
      start: 7,
      query: "rev",
      leading: false,
    });
  });

  it.each([
    "write to ada@example.com",
    "open https://example.com/docs",
    "look in src/app",
  ])("opens nothing in %s", (text) => {
    expect(atEnd(plain(text))).toBeNull();
  });

  it("opens nothing inside or right after a mention", () => {
    const doc = mentioned("see ", "");
    expect(triggerAt(doc, 6)).toBeNull();
    expect(triggerAt(doc, 11)).toBeNull();
  });

  it("opens nothing inside a command already chosen", () => {
    const { doc } = insertToken(plain("/rev"), 0, 4, {
      type: "slashCommand",
      attrs: { commandName: "review" },
    });
    expect(triggerAt(doc, 3)).toBeNull();
    expect(triggerAt(doc, 7)).toBeNull();
  });

  it("is leading when only space comes before the word", () => {
    expect(atEnd(plain("  \n /rev"))).toMatchObject({ leading: true });
  });

  it.each<[string, DraftDocument]>([
    ["words", plain("hello\n/rev")],
    ["a mention", mentioned("", "/rev")],
    [
      "a reply",
      {
        ...plain("/rev"),
        reply: {
          author: "Ada",
          text: "Hello",
          quoted: { kind: "message", messageId: "message-1" },
        },
      },
    ],
  ])("is not leading after %s", (_which, doc) => {
    expect(atEnd(doc)).toMatchObject({ query: "rev", leading: false });
  });
});
