import type { DraggableSyntheticListeners } from "@dnd-kit/core";
import {
  createContext,
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  CHAT_ARTIFACT_DND_TYPE,
  WORKSPACE_FILE_DND_TYPE,
  type EpicCanvasChatArtifactDragData,
  type EpicCanvasWorkspaceFileDragData,
} from "@/components/epic-canvas/dnd/dnd";
import { useDragSourceDisabled } from "@/components/epic-canvas/dnd/use-drag-source-disabled";
import { useTileDragSource } from "@/components/epic-canvas/dnd/use-tile-drag-source";
import { isEpicArtifactKind } from "@/lib/artifacts/node-display";
import type { MarkdownFileLink } from "@/markdown/links/markdown-link-context";
import {
  isWorkspaceFileRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";

/** What a chat gives its file links so that they drag to its panes. */
export interface ChatFileLinkDrag {
  readonly epicId: string;
  readonly viewTabId: string;
  /** The tile a click on the link opens, or `null`. Returns a cancel. */
  readonly peekTile: (
    link: MarkdownFileLink,
    found: (tile: EpicCanvasTileRef | null) => void,
  ) => () => void;
}

/** `null` where a file link only clicks. */
export const ChatFileLinkDragContext = createContext<ChatFileLinkDrag | null>(
  null,
);

/**
 * A chat's link to a document or a file as a drag source for the tile a click
 * on it opens, at the line it names.
 *
 * Only the chat's computer knows which file a path means, or whether there is
 * one, so the click's own lookup runs once the pointer is over the link
 * (`onPointerEnter`). Until it answers, and for a link whose click opens no
 * tile of this task, there is no drag.
 */
export function useFileLinkDragSource(link: MarkdownFileLink | null): {
  readonly isDraggable: boolean;
  readonly setNodeRef: (element: HTMLElement | null) => void;
  readonly listeners: DraggableSyntheticListeners;
  readonly isDragging: boolean;
  readonly onPointerEnter: () => void;
} {
  const chat = use(ChatFileLinkDragContext);
  const dragDisabled = useDragSourceDisabled();
  const [found, setFound] = useState<{
    readonly chat: ChatFileLinkDrag;
    readonly path: string;
    readonly tile: EpicCanvasTileRef | null;
  } | null>(null);
  // Not one found for the path as it stood while the reply was still coming
  // in, or in the folders or on the computer the chat had then.
  const tile =
    found !== null && found.chat === chat && found.path === link?.path
      ? found.tile
      : null;
  const cancelPeek = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelPeek.current?.(), []);
  const line = link?.line ?? null;
  const col = link?.col ?? null;
  const dragData = useMemo(
    () =>
      chat === null || tile === null
        ? null
        : fileLinkDragData(
            chat,
            tile,
            line === null ? undefined : { line, col },
          ),
    [chat, col, line, tile],
  );
  return {
    ...useTileDragSource(dragData),
    onPointerEnter: () => {
      if (chat === null || link === null || dragDisabled) return;
      cancelPeek.current?.();
      const { path } = link;
      cancelPeek.current = chat.peekTile(link, (peeked) => {
        setFound({ chat, path, tile: peeked });
      });
    },
  };
}

function fileLinkDragData(
  { epicId, viewTabId }: ChatFileLinkDrag,
  tile: EpicCanvasTileRef,
  reveal: EpicCanvasWorkspaceFileDragData["reveal"],
): EpicCanvasChatArtifactDragData | EpicCanvasWorkspaceFileDragData | null {
  if (isWorkspaceFileRef(tile)) {
    const kind = WORKSPACE_FILE_DND_TYPE;
    return { kind, epicId, viewTabId, ref: tile, reveal };
  }
  const { id, type, name, hostId } = tile;
  if (!isEpicArtifactKind(type)) return null;
  return {
    kind: CHAT_ARTIFACT_DND_TYPE,
    epicId,
    viewTabId,
    artifact: { id, type, name, hostId },
  };
}
