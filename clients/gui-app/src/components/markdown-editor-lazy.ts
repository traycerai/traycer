import { useLayoutEffect } from "react";
import { deferredView } from "@/components/deferred-view";

/**
 * The editor behind `MarkdownEditPreview`. Its library is larger than any page
 * that shows one, and most openings of those pages show none.
 */
export const markdownEditor = deferredView("The editor", () =>
  import("@/components/markdown-code-mirror-editor").then(
    (module) => module.MarkdownCodeMirrorEditor,
  ),
);

/**
 * For a place that reads the text it then shows in an editor as tall as that
 * text: the editor loads beside the text, so what is below it does not move
 * down a moment after the text arrives. `reading` is false while the place is
 * not on screen.
 */
export function useMarkdownEditorBesideRead(reading: boolean): void {
  useLayoutEffect(() => {
    if (!reading) return;
    // The editor itself shows a failed load.
    markdownEditor.preload().catch(() => undefined);
  }, [reading]);
}
