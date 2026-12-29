import { useCallback, useSyncExternalStore } from "react";
import type { CommentArtifactKind } from "@/lib/comments/artifact-comment-kind";
import { projectionDisplaysArtifactRecords } from "@/lib/registries/artifact-index-seam";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { useActiveEpicHandle } from "@/lib/commands/sources/open/use-active-epic-projection";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

export interface CommentWriteTarget {
  readonly epicId: string;
  readonly artifactType: CommentArtifactKind;
  readonly artifactId: string;
}

/**
 * Whether a comment may be written on the artifact now, as the task open on
 * `handle` has it. A comments surface can draw the artifact the index last
 * answered for. A write needs it live and of the same kind, in an answer
 * confirmed under the index's present standing. A task that holds its whole
 * artifact list has no such answer to wait for, and a task that is not open
 * leaves the target to the server.
 */
export function commentTargetStands(
  handle: OpenEpicStoreHandle | null,
  { epicId, artifactType, artifactId }: CommentWriteTarget,
): boolean {
  if (handle === null) return true;
  const state = handle.store.getState();
  if (projectionDisplaysArtifactRecords(state)) return true;
  const record = handle.pinnedArtifactRecordIn(state, artifactId);
  if (record === null) return true;
  return (
    record.state === "live" &&
    record.kind === artifactType &&
    getEpicSessionController()
      .readArtifactIndexSession(epicId)
      ?.pinAnswerConfirmed(artifactId) === true
  );
}

/**
 * {@link commentTargetStands} for the controls of a mounted surface, which
 * keeps the artifact answered while it is mounted. `false` with no target.
 */
export function useCommentTargetStands(
  target: CommentWriteTarget | null,
): boolean {
  const sessionHandle = useMaybeOpenEpicHandle();
  const registered = useActiveEpicHandle(
    sessionHandle === null ? (target?.epicId ?? null) : null,
  );
  const handle = target === null ? null : (sessionHandle ?? registered);
  const artifactId = target?.artifactId ?? null;
  const subscribe = useCallback(
    (listener: () => void) => {
      if (handle === null || artifactId === null) return () => undefined;
      const stopTask = handle.store.subscribe(listener);
      const stopRecords = handle.subscribeArtifactRecords(listener);
      const releaseRecord = handle.holdArtifactRecord(artifactId);
      return () => {
        stopTask();
        stopRecords();
        releaseRecord();
      };
    },
    [handle, artifactId],
  );
  return useSyncExternalStore(
    subscribe,
    () => target !== null && commentTargetStands(handle, target),
  );
}
