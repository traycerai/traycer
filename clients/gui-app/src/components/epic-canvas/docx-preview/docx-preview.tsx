/**
 * Word (`.docx`) viewer for the asset-stream surfaces, built on docx-preview
 * (the renderer VS Code's and Obsidian's document viewers converged on): it
 * unpacks the OOXML package client-side and lays the document out as paged
 * HTML inside `ShadowDocumentViewer`'s shadow root - real DOM, so selection
 * and copy are the browser's own.
 *
 * The shadow boundary keeps Tailwind's preflight out of docx-preview's
 * generated stylesheet and keeps the document's styles out of the app.
 * Embedded fonts are the one casualty (`ignoreFonts` below).
 *
 * Loaded exclusively through `docx-preview-lazy.tsx`: docx-preview + JSZip
 * stay out of the main bundle and load on the first Word file opened.
 */
import type { ReactNode } from "react";
import { renderAsync } from "docx-preview";
import type { DocumentViewerProps } from "@/components/epic-canvas/document-preview/lazy-document-viewer";
import {
  SHADOW_DOCUMENT_PAGE_GUTTER_PX,
  ShadowDocumentViewer,
  type ShadowDocumentRenderer,
} from "@/components/epic-canvas/document-preview/shadow-document-viewer";

/**
 * Overrides applied INSIDE the shadow root, after docx-preview's own rules:
 * the wrapper's gray page-backdrop becomes the tile's canvas. The scroll
 * container owns the fixed gutter; only the pages are zoomed. The wrapper
 * grows with its pages so zooming never clips their left edge.
 */
const VIEWER_STYLE = `
.docx-wrapper {
  background: transparent;
  padding: 0;
  width: max-content;
  box-sizing: border-box;
}
.docx-wrapper > section.docx {
  margin-bottom: ${SHADOW_DOCUMENT_PAGE_GUTTER_PX}px;
}
`;

/**
 * Where the viewer departs from docx-preview's defaults (paged layout in a
 * `.docx-wrapper`, headers, footers and notes rendered, tracked changes and
 * comments hidden). Pages break where Word last paginated
 * (`ignoreLastRenderedPageBreak: false`) so a Word-saved file reads as its
 * pages rather than one tall sheet. Embedded fonts are skipped: an
 * `@font-face` declared inside a shadow root does not register in Chromium,
 * so the faces would never load anyway - the document's font NAMES still
 * apply and resolve against installed fonts. `renderAltChunks` (embedded
 * HTML fragments) is turned off: it is the one path that would hand the
 * document's own markup to the DOM verbatim. Images are inlined as data
 * URLs, which the CSP already allows and which need no blob revocation.
 */
const RENDER_OPTIONS = {
  ignoreFonts: true,
  ignoreLastRenderedPageBreak: false,
  renderAltChunks: false,
  useBase64URL: true,
} as const;

const DOCX_RENDERER: ShadowDocumentRenderer = {
  logTag: "docx-preview",
  toolbarAriaLabel: "Word document preview controls",
  pageUnit: "page",
  containerTestId: "docx-preview-container",
  hostTestId: "docx-preview-host",
  render: async ({ blob, body, shadow, isCancelled }) => {
    // Body and style container are one element: the generated stylesheet
    // must live inside the shadow tree to reach the document at all.
    await renderAsync(blob, body, body, RENDER_OPTIONS);
    if (isCancelled()) return null;

    const wrapper = body.querySelector<HTMLElement>(".docx-wrapper");
    if (wrapper === null) {
      throw new Error("docx-preview rendered no document wrapper");
    }
    const style = document.createElement("style");
    style.textContent = VIEWER_STYLE;
    shadow.append(style);

    const pages = [...wrapper.querySelectorAll<HTMLElement>("section.docx")];
    let naturalPageWidth = 0;
    for (const page of pages) {
      naturalPageWidth = Math.max(naturalPageWidth, page.offsetWidth);
    }
    return {
      wrapper,
      pages,
      naturalPageWidth,
      dispose: null,
    };
  },
};

export default function DocxPreview(props: DocumentViewerProps): ReactNode {
  return <ShadowDocumentViewer {...props} renderer={DOCX_RENDERER} />;
}
