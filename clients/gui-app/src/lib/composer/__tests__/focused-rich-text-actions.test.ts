/**
 * The focused copy keeps the person's document as written: every node and mark
 * kind, every text and child, in order. It drops only attributes no reader
 * takes, by kind. Chips keep the attributes the prompt box's node defines,
 * which is what a paste, an edit, a resend and a selection's clipboard twin
 * carry. So Copy, Edit, Reply-quote, Find and resend read the copy exactly as
 * they read the original, and none needs the original record. A select-and-copy
 * is synchronous and reads the chip twins in the DOM, so it could not fetch
 * anything on demand.
 */

import { fireEvent } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { jsonContentToMarkdown } from "@traycer/protocol/common/json-content-serializer";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { richTextCopy } from "@traycer/protocol/persistence/chat-transcript/focused-rich-text";
import { buildComposerExtensions } from "@/components/chat/composer/editor/editor-config";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { courierReplyQuoteOf } from "@/components/courier/courier-reply-quote";
import { composerChipHtmlAttributes } from "@/lib/composer/composer-chip-html";
import {
  buildComposerClipboardHtml,
  composerClipboardPlainText,
  composerDisplayPlainText,
  parseComposerClipboardHtml,
  readComposerContentFromClipboardData,
} from "@/lib/composer/composer-clipboard";
import { normalizeComposerContent } from "@/lib/composer/composer-content-normalizer";
import { buildSubmittedChatJSONContent } from "@/lib/composer/tiptap-json-content";

const VALID_HASH = "a".repeat(64);
const FILE_HASH = "b".repeat(64);

const editors: Editor[] = [];

afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function createTestEditor(): Editor {
  const element = document.createElement("div");
  document.body.appendChild(element);
  const editor = new Editor({
    element,
    extensions: buildComposerExtensions({
      pickerStore: createComposerPickerStore(),
      getPlaceholder: () => "test",
      onSubmit: { current: () => undefined },
      slashProviderId: "claude",
      getHasPastedImageBytes: () => null,
      getIngestPastedComposerImages: () => null,
    }),
    content: { type: "doc", content: [{ type: "paragraph" }] },
  });
  editors.push(editor);
  return editor;
}

function submitAndRenderPrompt(content: JsonContent): {
  readonly submitted: JsonContent;
  readonly llmPrompt: string;
  readonly userPrompt: string;
} {
  const editor = createTestEditor();
  editor.commands.setContent(content);
  const submitted = buildSubmittedChatJSONContent(editor.getJSON(), null);
  return {
    submitted,
    llmPrompt: jsonContentToMarkdown(submitted, {
      mentionFormat: "llm",
      platform: "POSIX",
    }),
    userPrompt: jsonContentToMarkdown(submitted, {
      mentionFormat: "user",
      platform: "POSIX",
    }),
  };
}

function chipNodes(): readonly JsonContent[] {
  return [
    {
      type: "mention",
      attrs: {
        contextType: "file",
        id: "file-1",
        path: "src/editor.ts",
        relPath: "src/editor.ts",
        absolutePath: "/repo/src/editor.ts",
      },
    },
    {
      type: "mention",
      attrs: {
        contextType: "git",
        gitType: "against_commit",
        path: "git:against_commit:deadbeef",
        commitHash: "deadbeef",
        label: "deadbeef",
      },
    },
    {
      type: "mention",
      attrs: {
        contextType: "chat",
        epicId: "epic-1",
        id: "chat-42",
        chatId: "chat-42",
        path: "chat:epic-1/chat-42",
        label: "Builder",
      },
    },
    {
      type: "mention",
      attrs: {
        contextType: "terminal",
        epicId: "epic-1",
        terminalId: "term-7",
        path: "terminal:epic-1/term-7",
        label: "zsh",
      },
    },
    {
      type: "mention",
      attrs: {
        contextType: "bot",
        epicId: "epic-1",
        botId: "bot-1",
        botTrunkChatId: "trunk-99",
        path: "bot:bot-1",
        label: "Reviewer",
      },
    },
    {
      type: "mention",
      attrs: {
        contextType: "github_pull_request",
        githubHost: "git.corp.example",
        organizationLogin: "acme",
        repositoryName: "app",
        issueNumber: 123,
        path: "github-pr:acme/app#123",
        url: "https://git.corp.example/acme/app/pull/123",
        label: "PR #123",
      },
    },
    {
      type: "mention",
      attrs: {
        contextType: "worktree",
        worktreePath: "/wt/feat",
        path: "wt/feat",
        label: "feat",
      },
    },
    {
      type: "slashCommand",
      attrs: {
        commandName: "review",
        kind: "skill",
      },
    },
    {
      type: "fileAttachment",
      attrs: {
        id: "fa-1",
        hash: FILE_HASH,
        fileName: "spec.pdf",
        mediaType: "application/pdf",
        size: 256,
      },
    },
  ];
}

