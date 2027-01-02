import type { Options } from "html-to-image";

const loadRasteriser = () => import("html-to-image");

/**
 * Brings the code that draws an element as a picture, for a place that offers
 * it: a browser refuses a clipboard write that comes too long after the press.
 */
export function preloadElementToPng(): void {
  loadRasteriser().catch(() => undefined);
}

/** An element as a PNG, or `null` when the browser drew nothing. */
export async function elementToPng(
  element: HTMLElement,
  options: Options,
): Promise<Blob | null> {
  const { toBlob } = await loadRasteriser();
  return toBlob(element, options);
}
