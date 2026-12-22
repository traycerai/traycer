import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  candidateWorkspaceFileRefsForAbsoluteLinkPath,
  candidateWorkspaceFileRefsForRelativeLinkPath,
} from "@/components/epic-canvas/workspace-file/workspace-file-link-ref";
import type { ArtifactDragIdentity } from "@/components/epic-canvas/dnd/use-artifact-drag-source";
import { EPIC_NODE_LABELS } from "@/lib/artifacts/node-display";
import { projectedArtifactForLinkPath } from "@/lib/artifacts/projected-artifact-for-link";
import type { HostRpcRegistry } from "@/lib/host";
import { isAbsolutePath } from "@/lib/path/cross-platform-path";
import { artifactEpicIdFromLinkPath } from "@/markdown/links/artifact-link-path";
import type { WorkspaceFileRef } from "@/stores/epics/canvas/types";
import type { ArtifactsSlice } from "@/stores/epics/open-epic/types";

/** Where a chat's file links resolve, as their click does (`buildChatLinkPolicy`). */
export interface ChatFileLinkScope {
  readonly epicId: string;
  /** The chat's host, which the tile a link opens is stamped with. */
  readonly hostId: string;
  /** That host's client; `null` while there is none to ask about a file. */
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly workspaceRoots: ReadonlyArray<string>;
}

const NO_FILES: ReadonlyArray<WorkspaceFileRef> = [];

/**
 * The files a link's path can name, in the order a click tries them: it opens
 * the first that exists. None for a path into a task's documents.
 */
export function chatFileLinkCandidates(
  path: string,
  scope: ChatFileLinkScope,
): ReadonlyArray<WorkspaceFileRef> {
  if (artifactEpicIdFromLinkPath(path) !== null) return NO_FILES;
  const { hostId, workspaceRoots } = scope;
  const candidates = isAbsolutePath(path)
    ? candidateWorkspaceFileRefsForAbsoluteLinkPath(
        hostId,
        workspaceRoots,
        path,
      )
    : candidateWorkspaceFileRefsForRelativeLinkPath(
        hostId,
        workspaceRoots,
        path,
      );
  return candidates ?? NO_FILES;
}

/**
 * The document of the open task a link's path names. `null` for one the task
 * does not list, and for another task's, whose click goes to that task.
 */
export function chatDocumentAtLinkPath(
  path: string,
  scope: ChatFileLinkScope,
  artifacts: ArtifactsSlice,
): ArtifactDragIdentity | null {
  const listed = projectedArtifactForLinkPath(artifacts, path, scope.epicId);
  if (listed === null) return null;
  const { artifactId, kind } = listed;
  return {
    id: artifactId,
    type: kind,
    name: artifacts.byId[artifactId].title || EPIC_NODE_LABELS[kind],
    hostId: scope.hostId,
  };
}