function buildFixtureDocument(): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "blockquote",
        attrs: {
          courierReplyTo: { kind: "message", messageId: "m-quoted" },
        },
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Dana Okafor", marks: [{ type: "bold" }] },
            ],
          },
          {
            type: "paragraph",
            content: [{ type: "text", text: "Please check this change." }],
          },
        ],
      },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Check " },
          { type: "text", text: "carefully", marks: [{ type: "bold" }] },
          { type: "text", text: " and " },
          {
            type: "text",
            text: "see docs",
            marks: [{ type: "link", attrs: { href: "https://example.com" } }],
          },
        ],
      },
      {
        type: "orderedList",
        attrs: { start: 3 },
        content: [
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "Third item" }],
              },
            ],
          },
        ],
      },
      {
        type: "codeBlock",
        attrs: { language: "ts" },
        content: [{ type: "text", text: "const x = 1;" }],
      },
      {
        type: "sourcedQuote",
        attrs: {
          sourceType: "artifact",
          sourceId: "art-7",
          sourceEpicId: "epic-1",
        },
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Quoted from spec" }],
          },
        ],
      },
      {
        type: "paragraph",
        content: [...chipNodes()],
      },
      {
        type: "attachmentGroup",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "img-1",
              fileName: "screen.png",
              mimeType: "image/png",
              hash: VALID_HASH,
              size: 512,
            },
          },
        ],
      },
    ],
  };
}

function escapeAttr(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
}

function chipHtmlFromAttrs(attrs: Record<string, string>): string {
  const pairs = Object.entries(attrs)
    .map(([key, value]) => `${key}="${escapeAttr(value)}"`)
    .join(" ");
  return `<span ${pairs}></span>`;
}

