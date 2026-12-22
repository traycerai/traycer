import { describe, expect, it } from "vitest";

import type { JsonContent } from "../registry";
import { jsonContentToMarkdown } from "../json-content-serializer";

/**
 * Prompt-path quotes wrap in XML but used to flatten through
 * `extractTextFromNode`, which drops mentions, hard breaks, and list
 * item boundaries (traycerai/traycer#7024).
 */

type MentionFormat = "user" | "llm";

const FILE_MENTION: JsonContent = {
  type: "mention",
  attrs: {
    contextType: "file",
    relPath: "src/auth.ts",
    id: "x",
    label: "auth.ts",
  },
};

function text(value: string): JsonContent {
  return { type: "text", text: value };
}

function paragraph(content: JsonContent[]): JsonContent {
  return { type: "paragraph", content };
}

function listItem(value: string): JsonContent {
  return {
    type: "listItem",
    content: [paragraph([text(value)])],
  };
}

function bulletList(values: string[]): JsonContent {
  return {
    type: "bulletList",
    content: values.map(listItem),
  };
}

function sourcedAttrs(): Record<string, unknown> {
  return {
    sourceType: "spec",
    sourceId: "spec-1",
    sourceEpicId: "epic-1",
  };
}

function prompt(content: JsonContent, mentionFormat: MentionFormat): string {
  return jsonContentToMarkdown(content, {
    mentionFormat,
    platform: "POSIX",
  });
}

function quotedDoc(
  quoteType: "blockquote" | "sourcedQuote",
  children: JsonContent[],
): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: quoteType,
        attrs: quoteType === "sourcedQuote" ? sourcedAttrs() : undefined,
        content: children,
      },
    ],
  };
}

function wrapBlockquote(body: string): string {
  return `<user_quoted_section>${body}</user_quoted_section>`;
}

function wrapSourced(body: string): string {
  return `<quoted_artifact artifact_type="spec" artifact_id="spec-1" epic_id="epic-1">${body}</quoted_artifact>`;
}

describe.each(["blockquote", "sourcedQuote"] as const)(
  "jsonContentToMarkdown %s prompt quotes (traycer#7024)",
  (quoteType) => {
    const wrap = quoteType === "blockquote" ? wrapBlockquote : wrapSourced;

    it("keeps a file mention with mentionFormat llm", () => {
      const doc = quotedDoc(quoteType, [
        paragraph([text("do not edit "), FILE_MENTION, text(" yet")]),
      ]);
      expect(prompt(doc, "llm")).toBe(wrap("do not edit @src/auth.ts yet"));
    });

    it("keeps a file mention with mentionFormat user", () => {
      const doc = quotedDoc(quoteType, [
        paragraph([text("do not edit "), FILE_MENTION, text(" yet")]),
      ]);
      expect(prompt(doc, "user")).toBe(wrap("do not edit `src/auth.ts` yet"));
    });

    it("keeps list items on separate lines", () => {
      const doc = quotedDoc(quoteType, [
        bulletList(["delete the logs", "keep the database"]),
      ]);
      expect(prompt(doc, "llm")).toBe(
        wrap("- delete the logs\n- keep the database"),
      );
    });

    it("keeps a hard break as a line break", () => {
      const doc = quotedDoc(quoteType, [
        paragraph([text("line one"), { type: "hardBreak" }, text("line two")]),
      ]);
      expect(prompt(doc, "llm")).toBe(wrap("line one\nline two"));
    });

    it("keeps nested paragraphs on separate lines", () => {
      const doc = quotedDoc(quoteType, [
        paragraph([text("first")]),
        paragraph([text("second")]),
      ]);
      expect(prompt(doc, "llm")).toBe(wrap("first\nsecond"));
    });

    it("keeps a mention inside a nested quote", () => {
      const inner: JsonContent = {
        type: "blockquote",
        content: [paragraph([text("see "), FILE_MENTION])],
      };
      const doc = quotedDoc(quoteType, [paragraph([text("outer")]), inner]);
      expect(prompt(doc, "llm")).toBe(
        wrap(
          "outer\n&lt;user_quoted_section&gt;see @src/auth.ts&lt;/user_quoted_section&gt;",
        ),
      );
    });
  },
);

describe("jsonContentToMarkdown quote combined prompt (traycer#7024)", () => {
  it("keeps a mention and a list inside one blockquote", () => {
    const doc = quotedDoc("blockquote", [
      paragraph([text("do not edit "), FILE_MENTION, text(" yet")]),
      bulletList(["delete the logs", "keep the database"]),
    ]);
    expect(prompt(doc, "llm")).toBe(
      wrapBlockquote(
        "do not edit @src/auth.ts yet\n- delete the logs\n- keep the database",
      ),
    );
  });

  it("escapes XML in quoted text after serializing structure", () => {
    const doc = quotedDoc("blockquote", [paragraph([text("a <b> & c")])]);
    expect(prompt(doc, "llm")).toBe(wrapBlockquote("a &lt;b&gt; &amp; c"));
  });
});
