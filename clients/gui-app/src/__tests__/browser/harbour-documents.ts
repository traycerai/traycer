import {
  BASE_DECK,
  BASE_SLIDE,
  buildPptx,
  paragraphXml,
  runXml,
  shapeXml,
  xfrmXml,
} from "@/components/epic-canvas/pptx-preview/__tests__/pptx-fixtures";

// Real documents a fixture can build, one line of text to a page or a slide.

/** A PDF of one line of Helvetica a page, with its cross-reference table. */
export function buildPdf(pages: readonly string[]): Uint8Array {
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

export function buildDeck(pages: readonly string[]): Uint8Array {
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
