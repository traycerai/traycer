import { useEffect, useState, type ReactNode } from "react";
import { buildDocxFixture } from "@traycer-clients/shared/test-fixtures/docx-document";
import type { DocumentViewerProps } from "@/components/epic-canvas/document-preview/lazy-document-viewer";
import DocxPreview from "@/components/epic-canvas/docx-preview/docx-preview";
import PdfPreview from "@/components/epic-canvas/pdf-preview/pdf-preview";
import PptxPreview from "@/components/epic-canvas/pptx-preview/pptx-preview";
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import { DEFAULT_UI_FONT_SIZE } from "@/stores/settings/settings-store";
import { buildDeck, buildPdf } from "./harbour-documents";
import { mountFindFixture } from "./page-find-harness";

// One document tile, `?viewer=pdf|docx|pptx`, showing a real file in the real
// viewer; `?viewer=markdown` is a tile the change does not reach. With
// `&held`, the viewer arrives only when the spec asks, as its code does the
// first time a file of its kind is opened.

/**
 * One line a page. "harbour" twice on the first, once with a capital, and once
 * on the third, so that there is a hit to step to below the window.
 */
const PAGES = [
  "A harbour by the Harbour wall.",
  "Nothing to see on this page.",
  "The last harbour.",
];
const REPLACED_PAGES = ["One harbour only."];

function buildDocx(pages: readonly string[]): Uint8Array {
  return buildDocxFixture({
    pages: pages.map((line) => ({ paragraphs: [[line]] })),
    inlineImagePng: null,
  });
}

const VIEWERS = {
  pdf: { Viewer: PdfPreview, build: buildPdf },
  docx: { Viewer: DocxPreview, build: buildDocx },
  pptx: { Viewer: PptxPreview, build: buildDeck },
};

const query = new URLSearchParams(window.location.search);

function blobUrl(bytes: Uint8Array): string {
  return URL.createObjectURL(new Blob([bytes.slice().buffer]));
}

declare global {
  interface Window {
    __documentFind?: {
      /** Brings in the viewer a `held` tile is waiting for. */
      readonly showViewer: () => void;
      /** Gives the viewer a new version of the file, of one page. */
      readonly replaceFile: () => void;
    };
  }
}

function DocumentViewer(props: {
  readonly kind: keyof typeof VIEWERS;
}): ReactNode {
  const { Viewer, build } = VIEWERS[props.kind];
  const [shown, setShown] = useState(!query.has("held"));
  const [url, setUrl] = useState(() => blobUrl(build(PAGES)));
  useEffect(() => {
    window.__documentFind = {
      showViewer: () => setShown(true),
      replaceFile: () => setUrl(blobUrl(build(REPLACED_PAGES))),
    };
  }, [build]);
  const viewerProps: DocumentViewerProps = {
    url,
    fileName: `harbour.${props.kind}`,
    compact: false,
    toolbarActions: null,
    onRenderFailure: () => {
      document.body.dataset.renderFailed = "true";
    },
  };
  return shown ? <Viewer {...viewerProps} /> : <p>Loading</p>;
}

// Exported for fast refresh, which wants a component file to export one.
export function DocumentTile(): ReactNode {
  const viewer = query.get("viewer");
  const kind =
    viewer === "pdf" || viewer === "docx" || viewer === "pptx" ? viewer : null;
  return (
    <TileFindScope
      node={{
        id: "report",
        instanceId: "report-tile",
        type: kind === null ? "spec" : "workspace-file",
      }}
      viewTabId="view"
      tileId="pane"
      epicId="epic"
      isActive
    >
      {kind === null ? (
        <article>A Markdown document.</article>
      ) : (
        <DocumentViewer kind={kind} />
      )}
    </TileFindScope>
  );
}

// The app's own text size, which every width in the toolbar and the bar follows.
document.documentElement.style.fontSize = `${String(DEFAULT_UI_FONT_SIZE)}px`;
mountFindFixture(DocumentTile);
