import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ArtifactRef } from "@traycer/protocol/host/epic/artifact-titles";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

/**
 * Titles of artifacts shown outside their task, as the pool answers them.
 * Which ones a person may see is theirs alone, so each key carries the viewer.
 */
export const artifactTitleQueryKeys = {
  all: () => [...hostQueryKeys.scope(POOL_HOST_ID), "artifact-title"] as const,
  task: (viewerUserId: string, epicId: string) =>
    [...artifactTitleQueryKeys.all(), viewerUserId, epicId] as const,
  artifact: (viewerUserId: string, { epicId, artifactId }: ArtifactRef) =>
    [...artifactTitleQueryKeys.task(viewerUserId, epicId), artifactId] as const,
};