describe("focused-rich-text app actions parity", () => {
  const original = buildFixtureDocument();
  const copy = richTextCopy(original);

  it("produces equal Copy outputs through plain text, clipboard HTML, and DataTransfer", () => {
    const origPlain = composerClipboardPlainText(original);
    const copyPlain = composerClipboardPlainText(copy);
    expect(copyPlain).toBe(origPlain);

    const origHtml = buildComposerClipboardHtml(original, origPlain);
    const copyHtml = buildComposerClipboardHtml(copy, copyPlain);
    const origParsed = parseComposerClipboardHtml(origHtml);
    const copyParsed = parseComposerClipboardHtml(copyHtml);
    expect(copyParsed).not.toBeNull();
    expect(copyParsed).toEqual(origParsed);

    if (typeof DataTransfer !== "undefined") {
      const origDt = new DataTransfer();
      origDt.setData("text/html", origHtml);
      const copyDt = new DataTransfer();
      copyDt.setData("text/html", copyHtml);
      expect(readComposerContentFromClipboardData(copyDt)).toEqual(
        readComposerContentFromClipboardData(origDt),
      );
    }
  });

  it("produces equal Paste and Resend prompts naming file path, commit hash, chat id, bot trunk id, GitHub host, and skill", () => {
    const origParsed = parseComposerClipboardHtml(
      buildComposerClipboardHtml(
        original,
        composerClipboardPlainText(original),
      ),
    );
    const copyParsed = parseComposerClipboardHtml(
      buildComposerClipboardHtml(copy, composerClipboardPlainText(copy)),
    );
    if (origParsed === null || copyParsed === null) {
      throw new Error("expected parsed clipboard content");
    }

    const origResult = submitAndRenderPrompt(origParsed);
    const copyResult = submitAndRenderPrompt(copyParsed);
    expect(copyResult.submitted).toEqual(origResult.submitted);
    expect(copyResult.llmPrompt).toBe(origResult.llmPrompt);
    expect(copyResult.userPrompt).toBe(origResult.userPrompt);
    expect(copyResult.llmPrompt).toContain("src/editor.ts");
    expect(copyResult.llmPrompt).toContain("deadbeef");
    expect(copyResult.llmPrompt).toContain("chat-42");
    expect(copyResult.llmPrompt).toContain("trunk-99");
    expect(copyResult.llmPrompt).toContain("git.corp.example");
    expect(copyResult.userPrompt).toContain("/review");
    expect(JSON.stringify(copyResult.submitted)).toContain('"kind":"skill"');
  });

  it("produces equal Edit and Resend prompts when loaded directly into the editor", () => {
    const origResult = submitAndRenderPrompt(original);
    const copyResult = submitAndRenderPrompt(copy);
    expect(copyResult).toEqual(origResult);
  });

  it("produces equal Selection Copy chip HTML attributes and editor parse-back attrs", () => {
    for (const baseChip of chipNodes()) {
      const origChip: JsonContent = {
        ...baseChip,
        attrs: { ...baseChip.attrs, junk: "PRIVATE-JUNK" },
      };
      const wrappedCopy = richTextCopy({
        type: "doc",
        content: [{ type: "paragraph", content: [origChip] }],
      });
      const copiedChip = wrappedCopy.content?.[0]?.content?.[0];
      if (copiedChip === undefined) {
        throw new Error(`expected copied chip for ${baseChip.type}`);
      }

      const { "data-junk": _dropped, ...origHtmlAttrs } =
        composerChipHtmlAttributes(origChip);
      const copyHtmlAttrs = composerChipHtmlAttributes(copiedChip);
      expect(
        copyHtmlAttrs,
        String(baseChip.attrs?.["contextType"] ?? baseChip.type),
      ).toEqual(origHtmlAttrs);

      const origEditor = createTestEditor();
      origEditor.commands.setContent(chipHtmlFromAttrs(origHtmlAttrs));
      const copyEditor = createTestEditor();
      copyEditor.commands.setContent(chipHtmlFromAttrs(copyHtmlAttrs));
      expect(
        copyEditor.getJSON(),
        String(baseChip.attrs?.["contextType"] ?? baseChip.type),
      ).toEqual(origEditor.getJSON());
    }
  });

  it("produces equal Find display plain text and Reply-quote target", () => {
    expect(composerDisplayPlainText(copy)).toBe(
      composerDisplayPlainText(original),
    );
    const withHeading: JsonContent = {
      type: "doc",
      content: [
        { type: "heading", content: [{ type: "text", text: "Summary" }] },
        ...(original.content ?? []),
      ],
    };
    const withHeadingCopy = richTextCopy(withHeading);
    expect(composerDisplayPlainText(withHeadingCopy)).toBe(
      composerDisplayPlainText(withHeading),
    );
    expect(composerClipboardPlainText(withHeadingCopy)).toBe(
      composerClipboardPlainText(withHeading),
    );
    expect(courierReplyQuoteOf(copy, null)).toEqual(
      courierReplyQuoteOf(original, null),
    );
    expect(courierReplyQuoteOf(copy, null)?.quoted).toEqual({
      kind: "message",
      messageId: "m-quoted",
    });
  });

  it("preserves attachmentGroup direct vs nested image lifting through real handlePaste and edit normalization", () => {
    const HASH_1 = "1".repeat(64);
    const HASH_2 = "2".repeat(64);
    const firstImage: JsonContent = {
      type: "imageAttachment",
      attrs: {
        id: "img-first",
        fileName: "first.png",
        mimeType: "image/png",
        hash: HASH_1,
        size: 100,
      },
    };
    const secondImage: JsonContent = {
      type: "imageAttachment",
      attrs: {
        id: "img-second",
        fileName: "second.png",
        mimeType: "image/png",
        hash: HASH_2,
        size: 200,
      },
    };

    const nestedDoc: JsonContent = {
      type: "doc",
      content: [
        {
          type: "attachmentGroup",
          content: [
            { type: "paragraph", content: [firstImage] },
            {
              type: "paragraph",
              content: [{ type: "text", text: "caption" }, secondImage],
            },
          ],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "Message body" }],
        },
      ],
    };

    const directDoc: JsonContent = {
      type: "doc",
      content: [
        {
          type: "attachmentGroup",
          content: [firstImage],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "Message body" }],
        },
      ],
    };

    function collectImages(node: JsonContent): readonly JsonContent[] {
      if (node.type === "imageAttachment") return [node];
      return (node.content ?? []).flatMap(collectImages);
    }

    function pasteAndSubmit(doc: JsonContent): readonly JsonContent[] {
      const editor = createTestEditor();
      const plain = composerClipboardPlainText(doc);
      const html = buildComposerClipboardHtml(doc, plain);
      const clipboardData = {
        files: [],
        types: ["text/html", "text/plain"],
        items: [],
        getData: (type: string) =>
          type === "text/html" ? html : type === "text/plain" ? plain : "",
      };
      const notCancelled = fireEvent.paste(editor.view.dom, { clipboardData });
      expect(notCancelled).toBe(false);
      const submitted = buildSubmittedChatJSONContent(editor.getJSON(), null);
      return collectImages(submitted);
    }

    function editAndSubmit(doc: JsonContent): readonly JsonContent[] {
      const editor = createTestEditor();
      editor.commands.setContent(normalizeComposerContent(doc));
      const submitted = buildSubmittedChatJSONContent(editor.getJSON(), null);
      return collectImages(submitted);
    }

    for (const [label, doc] of [
      ["nested images in attachmentGroup", nestedDoc],
      ["direct image in attachmentGroup", directDoc],
    ] as const) {
      const copied = richTextCopy(doc);
      expect(pasteAndSubmit(copied), `${label} (paste)`).toEqual(
        pasteAndSubmit(doc),
      );
      expect(editAndSubmit(copied), `${label} (edit)`).toEqual(
        editAndSubmit(doc),
      );
    }
  });
});
