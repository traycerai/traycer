import { useEpicArtifact } from "@/lib/epic-selectors";
import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useArtifactPinOn } from "@/stores/epics/artifact-index/use-artifact-pin";
import { useDrawnIndexArtifact } from "@/stores/epics/artifact-index/use-drawn-index-artifact";
import {
  drawableIndexArtifact,
  indexArtifactStatus,
} from "@/stores/epics/artifact-index/pinned-artifact";

/**
 * A ticket's or story's live status code in the open task, `null` while it
 * is not known here: from its pin where the task is read through the index
 * lane, held or not, else from the task's projection.
 */
export function useLiveArtifactStatus(artifactId: string): number | null {
  const display = useArtifactIndexDisplaySession();
  const pinned = useDrawnIndexArtifact(
    drawableIndexArtifact(useArtifactPinOn(display, artifactId, "row")),
  );
  const projected = useEpicArtifact(display === null ? artifactId : null);
  if (display !== null) {
    return pinned === null ? null : indexArtifactStatus(pinned);
  }
  return projected !== null && "kind" in projected ? projected.status : null;
}
