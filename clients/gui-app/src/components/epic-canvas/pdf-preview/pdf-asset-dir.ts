/**
 * The folder pdf.js's data files are served from. The build plugin
 * (`vite/pdfjs-assets.ts`) copies into it and `pdf-asset-urls.ts` points at it.
 * A leaf with no imports, because a Vite config loads it too.
 */
export const PDFJS_ASSET_DIR = "pdfjs";

/**
 * The website's folder. All its releases share `app-assets/`, where a file is
 * never replaced, so the name carries the version of `pdfjs-dist`: a new
 * release cannot change these files under an open tab.
 */
export function webPdfjsAssetDir(pdfjsVersion: string): string {
  return `app-assets/pdfjs-${pdfjsVersion}`;
}
