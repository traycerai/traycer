import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import type { FileArtifactVersionState } from "@/hooks/epic/use-epic-file-artifact-version";
import { createContext, useMemo } from "react";

export interface FileCommentScope {
  readonly epicId: string;
  readonly artifactId: string;
  readonly viewTabId: string;
  readonly tileId: string;
  readonly sha256: string;
}

export const FileCommentContext = createContext<FileCommentScope | null>(null);

export function useFileCommentScope(
  epicId: string,
  node: EpicArtifactRef,
  viewTabId: string | null,
  version: FileArtifactVersionState,
): FileCommentScope | null {
  const { id: artifactId, instanceId: tileId } = node;
  const sha256 =
    version.selectedVersion === null ? version.object?.sha256 : undefined;
  return useMemo(
    () =>
      viewTabId === null || sha256 === undefined
        ? null
        : {
            epicId,
            artifactId,
            tileId,
            viewTabId,
            sha256,
          },
    [epicId, artifactId, tileId, viewTabId, sha256],
  );
}
