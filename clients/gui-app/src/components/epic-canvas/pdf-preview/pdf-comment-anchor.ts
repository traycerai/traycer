const UNITS = 10_000;

export interface PdfCommentBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface PdfCommentAnchor {
  readonly page: number;
  readonly box: PdfCommentBox;
}

/** Coordinates refer to the displayed page with the viewer's rotation reset. */
export function rotatePdfCommentBox(
  box: PdfCommentBox,
  rotation: number,
): PdfCommentBox {
  const { left, top, right, bottom } = box;
  switch ((rotation + 360) % 360) {
    case 90:
      return {
        left: UNITS - bottom,
        top: left,
        right: UNITS - top,
        bottom: right,
      };
    case 180:
      return {
        left: UNITS - right,
        top: UNITS - bottom,
        right: UNITS - left,
        bottom: UNITS - top,
      };
    case 270:
      return {
        left: top,
        top: UNITS - right,
        right: bottom,
        bottom: UNITS - left,
      };
    default:
      return box;
  }
}

export function pageBounds(page: HTMLElement): DOMRect {
  const rect = page.getBoundingClientRect();
  return new DOMRect(
    rect.x + page.clientLeft,
    rect.y + page.clientTop,
    page.clientWidth,
    page.clientHeight,
  );
}

export function pdfCommentBox(
  rect: PdfCommentBox,
  page: DOMRect,
): PdfCommentBox | null {
  if (page.width <= 0 || page.height <= 0) return null;
  const unit = (value: number, start: number, size: number): number =>
    Math.round(Math.max(0, Math.min(1, (value - start) / size)) * UNITS);
  const left = unit(rect.left, page.left, page.width);
  const top = unit(rect.top, page.top, page.height);
  const right = unit(rect.right, page.left, page.width);
  const bottom = unit(rect.bottom, page.top, page.height);
  return left < right && top < bottom ? { left, top, right, bottom } : null;
}

export function placePdfCommentBox(
  element: HTMLElement,
  box: PdfCommentBox,
): void {
  element.style.left = String(box.left / 100) + "%";
  element.style.top = String(box.top / 100) + "%";
  element.style.width = String((box.right - box.left) / 100) + "%";
  element.style.height = String((box.bottom - box.top) / 100) + "%";
}

export function encodePdfCommentBox(
  sha256: string,
  box: PdfCommentBox,
): string {
  return [sha256, "pdf", box.left, box.top, box.right, box.bottom].join(":");
}

export function readPdfCommentAnchor(
  artboard: string | undefined,
  elementId: string | null | undefined,
  sha256: string,
): PdfCommentAnchor | null {
  const pageLabel = /^Page ([1-9]\d{0,8})$/.exec(artboard ?? "");
  const id =
    /^([a-f0-9]{64}):pdf:(\d{1,5}):(\d{1,5}):(\d{1,5}):(\d{1,5})$/.exec(
      elementId ?? "",
    );
  if (pageLabel === null || id === null || id[1] !== sha256) return null;
  const left = Number(id[2]);
  const top = Number(id[3]);
  const right = Number(id[4]);
  const bottom = Number(id[5]);
  if (left >= right || top >= bottom || right > UNITS || bottom > UNITS)
    return null;
  return { page: Number(pageLabel[1]), box: { left, top, right, bottom } };
}
