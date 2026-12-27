import { useMemo } from "react";
import type { ArtifactCommentTarget } from "@/hooks/epic/use-artifact-comment-target";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import type { CommentArtifactKind } from "@/lib/comments/artifact-comment-kind";
import { useEpicCommentRoomAvailability } from "@/lib/epic-selectors";
import { useEpicCommentThreadsForClient } from "./use-epic-comment-threads";
import { useThreadsWithPending } from "./use-threads-with-pending";
import {
  resolveArtifactCommentThreads,
  useEpicLaneCommentThreads,
  useEpicLaneCommentThreadsDroppedAt,
} from "./use-lane-comment-threads";

export function useFrameCommentThreads(
  epicId: string,
  artifactId: string,
  artifactType: "canvas" | "html" | "file",
) {
  return useListedThreads(epicId, artifactId, artifactType);
}

/**
 * Whether the comments panel lists a thread nobody has resolved for the open
 * artifact. False where that panel shows no comments.
 */
export function useHasOpenCommentThread(
  epicId: string,
  artifactId: string | null,
  target: ArtifactCommentTarget | null,
): boolean {
  const kind = target?.commentable === true ? target.kind : null;
  const threads = useListedThreads(epicId, artifactId ?? "", kind);
  return threads?.some((thread) => !thread.resolved) ?? false;
}

/** Null for `artifactType` reads nothing. */
function useListedThreads(
  epicId: string,
  artifactId: string,
  artifactType: CommentArtifactKind | null,
) {
  const client = useEpicSessionHostClient();
  const laneThreads = useEpicLaneCommentThreads(artifactId);
  const laneDroppedAt = useEpicLaneCommentThreadsDroppedAt();
  const availability = useEpicCommentRoomAvailability();
  const query = useEpicCommentThreadsForClient({
    client,
    epicId,
    artifactId,
    artifactType: artifactType ?? "spec",
    options: {
      enabled: artifactType !== null && availability.kind === "available",
      laneDroppedAt,
    },
  });
  const threads = useMemo(
    () =>
      resolveArtifactCommentThreads({
        laneThreads,
        laneDroppedAt,
        pollThreads: query.data?.threads ?? null,
        pollRequestedAt: query.data?.requestedAt ?? null,
      }).threads,
    [laneThreads, laneDroppedAt, query.data],
  );
  return useThreadsWithPending(epicId, artifactId, threads);
}
