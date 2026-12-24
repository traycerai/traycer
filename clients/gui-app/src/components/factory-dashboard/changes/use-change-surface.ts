import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { FactoryDashboardV2 } from "@traycer/protocol/host/factory-dashboard";
import { useRevealChatInTab } from "@/components/epic-canvas/renderers/use-reveal-chat-in-tab";
import type { DashboardSelection } from "@/components/factory-dashboard/dashboard-selection";
import type { DashboardChangeWrites } from "@/hooks/factory-dashboard/use-dashboard-change-writes";
import type { DashboardRowTab } from "@/lib/factory-dashboard/dashboard-preview";
import type { HostRpcRegistry } from "@/lib/host";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";

/** What everything about a change to the open tab reads. */
export interface ChangeSurface {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  /** The dashboard as saved, with what waits. */
  readonly dashboard: FactoryDashboardV2;
  readonly open: DashboardRowTab;
  readonly selection: DashboardSelection;
  readonly writes: DashboardChangeWrites;
  /** The person may ask an agent, keep, discard and undo. */
  readonly canAsk: boolean;
  /** The person may change a chart on their own. */
  readonly canEdit: boolean;
  /** Leaves the dashboard for a chat; `null` in the tile, which stays. */
  readonly onLeave: (() => void) | null;
}

/** Shows a chat of the task; `null` is the message box of a new bot. */
export function useOpenChangeChat(
  surface: Pick<ChangeSurface, "epicId" | "viewTabId" | "onLeave">,
): (chatId: string | null) => void {
  const { epicId, onLeave, viewTabId } = surface;
  const reveal = useRevealChatInTab({ epicId, viewTabId });
  const openNew = useNewConversationModalOpenStore((state) => state.open);
  return (chatId) => {
    onLeave?.();
    if (chatId !== null) {
      reveal(chatId);
      return;
    }
    openNew({
      epicId,
      tabId: viewTabId,
      placement: null,
      parentId: null,
      hostId: null,
    });
  };
}
