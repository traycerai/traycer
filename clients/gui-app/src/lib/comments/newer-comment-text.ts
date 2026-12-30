import type { JsonContent } from "@traycer/protocol/common/registry";
import { sameDraftHostContent } from "@/stores/home/landing-draft-content";

/** What was written in place of a comment's text. */
export interface WrittenEdit {
  readonly content: JsonContent;
  /** The comment's text that the person saw as they wrote it. */
  readonly over: JsonContent;
}

export const CHANGED_WHILE_EDITING =
  "This comment was changed while you were editing";
export const DELETED_WHILE_EDITING =
  "This comment was deleted while you were editing";

/**
 * The comment's text now, where saving the edit would replace a change that the
 * person has not seen. `null` where it would not.
 */
export function newerCommentText(
  { content, over }: WrittenEdit,
  now: JsonContent,
): JsonContent | null {
  return sameDraftHostContent(now, over) || sameDraftHostContent(now, content)
    ? null
    : now;
}
