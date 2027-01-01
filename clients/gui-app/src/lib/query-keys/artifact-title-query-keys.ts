import type { ArtifactRef } from "@traycer/protocol/host/epic/artifact-titles";

export const artifactTitleQueryKeys = {
  /**
   * One artifact's title as `viewerUserId` may read it. It names no host: the
   * title is the same whichever peer answers, so it stays on screen when the
   * answering peer changes.
   */
  title: (viewerUserId: string, artifact: ArtifactRef) =>
    [
      "artifact-title",
      viewerUserId,
      artifact.epicId,
      artifact.artifactId,
    ] as const,
};
