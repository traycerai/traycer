import { describe, expect, it } from "vitest";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { imageAttachmentLabelsForDoc } from "@/components/chat/composer/editor/extensions/image-attachment-extension";
import {
  buildComposerClipboardHtml,
  composerClipboardPlainText,
  composerClipboardTextSerializer,
  composerDisplayPlainText,
  parseComposerClipboardHtml,
} from "@/lib/composer/composer-clipboard";

function docNode(doc: JsonContent) {
  return getSchema([StarterKit]).nodeFromJSON(doc);
}

const STRUCTURED_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "slashCommand", attrs: { commandName: "implement" } },
        { type: "text", text: " preserve " },
        {
          type: "mention",
          attrs: {
            contextType: "file",
            path: "src/app.tsx",
            relPath: "src/app.tsx",
            pathKind: "file",
          },
        },
      ],
    },
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "bullet one" }],
            },
          ],
        },
        {
          type: "listItem",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "bullet two" }],
            },
          ],
        },
      ],
    },
    {
      type: "orderedList",
      content: [
        {
          type: "listItem",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "step one" }],
            },
          ],
        },
        {
          type: "listItem",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "step two" }],
            },
          ],
        },
      ],
    },
  ],
};

describe("composer clipboard helpers", () => {
  it("keeps readable bullets, numbering, mentions, and skills in plain text", () => {
    expect(composerClipboardPlainText(STRUCTURED_CONTENT)).toBe(
      [
        "/implement preserve @src/app.tsx",
        "",
        "- bullet one",
        "- bullet two",
        "",
        "1. step one",
        "2. step two",
      ].join("\n"),
    );
  });

  it("keeps '> '-prefixed lines for a multi-paragraph blockquote", () => {
    const content: JsonContent = {
      type: "doc",
      content: [
        {
          type: "blockquote",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "first" }] },
            { type: "paragraph", content: [{ type: "text", text: "second" }] },
          ],
        },
        { type: "paragraph", content: [{ type: "text", text: "reply" }] },
      ],
    };

    expect(composerClipboardPlainText(content)).toBe(
      ["> first", "> second", "", "reply"].join("\n"),
    );
  });

  it("round-trips structured composer content through clipboard HTML", () => {
    const plainText = composerClipboardPlainText(STRUCTURED_CONTENT);
    const html = buildComposerClipboardHtml(STRUCTURED_CONTENT, plainText);

    expect(parseComposerClipboardHtml(html)).toEqual(STRUCTURED_CONTENT);
    expect(html).toContain("- bullet one<br>- bullet two");
  });
});

describe("composerClipboardTextSerializer", () => {
  it("keeps bullet and ordered markers when serializing a copied slice", () => {
    // A select-all copy: the whole document.
    const node = docNode({
      type: "doc",
      content: [
        { type: "bulletList", content: [listItem("alpha"), listItem("beta")] },
        {
          type: "orderedList",
          content: [listItem("first"), listItem("second")],
        },
      ],
    });
    const slice = node.slice(0, node.content.size);

    // Default ProseMirror serialization would yield "alpha\n\nbeta\n\nfirst…"
    // with the markers stripped; the structured serializer keeps them.
    expect(
      composerClipboardTextSerializer(slice, imageAttachmentLabelsForDoc(node)),
    ).toBe(["- alpha", "- beta", "", "1. first", "2. second"].join("\n"));
  });

  it("does not inject blank lines into an inline (within-paragraph) selection", () => {
    const node = docNode({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "hello world" }] },
      ],
    });
    // Positions 2..11 land inside the single text node -> "ello worl".
    const slice = node.slice(2, 11);
    expect(
      composerClipboardTextSerializer(slice, imageAttachmentLabelsForDoc(node)),
    ).toBe("ello worl");
  });

  it("returns an empty string for an empty slice", () => {
    const node = docNode({ type: "doc", content: [{ type: "paragraph" }] });
    expect(
      composerClipboardTextSerializer(
        node.slice(0, 0),
        imageAttachmentLabelsForDoc(node),
      ),
    ).toBe("");
  });
});

const COPIED_EXAMPLE =
  "/review Compare Image#1 with @src/app.tsx and attach notes.pdf for the reviewer.";

const EXAMPLE_MESSAGE: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "slashCommand", attrs: { commandName: "review" } },
        { type: "text", text: " Compare " },
        {
          type: "imageAttachment",
          attrs: {
            id: "img-1",
            fileName: "shot.png",
            mimeType: "image/png",
            size: 68,
          },
        },
        { type: "text", text: " with " },
        {
          type: "mention",
          attrs: {
            contextType: "file",
            id: "src/app.tsx",
            path: "src/app.tsx",
            relPath: "src/app.tsx",
            pathKind: "file",
          },
        },
        { type: "text", text: " and attach " },
        {
          type: "fileAttachment",
          attrs: {
            id: "file-1",
            hash: "ab".repeat(32),
            fileName: "notes.pdf",
            mediaType: "application/pdf",
            size: 48213,
          },
        },
        { type: "text", text: " for the reviewer." },
      ],
    },
  ],
};

describe("chip clipboard names", () => {
  it("names an image by its chip label and a file by its name, without the size", () => {
    expect(composerClipboardPlainText(EXAMPLE_MESSAGE)).toBe(COPIED_EXAMPLE);
  });

  it("leaves images and files out of the text sent to chat find", () => {
    expect(composerDisplayPlainText(EXAMPLE_MESSAGE)).toBe(
      "/review Compare  with @src/app.tsx and attach  for the reviewer.",
    );
  });

  it("does not insert a space between ordinary attachments", () => {
    const content: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "fileAttachment",
              attrs: {
                id: "file-a",
                hash: "ab".repeat(32),
                fileName: "a.pdf",
                mediaType: "application/pdf",
                size: 12,
              },
            },
            {
              type: "fileAttachment",
              attrs: {
                id: "file-b",
                hash: "cd".repeat(32),
                fileName: "b.pdf",
                mediaType: "application/pdf",
                size: 12,
              },
            },
          ],
        },
      ],
    };
    expect(composerClipboardPlainText(content)).toBe("a.pdfb.pdf");
    expect(composerDisplayPlainText(content)).toBe("");
  });
});

function listItem(text: string): JsonContent {
  return {
    type: "listItem",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}
