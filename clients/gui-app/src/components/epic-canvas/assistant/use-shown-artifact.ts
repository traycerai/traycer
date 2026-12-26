import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import {
  assistantBotChatId,
  assistantChatTile,
} from "@/lib/bots-in-tasks/assistant-screen";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  useActiveEpicArtifactId,
  useActiveEpicArtifactRef,
  useEpicCanvas,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { tileModalView } from "@/stores/epics/canvas/tile-modal";
import { isTileRefRecordBacked } from "@/stores/epics/canvas/tile-schema";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useStore } from "zustand";

interface ShownArtifact {
  readonly activeArtifactId: string | null;
  readonly activeArtifactRef: EpicCanvasTileRef | null;
}

/**
 * The artifact or chat a tab has in front of the person, `null` for any other
 * tile. The assistant's screen has its modal's tile there, or its bot's chat:
 * another tile its saved layout has in front is not on the screen.
 */
export function useShownArtifact(epicId: string, tabId: string): ShownArtifact {
  const activeArtifactId = useActiveEpicArtifactId(tabId);
  const activeArtifactRef = useActiveEpicArtifactRef(tabId);
  const assistant = useIsAssistantTask(epicId);
  const canvas = useEpicCanvas(tabId);
  const modal = useEpicCanvasStore((state) => state.modalCanvasByTabId[tabId]);
  const botChatId = useStore(useOpenEpicHandle().store, (state) =>
    assistant ? assistantBotChatId(state) : null,
  );
  if (!assistant) return { activeArtifactId, activeArtifactRef };
  const tile =
    tileModalView(modal)?.tile ?? assistantChatTile(canvas, botChatId)?.ref;
  const shown = tile !== undefined && isTileRefRecordBacked(tile) ? tile : null;
  return { activeArtifactId: shown?.id ?? null, activeArtifactRef: shown };
}
