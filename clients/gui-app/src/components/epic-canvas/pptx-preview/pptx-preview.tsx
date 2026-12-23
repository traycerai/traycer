/**
 * Presentation (`.pptx`) previewer for Epic file artifacts, built on `fflate`
 * + `DOMParser` and rendered as a vertical deck inside `ShadowDocumentViewer`'s
 * shadow root.
 *
 * Loaded exclusively through `pptx-preview-lazy.tsx` so the parser and SVG
 * geometry helpers stay out of the main bundle until the first `.pptx` file is
 * opened.
 */
import { use, type ReactNode } from "react";
import { FileCommentContext } from "../document-preview/file-comment-context";
import { CommentablePresentation } from "./pptx-comments";
import type { DocumentViewerProps } from "@/components/epic-canvas/document-preview/lazy-document-viewer";
import {
  ShadowDocumentViewer,
  type ShadowDocumentRenderer,
} from "@/components/epic-canvas/document-preview/shadow-document-viewer";
import { openPptxArchive } from "./pptx-zip";
import { parsePptxPresentation } from "./pptx-parser";
import { renderPptxToShadowDom } from "./pptx-dom-renderer";

const PPTX_RENDERER: ShadowDocumentRenderer = {
  logTag: "pptx-preview",
  toolbarAriaLabel: "Presentation preview controls",
  pageUnit: "slide",
  containerTestId: "pptx-preview-container",
  hostTestId: "pptx-preview-host",
  render: async ({ blob, body, shadow, scrollContainer, isCancelled }) => {
    const buffer = await blob.arrayBuffer();
    if (isCancelled()) return null;

    const archive = openPptxArchive(new Uint8Array(buffer));
    const presentation = await parsePptxPresentation(archive, isCancelled);
    if (isCancelled() || presentation === null) return null;

    return renderPptxToShadowDom({
      presentation,
      archive,
      body,
      shadow,
      scrollContainer,
    });
  },
};

export default function PptxPreview(props: DocumentViewerProps): ReactNode {
  const scope = use(FileCommentContext);
  if (scope !== null)
    return (
      <CommentablePresentation
        {...props}
        renderer={PPTX_RENDERER}
        scope={scope}
      />
    );
  return <ShadowDocumentViewer {...props} renderer={PPTX_RENDERER} />;
}
