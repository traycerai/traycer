import { useMemo } from "react";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { useFrameCommentThreads } from "@/hooks/comments/use-frame-comment-threads";

export interface OrderedFrameThread {
  readonly thread: CommentThreadWire;
  readonly number: number;
}

/**
 * Pins are numbered in the order their threads were created, resolved threads
 * included, so a new comment takes the next number and no other pin's number
 * changes. Only deleting a thread moves the later numbers down. Where an anchor
 * sits in its page plays no part: the comment list orders by that.
 */
export function orderFrameThreads(
  threads: readonly CommentThreadWire[],
): readonly OrderedFrameThread[] {
  return [...threads]
    .sort(byCreation)
    .map((thread, index): OrderedFrameThread => ({
      thread,
      number: index + 1,
    }));
}

export function useOrderedFrameThreads(
  epicId: string,
  artifactId: string,
  artifactType: "canvas" | "html",
): readonly OrderedFrameThread[] | null {
  const threads = useFrameCommentThreads(epicId, artifactId, artifactType);
  return useMemo(
    () => (threads === null ? null : orderFrameThreads(threads)),
    [threads],
  );
}

function byCreation(a: CommentThreadWire, b: CommentThreadWire): number {
  return a.createdAt - b.createdAt || a.threadId.localeCompare(b.threadId);
}
