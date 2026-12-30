import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import { useRegisteredArtifactIndexSession } from "@/hooks/epic/use-registered-artifact-index-session";
import { wholeListArtifactAnswer } from "@/lib/registries/artifact-index-seam";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useArtifactPinOn } from "@/stores/epics/artifact-index/use-artifact-pin";
import { isOpenableEpicNodeKind } from "@/stores/epics/canvas/types";

type FoundArtifact = Pick<EpicIndexArtifact, "id" | "kind" | "title">;

/** An artifact of the open task that opens, or why it does not. */
export type TaskArtifactAnswer =
  | {
      readonly kind: "live";
      readonly artifact: FoundArtifact;
      /** The computer the task is read from. */
      readonly hostId: string;
    }
  | {
      readonly kind: "gone" | "not-ready" | "not-allowed";
      readonly notice: string;
    };

const GONE: TaskArtifactAnswer = {
  kind: "gone",
  notice: "This artifact is no longer in the task",
};
const NOT_READY: TaskArtifactAnswer = {
  kind: "not-ready",
  notice: "This artifact can't be opened yet",
};
const NOT_HERE: TaskArtifactAnswer = {
  kind: "not-allowed",
  notice: "This artifact can't be opened here",
};

/**
 * Looks an artifact of the open task up at the click. Where the task is read
 * through the index lane, the caller holds the artifact's pin while it is on
 * screen, and the look goes by its answer.
 */
export function useTaskArtifactLookup(
  taskId: string,
  artifactId: string,
): () => TaskArtifactAnswer {
  const indexSession = useRegisteredArtifactIndexSession(taskId);
  const pinned = useArtifactPinOn(indexSession, artifactId, "row");
  return () => {
    const handle = getOpenEpicRegistry().peek(taskId);
    if (handle === null) return GONE;
    let artifact: FoundArtifact;
    if (indexSession === null) {
      const state = handle.store.getState();
      const answer = wholeListArtifactAnswer(state, artifactId);
      if (answer === "deleted") return GONE;
      if (answer === "unanswered") return NOT_READY;
      artifact = state.artifacts.byId[artifactId];
    } else {
      if (pinned === null || pinned.state === "pending") return NOT_READY;
      if (pinned.state !== "live") return GONE;
      artifact = pinned.row.artifact;
    }
    return isOpenableEpicNodeKind(artifact.kind)
      ? { kind: "live", artifact, hostId: handle.hostId }
      : NOT_HERE;
  };
}
