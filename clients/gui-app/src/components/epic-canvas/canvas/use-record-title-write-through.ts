import { useEffect } from "react";
import { useChatsDrawnAhead } from "@/providers/open-chat-rows-context";
import {
  persistChatTileTitle,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { isEpicNodeTileRef } from "@/stores/epics/canvas/tile-schema";
import {
  isRecordBackedEpicNodeKind,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { useRenameInFlight } from "@/stores/epics/open-epic/rename-in-flight";

/**
 * Keeps a record-backed tile's persisted `name` snapshot at the last title the
 * strip resolved live. The snapshot is written once at open, which for a chat
 * is before its title is generated, and only an explicit rename touched it
 * afterwards: so every reader that has no live source (the drag overlay chip,
 * the strip before the projection hydrates) kept announcing "Untitled agent"
 * for the tile's life. Chat titles are written to the resolving instance.
 * Other record-backed tiles use the artifact rename action. The live answer must be
 * a different non-empty title - the hook falls back to the snapshot itself,
 * so an unresolved title never writes. Terminal tiles are out: their snapshot
 * carries a title source the terminal rename path owns.
 *
 * Held while a rename of this node is in flight (`useRenameInFlight`): the
 * live title is then the OPTIMISTIC overlay, and a snapshot has no rollback
 * path, so writing it would let a title the host refused resurface from a
 * cold render. The store clears the mark only once the outcome is in the
 * projection, so the first write after it reads the settled title. A chat's
 * title is held too while it is drawn ahead of the task's own list.
 */
export function useRecordTitleWriteThrough(
  tab: EpicCanvasTileRef,
  epicId: string,
  viewTabId: string,
  liveTitle: string,
): void {
  const renameArtifactInTab = useEpicCanvasStore((s) => s.renameArtifactInTab);
  const renameInFlight = useRenameInFlight(epicId, tab.id);
  const chatAhead = useChatsDrawnAhead() && tab.type === "chat";
  const trimmed = liveTitle.trim();
  const nextName =
    !renameInFlight &&
    !chatAhead &&
    isEpicNodeTileRef(tab) &&
    isRecordBackedEpicNodeKind(tab.type) &&
    trimmed.length > 0 &&
    trimmed !== tab.name
      ? trimmed
      : null;
  const hostId = "hostId" in tab ? tab.hostId : null;
  useEffect(() => {
    if (nextName === null) return;
    if (tab.type === "chat") {
      persistChatTileTitle(viewTabId, tab, nextName);
      return;
    }
    renameArtifactInTab(viewTabId, tab.id, nextName, hostId);
  }, [hostId, nextName, renameArtifactInTab, tab, viewTabId]);
}
