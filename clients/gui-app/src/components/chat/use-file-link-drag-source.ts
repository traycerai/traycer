import { useDraggable, type DraggableSyntheticListeners } from "@dnd-kit/core";
import { createContext, use, useId, useMemo, useState } from "react";
import {
  chatDocumentAtLinkPath,
  chatFileLinkCandidates,
  type ChatFileLinkScope,
} from "@/components/chat/chat-file-link-targets";
import {
  CHAT_ARTIFACT_DND_TYPE,
  WORKSPACE_FILE_DND_TYPE,
  type EpicCanvasChatArtifactDragData,
  type EpicCanvasWorkspaceFileDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { useArtifactDragSource } from "@/components/epic-canvas/dnd/use-artifact-drag-source";
import { useDragSourceDisabled } from "@/components/epic-canvas/dnd/use-drag-source-disabled";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { useHostQueries } from "@/hooks/host/use-host-queries";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import type { HostRpcRegistry } from "@/lib/host";
import { EXISTENCE_PROBE_MAX_BYTES } from "@/lib/host/probe-workspace-file-exists";
import { joinPath } from "@/lib/path/cross-platform-path";
import { artifactEpicIdFromLinkPath } from "@/markdown/links/artifact-link-path";
import type { MarkdownFileLink } from "@/markdown/links/markdown-link-context";
import type { WorkspaceFileRef } from "@/stores/epics/canvas/types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ArtifactsSlice } from "@/stores/epics/open-epic/types";

/** The chat whose file links drag; `null` where a file link only clicks. */
export const ChatFileLinkScopeContext = createContext<ChatFileLinkScope | null>(
  null,
);

const selectArtifacts = (state: OpenEpicState): ArtifactsSlice =>
  state.artifacts;

/** A chat's reference to a document by its path, as a drag source. */
export function useDocumentPathDragSource(path: string | null) {
  const scope = use(ChatFileLinkScopeContext);
  const artifacts = useMaybeEpicStore<ArtifactsSlice | null>(
    selectArtifacts,
    null,
  );
  const identity = useMemo(
    () =>
      path === null || scope === null || artifacts === null
        ? null
        : chatDocumentAtLinkPath(path, scope, artifacts),
    [artifacts, path, scope],
  );
  return useArtifactDragSource({
    epicId: scope?.epicId,
    viewTabId: useEpicViewTabId(),
    identity,
    enabled: true,
  });
}

/**
 * A file link in a chat as a drag source, on the payload of the document or
 * file a click on it opens, at the line the link names.
 *
 * Only the chat's computer knows which file a path means, or whether there is
 * one, so it is asked as a click asks it, once the pointer is over the link
 * (`onPointerEnter`). Until it answers, and for a path a click opens nothing
 * for, the link does not drag.
 */
export function useFileLinkDragSource(
  link: Pick<MarkdownFileLink, "path" | "line" | "col">,
  scope: ChatFileLinkScope,
): {
  readonly isDraggable: boolean;
  readonly setNodeRef: (element: HTMLElement | null) => void;
  readonly listeners: DraggableSyntheticListeners;
  readonly isDragging: boolean;
  readonly onPointerEnter: () => void;
  readonly onPointerLeave: () => void;
} {
  const { path, line, col } = link;
  const viewTabId = useEpicViewTabId();
  const artifacts = useMaybeEpicStore<ArtifactsSlice | null>(
    selectArtifacts,
    null,
  );
  const dragDisabled = useDragSourceDisabled();
  const [pointed, setPointed] = useState(false);
  const candidates = useMemo(
    () => chatFileLinkCandidates(path, scope),
    [path, scope],
  );
  const file = useFirstExistingFile(
    scope.client,
    candidates,
    pointed && !dragDisabled,
  );
  const dragData = useMemo<
    EpicCanvasChatArtifactDragData | EpicCanvasWorkspaceFileDragData | undefined
  >(() => {
    if (viewTabId === null || artifacts === null) return undefined;
    const { epicId } = scope;
    const openedPath =
      file === null ? path : joinPath(file.workspacePath, file.filePath);
    if (artifactEpicIdFromLinkPath(openedPath) !== null) {
      const artifact = chatDocumentAtLinkPath(openedPath, scope, artifacts);
      return artifact === null
        ? undefined
        : { kind: CHAT_ARTIFACT_DND_TYPE, epicId, viewTabId, artifact };
    }
    if (file === null) return undefined;
    return {
      kind: WORKSPACE_FILE_DND_TYPE,
      epicId,
      viewTabId,
      ref: file,
      reveal: line === null ? null : { line, col },
    };
  }, [artifacts, col, file, line, path, scope, viewTabId]);
  const isDraggable = dragData !== undefined && !dragDisabled;
  // One file can be linked many times in a chat, so the id is the link's own.
  const occurrenceId = useId();
  const { listeners, setNodeRef, isDragging } = useDraggable({
    id: `file-link:${occurrenceId}`,
    disabled: !isDraggable,
    data: dragData,
  });
  return {
    isDraggable,
    setNodeRef,
    listeners,
    isDragging,
    onPointerEnter: () => {
      setPointed(true);
    },
    onPointerLeave: () => {
      setPointed(false);
    },
  };
}

/** The first of `candidates` that exists, once every one before it is ruled out. */
function useFirstExistingFile(
  client: ChatFileLinkScope["client"],
  candidates: ReadonlyArray<WorkspaceFileRef>,
  enabled: boolean,
): WorkspaceFileRef | null {
  const reads = useHostQueries<HostRpcRegistry, "workspace.readFile">({
    client,
    cacheKeyIdentity: undefined,
    requests: candidates.map(({ workspacePath, filePath }) => ({
      method: "workspace.readFile",
      params: { workspacePath, filePath, maxBytes: EXISTENCE_PROBE_MAX_BYTES },
    })),
    options: { enabled, staleTime: 5_000 },
  });
  const decided = reads.findIndex(
    ({ data, isPending }) => isPending || (data?.content ?? null) !== null,
  );
  if (decided === -1 || reads[decided].isPending) return null;
  return candidates[decided];
}
