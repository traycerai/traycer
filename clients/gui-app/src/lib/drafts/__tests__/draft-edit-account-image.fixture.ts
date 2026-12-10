import type { JsonContent } from "@traycer/protocol/common/registry";

export function imageContent(hash: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "imageAttachment",
        attrs: {
          id: "image-switch",
          fileName: "image.png",
          hash,
          mimeType: "image/png",
        },
      },
    ],
  };
}
