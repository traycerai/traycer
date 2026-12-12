import { useMemo, type ReactNode } from "react";
import { useSwitcherNewChat } from "@/components/epic-canvas/mobile/use-switcher-new-chat";
import {
  ArtifactTreeSurfaceContext,
  type ArtifactTreeSurface,
} from "@/components/epic-canvas/sidebar/artifact-tree-surface";
import {
  ChatTreeSurfaceContext,
  type ChatTreeSurface,
} from "@/components/epic-canvas/sidebar/chat-tree-surface";
import { EpicLeftPanelLoneSection } from "@/components/epic-canvas/sidebar/epic-sidebar";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useTaskPanelDrawerClose } from "./task-panel-drawer-context";

interface TreeTabProps {
  readonly epicId: string;
  readonly tabId: string;
}

function keepOpen(): void {}

/**
 * The drawer's Agents tab: the desktop column's Agents panel, its chat tree
 * under its header (search, add, filters). A tap opens the agent and closes
 * the drawer; on touch the rows are finger-tall and show their controls.
 * "Add agent" and "New child agent" make an empty agent and open it, as the
 * phone's tab switcher does, rather than the desktop's New Conversation
 * dialog. The panel's own search box drives the tree.
 */
export function TaskPanelAgentsTreeTab(props: TreeTabProps): ReactNode {
  const { epicId, tabId } = props;
  const close = useTaskPanelDrawerClose() ?? keepOpen;
  const coarsePointer = useCoarsePointer();
  const newChat = useSwitcherNewChat(epicId, tabId, close);
  const { start, unavailable, isPending } = newChat;
  const surface = useMemo<ChatTreeSurface>(
    () => ({
      onRowActivated: close,
      revealRowControls: coarsePointer,
      searchQuery: null,
      startNewChat: start,
      newChatUnavailable: unavailable,
      newChatPending: isPending,
    }),
    [close, coarsePointer, start, unavailable, isPending],
  );
  return (
    <ChatTreeSurfaceContext value={surface}>
      <EpicLeftPanelLoneSection epicId={epicId} tabId={tabId} panelId="chats" />
    </ChatTreeSurfaceContext>
  );
}

/**
 * The drawer's Artifacts tab: the desktop column's Artifacts panel, its tree
 * under its header. A tap opens the artifact and closes the drawer; on touch
 * the rows are finger-tall and show their controls.
 */
export function TaskPanelArtifactsTreeTab(props: TreeTabProps): ReactNode {
  const close = useTaskPanelDrawerClose() ?? keepOpen;
  const coarsePointer = useCoarsePointer();
  const surface = useMemo<ArtifactTreeSurface>(
    () => ({ onRowActivated: close, revealRowControls: coarsePointer }),
    [close, coarsePointer],
  );
  return (
    <ArtifactTreeSurfaceContext value={surface}>
      <EpicLeftPanelLoneSection
        epicId={props.epicId}
        tabId={props.tabId}
        panelId="artifacts"
      />
    </ArtifactTreeSurfaceContext>
  );
}
