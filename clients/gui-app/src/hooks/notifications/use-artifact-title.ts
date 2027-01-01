import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type { ArtifactRef } from "@traycer/protocol/host/epic/artifact-titles";
import { useOpenTaskArtifactTitle } from "@/hooks/notifications/use-open-task-artifact-title";
import { artifactTitles } from "@/lib/notifications/artifact-titles";

/**
 * The artifact's present title while this is mounted, or null: not read in the
 * last minute, no title, gone, or in a task the viewer cannot open now.
 */
export function useArtifactTitle({
  epicId,
  artifactId,
}: ArtifactRef): string | null {
  const artifact = useMemo(
    () => ({ epicId, artifactId }),
    [epicId, artifactId],
  );
  const subscribe = useCallback(
    (onChange: () => void) => artifactTitles.draw(artifact, onChange),
    [artifact],
  );
  const title = useSyncExternalStore(subscribe, () =>
    artifactTitles.titleOf(artifact),
  );
  const openTaskTitle = useOpenTaskArtifactTitle(artifact);
  // Once per change of the open task, which can be ahead of the server.
  useEffect(() => {
    if (
      openTaskTitle !== undefined &&
      openTaskTitle !== artifactTitles.titleOf(artifact)
    ) {
      artifactTitles.artifactChanged(artifact);
    }
  }, [artifact, openTaskTitle]);
  return title;
}
