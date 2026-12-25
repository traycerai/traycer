import {
  settleListedThreadChanges,
  withPendingThreadChanges,
} from "@/lib/comments/pending-thread-changes";
import { usePendingThreadChanges } from "@/stores/comments/pending-thread-change-store";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { useEffect, useMemo } from "react";
import type { Records } from "../records";

export type Thread = CommentThreadWire;
export type Comment = Thread["comments"][number];

const NONE: readonly Thread[] = [];

/** An artifact's threads as its computer lists them. */
export function listedThreads(
  records: Records | null,
  artifactId: string,
): readonly Thread[] {
  const own = records?.threads.filter((row) => row.artifactId === artifactId);
  return own === undefined || own.length === 0 ? NONE : own;
}

/**
 * An artifact's threads with the replies, edits and resolves on their way
 * already in place.
 */
export function useThreads(
  taskId: string,
  artifactId: string,
  records: Records | null,
): readonly Thread[] {
  const changes = usePendingThreadChanges(taskId, artifactId);
  const listed = useMemo(
    () => listedThreads(records, artifactId),
    [records, artifactId],
  );
  useEffect(() => {
    settleListedThreadChanges(taskId, artifactId, listed);
  }, [taskId, artifactId, changes, listed]);
  return useMemo(
    () => withPendingThreadChanges(listed, changes) ?? NONE,
    [listed, changes],
  );
}

export interface NumberedThread {
  readonly thread: Thread;
  /** Counts from the oldest thread, so a new one never renumbers another. */
  readonly number: number;
}

export function numberedThreads(
  threads: readonly Thread[],
): readonly NumberedThread[] {
  return [...threads]
    .sort(
      (a, b) =>
        a.createdAt - b.createdAt || a.threadId.localeCompare(b.threadId),
    )
    .map((thread, index) => ({ thread, number: index + 1 }));
}
