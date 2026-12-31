import type { ReactNode } from "react";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { ChatDraftTile } from "@/components/epic-canvas/renderers/chat-draft-tile";
import { TileHostBinding } from "@/components/epic-canvas/renderers/tile-host-binding";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

/**
 * The draft tile as the canvas holds it now, bound to the computer its tab
 * names, so moving the tab to another computer reaches the mounted tile.
 */
export function CanvasDraftTile(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly instanceId: string;
}): ReactNode {
  const node = useEpicCanvasStore(
    (state) =>
      state.canvasByTabId[props.tabId]?.tilesByInstanceId[props.instanceId],
  );
  if (node?.type !== "chat-draft") return null;
  return (
    <TileHostBinding node={node}>
      {(hostId) => (
        <TabHostContext value={hostId}>
          <ChatDraftTile node={node} epicId={props.epicId} isActive />
        </TabHostContext>
      )}
    </TileHostBinding>
  );
}
