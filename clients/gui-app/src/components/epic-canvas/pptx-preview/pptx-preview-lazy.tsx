/**
 * The only sanctioned entry to `PptxPreview` - see `lazy-document-viewer.tsx`
 * for the loading and "viewer unavailable" contract.
 */
import { createLazyDocumentViewer } from "@/components/epic-canvas/document-preview/lazy-document-viewer";

export const PptxPreviewLazy = createLazyDocumentViewer({
  load: () => import("./pptx-preview"),
  logTag: "pptx-preview",
});
