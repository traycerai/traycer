import type { JsonContent } from "@traycer/protocol/common/registry";
import { describe, expect, it, vi } from "vitest";
import { sampleRecords } from "../../records";
import {
  commentContent,
  commentDraft,
  commentMarkdown,
  NEW_COMMENT,
  type Mentioned,
} from "../content";
import { listedThreads, numberedThreads, type Thread } from "../threads";

// The pending changes reach gui-app's persisted stores, which need the app's storage.
vi.mock("@/lib/comments/pending-thread-changes", () => ({}));
vi.mock("@/stores/comments/pending-thread-change-store", () => ({}));

const ann = { id: "u1", label: "Ann" };
const annLee = { id: "u2", label: "Ann Lee" };

function words(text: string): JsonContent {
  return { type: "text", text };
}

function paragraph(...content: JsonContent[]): JsonContent {
  return { type: "paragraph", content };
}

function mention({ id, label }: Mentioned): JsonContent {
  return {
    type: "mention",
    attrs: { id, label, mentionSuggestionChar: "@" },
  };
}

describe("a comment", () => {
  it("of plain lines goes to a draft and back", () => {
    const stored: JsonContent = {
      type: "doc",
      content: [
        paragraph(words("first *not italic*")),
        { type: "paragraph" },
        paragraph(words("- not a list")),
      ],
    };
    const draft = commentDraft(stored);
    expect(draft).toEqual({
      text: "first *not italic*\n\n- not a list",
      people: [],
      formatted: false,
    });
    expect(commentContent(draft)).toEqual(stored);
  });

  it("names the person with the longest matching name, and no part of a word", () => {
    const content = commentContent({
      ...NEW_COMMENT,
      text: "@Ann Lee, @Ann and @Annie",
      people: [ann, annLee],
    });
    expect(content.content).toEqual([
      paragraph(
        mention(annLee),
        words(", "),
        mention(ann),
        words(" and @Annie"),
      ),
    ]);
    expect(commentContent(commentDraft(content))).toEqual(content);
  });

  it("with formatting loses nothing through a draft", () => {
    const stored: JsonContent = {
      type: "doc",
      content: [
        paragraph(
          { type: "text", text: "urgent", marks: [{ type: "bold" }] },
          words(" for "),
          mention(ann),
          { type: "hardBreak" },
          words("today"),
        ),
        {
          type: "bulletList",
          content: [
            { type: "listItem", content: [paragraph(words("one"))] },
            { type: "listItem", content: [paragraph(mention(annLee))] },
          ],
        },
      ],
    };
    const draft = commentDraft(stored);
    expect(draft.formatted).toBe(true);
    expect(commentContent(draft)).toMatchObject(stored);
  });

  it("escapes typed signs when it is drawn", () => {
    expect(
      commentMarkdown(
        commentContent({ ...NEW_COMMENT, text: "  third *x*\r\n" }),
      ),
    ).toBe("third \\*x\\*");
  });
});

describe("threads", () => {
  const sample = sampleRecords("Checkout").threads[0];
  function thread(threadId: string, createdAt: number): Thread {
    return { ...sample, threadId, createdAt };
  }

  it("numbers from the oldest, breaking a tie by id", () => {
    const threads = [thread("c", 2), thread("b", 1), thread("a", 2)];
    expect(
      numberedThreads(threads).map(({ thread: one, number }) => [
        one.threadId,
        number,
      ]),
    ).toEqual([
      ["b", 1],
      ["a", 2],
      ["c", 3],
    ]);
    expect(threads.map((one) => one.threadId)).toEqual(["c", "b", "a"]);
  });

  it("lists only the artifact's own threads", () => {
    const records = sampleRecords("Checkout");
    const { artifactId } = records.threads[0];
    const other = { ...records.threads[0], artifactId: "another" };
    expect(
      listedThreads(
        { ...records, threads: [other, records.threads[0]] },
        artifactId,
      ),
    ).toEqual([records.threads[0]]);
  });
});
