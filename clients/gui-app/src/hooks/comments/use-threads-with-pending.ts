import { useEffect, useMemo } from "react";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { settleListedComments } from "@/lib/comments/pending-comment-sender";
import {
  usePendingComments,
  type PendingComment,
} from "@/stores/comments/pending-comment-store";

function withPendingThreads(
  threads: readonly CommentThreadWire[] | null,
  pending: readonly PendingComment[],
): readonly CommentThreadWire[] | null {
  const listed = new Set(threads?.map((thread) => thread.threadId));
  const absent = pending.filter(({ thread }) => !listed.has(thread.threadId));
  return absent.length === 0
    ? threads
    : [...(threads ?? []), ...absent.map(({ thread }) => thread)];
}

/**
 * An artifact's resolved thread list with its pending comments added. Every
 * surface that resolves a list passes it through here, so each shows a comment
 * from the press on. The list's own thread takes a pending comment's place in
 * the same render, and the comment stays pending until it is saved.
 */
export function useThreadsWithPending(
  epicId: string,
  artifactId: string,
  threads: readonly CommentThreadWire[] | null,
): readonly CommentThreadWire[] | null {
  const pending = usePendingComments(epicId, artifactId);
  useEffect(() => {
    settleListedComments(pending, threads);
  }, [pending, threads]);
  return useMemo(
    () => withPendingThreads(threads, pending),
    [threads, pending],
  );
}
