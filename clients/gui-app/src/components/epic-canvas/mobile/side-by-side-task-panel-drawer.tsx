import { useMemo, type ReactNode } from "react";
import {
  MobileTaskPanelDrawer,
  type TaskPanelDrawerRegion,
} from "@/components/epic-canvas/mobile/mobile-task-panel-drawer";
import {
  selectMobileTile,
  tileChatId,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import type { EdgeSide } from "@/lib/layout/layout-arrangement";
import { useEpicCanvas } from "@/stores/epics/canvas/store";

export interface SideBySideTaskPanelDrawerProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly container: HTMLElement | null;
  readonly side: EdgeSide;
}

/**
 * Side-by-side task sidebar: reuses the mobile modal drawer (`TaskPanel`),
 * portalled into this task's own surface container so it opens in front of
 * only this task without squeezing its canvas or covering the sibling task.
 */
export function SideBySideTaskPanelDrawer(
  props: SideBySideTaskPanelDrawerProps,
): ReactNode {
  const { epicId, tabId, container, side } = props;
  const canvas = useEpicCanvas(tabId);
  const frontSelection = useMemo(() => selectMobileTile(canvas), [canvas]);
  const frontTile = frontSelection?.ref ?? null;
  const frontChatId = frontTile === null ? null : tileChatId(frontTile);
  const frontChat = useMemo(
    () =>
      frontTile === null || frontChatId === null
        ? null
        : {
            chatId: frontChatId,
            hostId: frontTile.hostId,
            instanceId: frontTile.instanceId,
          },
    [frontChatId, frontTile],
  );
  const region = useMemo<TaskPanelDrawerRegion>(
    () => ({ container, side }),
    [container, side],
  );

  return (
    <MobileTaskPanelDrawer
      epicId={epicId}
      tabId={tabId}
      slot="primary"
      frontInstanceId={frontTile?.instanceId ?? null}
      frontChat={frontChat}
      region={region}
    />
  );
}
