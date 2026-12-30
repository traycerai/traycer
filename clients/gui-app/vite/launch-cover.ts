import { readFileSync } from "node:fs";
import type { HtmlTagDescriptor, Plugin } from "vite";
import {
  BRAND_MARK_PATHS,
  BRAND_MARK_VIEW_BOX,
  BRAND_WORD_PATH,
  BRAND_WORD_VIEW_BOX,
} from "../src/components/auth/brand-mark-paths";

const styles = readFileSync(
  new URL("./launch-cover.css", import.meta.url),
  "utf8",
);

// A box of its own around each outline: every engine can move an HTML box off
// the main thread, which none promises for an SVG element.
function outline(className: string, viewBox: string, path: string): string {
  return `<div class="${className}"><svg viewBox="${viewBox}" fill="currentColor"><path fill-rule="evenodd" clip-rule="evenodd" d="${path}"/></svg></div>`;
}

const pieces = BRAND_MARK_PATHS.map((path) =>
  outline("launch-piece", BRAND_MARK_VIEW_BOX, path),
);
const word = outline("launch-word", BRAND_WORD_VIEW_BOX, BRAND_WORD_PATH);

export interface LaunchCoverOptions {
  /** What the native window shows until the page is drawn. */
  readonly ground: string;
  readonly ink: string;
  /** Runs before the cover is first drawn. */
  readonly script: string | null;
}

/**
 * The first thing a launch draws: the Traycer mark, assembling once, in the
 * page itself rather than in the app, so it plays while the app loads.
 * `lib/launch/launch-cover.ts` takes it away.
 */
export function launchCover(options: LaunchCoverOptions): Plugin {
  const { ground, ink, script } = options;
  return {
    name: "traycer-launch-cover",
    transformIndexHtml(): HtmlTagDescriptor[] {
      return [
        {
          tag: "style",
          children: `:root{--launch-ground:${ground};--launch-ink:${ink}}\n${styles}`,
          injectTo: "head",
        },
        {
          tag: "div",
          attrs: {
            id: "launch-cover",
            "data-boot-ground": true,
            "aria-hidden": "true",
          },
          children: `<div class="launch-mark">${pieces.join("")}</div>${word}`,
          injectTo: "body-prepend",
        },
        ...(script === null
          ? []
          : [
              {
                tag: "script",
                children: script,
                injectTo: "body-prepend" as const,
              },
            ]),
      ];
    },
  };
}
