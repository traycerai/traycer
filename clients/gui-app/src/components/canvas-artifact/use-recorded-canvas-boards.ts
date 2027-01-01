import { useMemo } from "react";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { artifactTreePath } from "@/lib/artifacts/artifact-object-paths";
import { createHostObjectReader } from "@/lib/sandbox/artifact-serving/host-object-reader";
import type {
  ArtifactProjection,
  ArtifactsSlice,
} from "@/stores/epics/open-epic/types";
import type { CanvasBoards } from "./canvas-artifact-surface";

/** A canvas's own files: where they are, and what reads them. */
export type CanvasFiles = Omit<CanvasBoards, "resolveOutsideReference">;

/** A canvas's files as the task's records have them, read from its host. */
export function useRecordedCanvasBoards(
  epicId: string,
  artifactId: string,
  recorded: {
    readonly artifact: ArtifactProjection;
    readonly artifacts: ArtifactsSlice;
  } | null,
): CanvasFiles | null {
  const client = useEpicSessionHostClient();
  const readSpan = useMemo(
    () =>
      createHostObjectReader({
        epicId,
        request: (method, params, signal) =>
          client === null
            ? // No computer to ask yet, which says nothing about the file.
              Promise.resolve({ kind: "unavailable", reason: "not-downloaded" })
            : client.requestWithSignal(method, params, signal),
      }),
    [epicId, client],
  );
  return recorded === null
    ? null
    : {
        manifest: recorded.artifact.head ?? null,
        treePath: artifactTreePath(recorded.artifacts, artifactId),
        readSpan,
      };
}
