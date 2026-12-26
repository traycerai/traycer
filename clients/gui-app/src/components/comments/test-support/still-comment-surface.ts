import type { CommentedSurface } from "@/components/comments/commented-surface";

/**
 * A view that draws nothing and never moves, for a case about what a comment's
 * box holds rather than where it is.
 */
export const STILL_COMMENT_SURFACE: CommentedSurface = {
  pane: () => null,
  locate: () => "not-shown",
  onMove: () => () => undefined,
  boardName: () => null,
  bringIntoView: () => undefined,
};
