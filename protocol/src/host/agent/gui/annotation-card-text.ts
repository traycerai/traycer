import type { BrowserSessionInfo } from "@traycer/protocol/host/browser/contracts";
import type {
  BrowserAnnotationRecord,
  CanvasAnnotationRecord,
} from "@traycer/protocol/persistence/epic/messages";

/**
 * What an annotation card attached to a message draws of its record beyond
 * the record's own comment, counts and image: a browser card's staleness
 * hint, and a canvas card's title and label. The app's card reads them here;
 * so does the focused view's copy of a person's message, which keeps only
 * what these read.
 */

type AnnotationStalenessHint = "navigated" | "closed" | null;

export const ANNOTATION_STALENESS_COPY = {
  navigated: "page has navigated",
  closed: "source tab closed",
} as const;

/**
 * Cosmetic composer hint. "closed" is reserved for a tab the live session
 * list positively still names and whose status says it is gone. A missing
 * session, an unregistered tabId on a real session, or no sessions feed
 * makes no claim - those are UNKNOWN, not closed. So is a record whose page
 * address was withheld (an empty `pageUrl`): whether the tab navigated is
 * unknown, not "navigated".
 */
export function annotationStalenessHint(
  record: BrowserAnnotationRecord,
  sessions: ReadonlyArray<BrowserSessionInfo> | null,
): AnnotationStalenessHint {
  const source = record.source;
  if (sessions === null || source.kind === "canvas") return null;
  for (const session of sessions) {
    if (session.sessionId !== source.sessionId) continue;
    for (const tab of session.tabs) {
      if (tab.tabId !== source.tabId) continue;
      if (tab.status === "closing" || tab.status === "crashed") {
        return "closed";
      }
      if (source.pageUrl === "") return null;
      return tab.url === source.pageUrl ? null : "navigated";
    }
    return null;
  }
  return null;
}

/**
 * A canvas card's two lines: its title (the comment, or the board's file
 * name and the first element's tag when there is none) and its label (the
 * first element's quoted text, accessible name or text preview, else the
 * comment).
 */
export function canvasAnnotationCardText(record: CanvasAnnotationRecord): {
  readonly title: string;
  readonly label: string;
} {
  const element = record.elements.at(0);
  const quote = element?.textRange?.quote;
  const label =
    quote ?? element?.accessibleName ?? element?.textPreview ?? record.comment;
  const board =
    record.source.boardPath.split("/").at(-1) ?? record.source.boardPath;
  const title =
    record.comment.trim() ||
    [board, element?.tagName].filter(Boolean).join(" · ");
  return { title, label };
}
