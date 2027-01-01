import type { JsonContent } from "@traycer/protocol/common/registry";

/** One picture, already resized and encoded by the native side. */
export interface ShareImage {
  readonly id: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly size: number;
  readonly base64: string;
}

/** What the person is sharing: their note, then what the other app handed over. */
export interface ShareMessage {
  readonly note: string;
  readonly text: string | null;
  readonly url: string | null;
  readonly images: readonly ShareImage[];
}

/**
 * The message as the composer builds one: a paragraph per line, then each
 * picture inline. Shared text and links are plain text, so nothing in them can
 * read as a mention or a command.
 */
export function shareMessageContent(message: ShareMessage): JsonContent {
  const text = message.text?.trim() ?? "";
  const url = message.url?.trim() ?? "";
  const parts = [
    message.note.trim(),
    text,
    // Safari and others hand over the address both ways.
    text.split(/\s+/).includes(url) ? "" : url,
  ].filter((part) => part.length > 0);
  const lines = parts.join("\n\n").split(/\r\n|\r|\n/);
  const paragraphs: JsonContent[] =
    parts.length === 0
      ? []
      : lines.map((line) =>
          line.length === 0
            ? { type: "paragraph" }
            : { type: "paragraph", content: [{ type: "text", text: line }] },
        );
  const images: JsonContent[] = message.images.map((image) => ({
    type: "imageAttachment",
    attrs: {
      id: image.id,
      fileName: image.fileName,
      mimeType: image.mimeType,
      size: image.size,
      byHashEligible: true,
      b64content: image.base64,
    },
  }));
  return {
    type: "doc",
    content: [
      ...paragraphs,
      ...(images.length === 0 ? [] : [{ type: "paragraph", content: images }]),
    ],
  };
}

export function isEmptyShare(message: ShareMessage): boolean {
  return (
    message.images.length === 0 &&
    [message.note, message.text ?? "", message.url ?? ""].every(
      (part) => part.trim().length === 0,
    )
  );
}
