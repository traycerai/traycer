import type { JsonContent } from "@traycer/protocol/common/registry";

export function legacyAttachmentGroupContent(text: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "attachmentGroup",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "img-legacy",
              fileName: "img-legacy.png",
              hash: "a".repeat(64),
              mimeType: "image/png",
              size: 10,
            },
          },
        ],
      },
      { type: "paragraph", content: [{ type: "text", text }] },
    ],
  };
}
