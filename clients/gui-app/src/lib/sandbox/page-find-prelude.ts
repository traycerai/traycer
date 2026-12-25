import { PAPER_HIGHLIGHT } from "@/lib/find-engine/range-highlighter";
import { createPageFinder, type PageFindPosition } from "./page-finder";

/** What the app asks of the finder in a served page (`traycer/find`). */
export type PageFindCommand =
  | {
      readonly kind: "search";
      readonly requestId: number;
      readonly query: string;
      readonly matchCase: boolean;
      /** See `PageFinder.search`. */
      readonly resumeAt: number | null;
    }
  | { readonly kind: "step"; readonly direction: 1 | -1 }
  | { readonly kind: "clear" };

/**
 * The finder's answer (`traycer/notifications/find`): after each search and
 * step, and again when the page changed under the search.
 */
export interface PageFindReport extends PageFindPosition {
  /** The search this belongs to, so an answer to older words is told apart. */
  readonly requestId: number;
}

/**
 * Serialized into the page with `toString()`, as the finder is, so it takes
 * the finder as an argument instead of closing over it.
 */
function pageFindBootstrap(createFinder: typeof createPageFinder): void {
  document.currentScript?.remove();
  const isFindMessage = (
    data: unknown,
  ): data is { readonly params: PageFindCommand } =>
    typeof data === "object" &&
    data !== null &&
    "method" in data &&
    data.method === "traycer/find";
  const host = window.parent;
  let requestId = 0;
  const report = (position: PageFindPosition): void => {
    host.postMessage(
      {
        jsonrpc: "2.0",
        method: "traycer/notifications/find",
        params: { ...position, requestId },
      },
      "*",
    );
  };
  const finder = createFinder(report);
  const onMessage = (event: MessageEvent<unknown>): void => {
    if (event.source !== host || !isFindMessage(event.data)) return;
    event.stopImmediatePropagation();
    const command = event.data.params;
    if (command.kind === "clear") {
      finder.clear();
    } else if (command.kind === "step") {
      report(finder.step(command.direction));
    } else {
      requestId = command.requestId;
      report(finder.search(command.query, command.matchCase, command.resumeAt));
    }
  };
  // For capture and before any script of the page, so it comes first and the
  // page never hears that the reader searches it.
  window.addEventListener("message", onMessage, true);
}

/**
 * The highlight rules stand in the document from the start, so a search adds
 * nothing to the page.
 */
const HIGHLIGHT_STYLE = `<style>
::highlight(traycer-find-match) { ${PAPER_HIGHLIGHT.match} }
::highlight(traycer-find-current) { ${PAPER_HIGHLIGHT.active} }
</style>`;

export function buildPageFindPrelude(): string {
  return `${HIGHLIGHT_STYLE}<script>(${pageFindBootstrap.toString()})(${createPageFinder.toString()});</script>`;
}
