import { describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { joinedDraftTexts } from "@/lib/drafts/joined-draft-texts";

const line = (text: string): JsonContent => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
const image: JsonContent = {
  type: "imageAttachment",
  attrs: { hash: "a".repeat(64) },
};
const doc = (...content: JsonContent[]): JsonContent => ({
  type: "doc",
  content,
});
const empty = doc({ type: "paragraph" });

describe("joinedDraftTexts", () => {
  it.each([
    {
      does: "keeps an equal text once",
      held: doc(line("a")),
      mine: doc(line("a")),
      joined: doc(line("a")),
    },
    {
      does: "adds nothing that is at the end already",
      held: doc(line("b"), line("a")),
      mine: doc(line("a")),
      joined: doc(line("b"), line("a")),
    },
    {
      does: "adds nothing the held text goes on from",
      held: doc(line("one two")),
      mine: doc(line("one")),
      joined: doc(line("one two")),
    },
    {
      does: "takes a text that goes on from the held one",
      held: doc(line("one")),
      mine: doc(line("one two"), line("x")),
      joined: doc(line("one two"), line("x")),
    },
    {
      does: "adds nothing for an emptied box",
      held: doc(line("a")),
      mine: empty,
      joined: doc(line("a")),
    },
    {
      does: "puts another text after the held one",
      held: doc(line("a")),
      mine: doc(line("b")),
      joined: doc(line("a"), line("b")),
    },
    {
      does: "keeps a picture the longer text lacks",
      held: doc(line("one two")),
      mine: doc(line("one"), image),
      joined: doc(line("one two"), line("one"), image),
    },
  ])("$does", ({ held, mine, joined }) => {
    expect(joinedDraftTexts(held, mine)).toEqual(joined);
  });
});
