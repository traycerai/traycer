import type { CommentedSurface } from "@/components/comments/commented-surface";

/**
 * A view that never moves what the comment is on, for a case about what its
 * box holds rather than where it is.
 */
export const STILL_COMMENT_SURFACE: CommentedSurface = {
  pane: () => null,
  locate: ({ rect }) => ({ pressed: rect, whole: rect }),
  onMove: () => () => undefined,
  boardName: () => null,
  bringIntoView: () => undefined,
};
