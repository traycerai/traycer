import Image from "@tiptap/extension-image";
import { jsonContentToArtifactMarkdown } from "@traycer/protocol/common/json-content-serializer";

/** Artifact image schema: portable src/alt plus collaboration-only render data. */
export const ArtifactImageNode = Image.extend({
  addAttributes() {
    return {
      src: { default: null },
      alt: { default: null },
      attachmentHash: { default: null, rendered: false },
      mediaType: { default: null, rendered: false },
      href: { default: null, rendered: false },
      title: { default: null, rendered: false },
      linkTitle: { default: null, rendered: false },
    };
  },
  renderMarkdown(node, helpers, context) {
    if (
      typeof node.attrs?.href !== "string" &&
      typeof node.attrs?.title !== "string"
    ) {
      return this.parent?.(node, helpers, context) ?? "";
    }
    return jsonContentToArtifactMarkdown(
      { type: "image", attrs: node.attrs },
      { mentionFormat: "llm", platform: "POSIX" },
    );
  },
  // Images are admitted through the prepare/commit flow below the editor.
  // Parsing arbitrary HTML `<img>` nodes would create a durable node without
  // the attachment hash that its renderer requires.
  parseHTML() {
    return [];
  },
});
