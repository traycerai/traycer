import Image from "@tiptap/extension-image";

/**
 * Names one pasted image while the app still owes its bytes: set when the
 * image enters the document and removed when its commit lands. A rollback is
 * aimed by it, never by `src`, which depends only on the bytes.
 */
export const ARTIFACT_IMAGE_PASTE_ID_ATTR = "pasteId";

/** Artifact image schema: portable src/alt plus collaboration-only render data. */
export const ArtifactImageNode = Image.extend({
  addAttributes() {
    return {
      src: { default: null },
      alt: { default: null },
      attachmentHash: { default: null, rendered: false },
      mediaType: { default: null, rendered: false },
      // Never rendered or exported: see `ARTIFACT_IMAGE_PASTE_ID_ATTR`.
      [ARTIFACT_IMAGE_PASTE_ID_ATTR]: { default: null, rendered: false },
    };
  },
  // Images are admitted through the prepare/commit flow below the editor.
  // Parsing arbitrary HTML `<img>` nodes would create a durable node without
  // the attachment hash that its renderer requires.
  parseHTML() {
    return [];
  },
});
