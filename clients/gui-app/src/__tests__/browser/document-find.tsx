import { useEffect, useState, type ReactNode } from "react";
import { buildDocxFixture } from "@traycer-clients/shared/test-fixtures/docx-document";
import type { DocumentViewerProps } from "@/components/epic-canvas/document-preview/lazy-document-viewer";
import DocxPreview from "@/components/epic-canvas/docx-preview/docx-preview";
import PdfPreview from "@/components/epic-canvas/pdf-preview/pdf-preview";
import PptxPreview from "@/components/epic-canvas/pptx-preview/pptx-preview";
import {
  BASE_DECK,
  BASE_SLIDE,
  buildPptx,
  paragraphXml,
  runXml,
  shapeXml,
  xfrmXml,
} from "@/components/epic-canvas/pptx-preview/__tests__/pptx-fixtures";
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import { DEFAULT_UI_FONT_SIZE } from "@/stores/settings/settings-store";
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

/** A PDF of one line of Helvetica a page, with its cross-reference table. */
function buildPdf(pages: readonly string[]): Uint8Array {
  // Objects 1 to 3 are the catalog, the page tree and the font; each page
  // then takes two, itself and its drawing.
  const kids = pages.map((_, index) => `${String(4 + index * 2)} 0 R`);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${String(pages.length)} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...pages.flatMap((line, index) => {
      const drawing = `BT /F1 36 Tf 72 700 Td (${line}) Tj ET`;
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${String(5 + index * 2)} 0 R >>`,
        `<< /Length ${String(drawing.length)} >>\nstream\n${drawing}\nendstream`,
      ];
    }),
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((body, index) => {
    const offset = pdf.length;
    pdf += `${String(index + 1)} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const entries = offsets.map(
    (offset) => `${String(offset).padStart(10, "0")} 00000 n \n`,
  );
  const size = String(objects.length + 1);
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n${entries.join("")}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${String(pdf.length)}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

function buildDocx(pages: readonly string[]): Uint8Array {
  return buildDocxFixture({
    pages: pages.map((line) => ({ paragraphs: [[line]] })),
    inlineImagePng: null,
  });
}

function buildDeck(pages: readonly string[]): Uint8Array {
  return buildPptx({
    ...BASE_DECK,
    slides: pages.map((line) => ({
      ...BASE_SLIDE,
      shapes: shapeXml({
        id: 2,
        box: xfrmXml({ xPx: 48, yPx: 48, widthPx: 800, heightPx: 120 }),
        preset: "rect",
        spPrExtra: "",
        cNvPrChildren: "",
        bodyPrAttrs: "",
        paragraphs: paragraphXml("", runXml(line, "")),
      }),
    })),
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
