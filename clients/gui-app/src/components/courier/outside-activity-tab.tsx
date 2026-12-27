import { use } from "react";
import { ChatOwnerContext } from "@/components/chat/chat-transcript-context";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeOutsideActivityTileRef } from "@/stores/epics/canvas/tile-schema/outside-activity-tile";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { OutsideActivityFilter } from "@/stores/epics/canvas/types";
import { ActivityGroupOpenStoreContext } from "@/stores/chats/activity-group-open-store-context";
import { conversationId } from "./outside-fold-open";
import { useCourierSkin } from "./courier-skin-context";
import type { ActivityLine } from "./outside-activity";
import { ActivityTabContext } from "./outside-activity-context";

export function useOpenActivityTab(): (
  line: ActivityLine,
  filter: OutsideActivityFilter,
) => void {
  const source = use(ActivityTabContext);
  const groups = use(ActivityGroupOpenStoreContext);
  const tabId = useEpicViewTabId();
  const courier = useCourierSkin();
  const ownerUserId = use(ChatOwnerContext);
  const { openTileReportingPlacement } = useEpicTileNavigation();
  return (line, filter) => {
    // A copy can only show the conversations it holds.
    const canvas =
      tabId === null
        ? undefined
        : useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (
      source === null ||
      source.hostId === null ||
      tabId === null ||
      canvas?.tilesByInstanceId[source.instanceId]?.type === "published-chat"
    ) {
      for (const group of line.conversations) {
        if (filter === "all" || group[filter] > 0)
          groups?.getState().setOpen(conversationId(line.id, group.id), true);
      }
      return;
    }
    const { epicId, chatId, hostId, instanceId } = source;
    const node = makeOutsideActivityTileRef({
      epicId,
      chatId,
      hostId,
      ownerUserId,
      courier,
      lineId: line.id,
      name: line.name,
      filter,
    });
    const pane = collectPanes(canvas?.root ?? null).find((p) =>
      p.tabInstanceIds.includes(instanceId),
    );
    const { placement } = openTileReportingPlacement(
      {
        ...tileIntent(node, { tabId }, "explicit", "direct_ui"),
        placement:
          pane && !pane.fixed
            ? { kind: "split", paneId: pane.id, edge: "right" }
            : null,
      },
      "user",
    );
    if (placement.kind === "focused-existing") {
      useEpicCanvasStore
        .getState()
        .updateOutsideActivityFilterInTab(tabId, placement.instanceId, filter);
    }
  };
}
