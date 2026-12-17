import { useEpicArtifact } from "@/lib/epic-selectors";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import { useDrawnIndexArtifact } from "@/stores/epics/artifact-index/use-drawn-index-artifact";
import {
  drawableIndexArtifact,
  indexArtifactStatus,
} from "@/stores/epics/artifact-index/pinned-artifact";

/**
 * A ticket's or story's live status code in the open task, `null` while it
 * is not known here: from its pin where the task is read through the index
 * lane, else from the task's projection.
 */
export function useLiveArtifactStatus(artifactId: string): number | null {
  const indexSession = useArtifactIndexSession();
  const pinned = useDrawnIndexArtifact(
    drawableIndexArtifact(
      useArtifactPin(indexSession === null ? null : artifactId, "row"),
    ),
  );
  const projected = useEpicArtifact(indexSession === null ? artifactId : null);
  if (indexSession !== null) {
    return pinned === null ? null : indexArtifactStatus(pinned);
  }
  return projected !== null && "kind" in projected ? projected.status : null;
}
