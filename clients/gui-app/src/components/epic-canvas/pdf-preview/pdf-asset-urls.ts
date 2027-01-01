/**
 * Where pdf.js should look for the data files `vite/pdfjs-assets.ts` copies
 * next to the bundle. Without these the viewer renders CJK documents and
 * scanned pages incorrectly rather than failing - see that plugin's comment.
 */

import { version as pdfjsVersion } from "pdfjs-dist";
import {
  PDFJS_ASSET_DIR,
  webPdfjsAssetDir,
} from "@/components/epic-canvas/pdf-preview/pdf-asset-dir";
import { isWebApp } from "@/lib/mobile-app";

export interface PdfDataFileUrls {
  readonly cMapUrl: string;
  readonly cMapPacked: boolean;
  readonly standardFontDataUrl: string;
  readonly wasmUrl: string;
  readonly iccUrl: string;
}

/**
 * Resolved against `document.baseURI`, which is correct for the Vite dev
 * server's origin, the desktop's `app://renderer/` scheme and Capacitor's
 * local origin. The website is served from the root of its origin while its
 * page address is a route (`/task/...`), so there the path starts at the root. The
 * trailing slash is load-bearing - pdf.js appends filenames to these and
 * rejects a base without one.
 */
function dataFileUrl(directory: string): string {
  const folder = isWebApp()
    ? `/${webPdfjsAssetDir(pdfjsVersion)}`
    : PDFJS_ASSET_DIR;
  return new URL(`${folder}/${directory}/`, document.baseURI).href;
}

export function pdfDataFileUrls(): PdfDataFileUrls {
  return {
    cMapUrl: dataFileUrl("cmaps"),
    // The shipped CMaps are the binary `.bcmap` form, not the ASCII originals.
    cMapPacked: true,
    standardFontDataUrl: dataFileUrl("standard_fonts"),
    wasmUrl: dataFileUrl("wasm"),
    iccUrl: dataFileUrl("iccs"),
  };
}
