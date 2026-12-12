import { useMemo, type ReactNode } from "react";
import {
  ArtifactTreeSurfaceContext,
  type ArtifactTreeSurface,
} from "@/components/epic-canvas/sidebar/artifact-tree-surface";
import { ChatTreeSurfaceContext } from "@/components/epic-canvas/sidebar/chat-tree-surface";
import { EpicLeftPanelLoneSection } from "@/components/epic-canvas/sidebar/epic-sidebar";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useTaskPanelDrawerClose } from "./task-panel-drawer-context";
import { useDrawerChatTreeSurface } from "./use-drawer-chat-tree-surface";

interface TreeTabProps {
  readonly epicId: string;
  readonly tabId: string;
}

function keepOpen(): void {}

/**
 * The drawer's Agents tab: the desktop column's Agents panel, its chat tree
 * under its header (search, add, filters). A tap opens the agent and closes
 * the drawer; on touch the row's controls are shown.
 *
 * Neither "+" opens the desktop's New Conversation dialog, which a phone
 * cold-launched onto a task never draws. The header's "+" is the Bots tab's
 * "Add a bot". A row's "New child agent" makes an empty chat under the row
 * and opens it, as the phone's tab switcher does. The panel's own search box
 * drives the tree.
 */
export function TaskPanelAgentsTreeTab(props: TreeTabProps): ReactNode {
  const { epicId, tabId } = props;
  const surface = useDrawerChatTreeSurface(epicId, tabId, null);
  return (
    <ChatTreeSurfaceContext value={surface}>
      <EpicLeftPanelLoneSection epicId={epicId} tabId={tabId} panelId="chats" />
    </ChatTreeSurfaceContext>
  );
}

/**
 * The drawer's Artifacts tab: the desktop column's Artifacts panel, its tree
 * under its header. A tap opens the artifact and closes the drawer; on touch
 * the row's controls are shown.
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
