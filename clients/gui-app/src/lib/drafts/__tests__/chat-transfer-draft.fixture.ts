import { browserAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
export function writeTransferDraft(address: ChatDraftAddress, text: string) {
  const store = useComposerDraftStore.getState();
  const annotation = browserAnnotationRecordSchema.parse({
    kind: "browser-annotation",
    annotationId: "browser-ann",
    tabId: "tab-1",
    sessionId: "session-1",
    origin: "https://example.com",
    pageUrl: "https://example.com/",
    pageTitle: "Example",
    capturedAt: 1,
    comment: "browser note",
    counts: { elements: 0, regions: 0, strokes: 0 },
    elements: [],
    imageFileName: "browser-annotation-browser-ann.png",
    imageHash: "hash-browser",
  });

  store.replaceDraft(
    address,
    {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text },
            {
              type: "imageAttachment",
              attrs: {
                id: "image-1",
                hash: "a".repeat(64),
                fileName: "picture.png",
                size: 5,
                mimeType: "image/png",
              },
            },
          ],
        },
      ],
    },
    { from: 2, to: 3 },
  );
  store.addBrowserAnnotation(address, annotation);
}
