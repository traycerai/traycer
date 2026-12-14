import { useMemo } from "react";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicCommentRoomAvailability } from "@/lib/epic-selectors";
import { useEpicCommentThreadsForClient } from "./use-epic-comment-threads";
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
  const client = useEpicSessionHostClient();
  const laneThreads = useEpicLaneCommentThreads(artifactId);
  const laneDroppedAt = useEpicLaneCommentThreadsDroppedAt();
  const availability = useEpicCommentRoomAvailability();
  const query = useEpicCommentThreadsForClient({
    client,
    epicId,
    artifactId,
    artifactType,
    options: { enabled: availability.kind === "available", laneDroppedAt },
  });
  return useMemo(
    () =>
      resolveArtifactCommentThreads({
        laneThreads,
        laneDroppedAt,
        pollThreads: query.data?.threads ?? null,
        pollRequestedAt: query.data?.requestedAt ?? null,
      }).threads,
    [laneThreads, laneDroppedAt, query.data],
  );
}
