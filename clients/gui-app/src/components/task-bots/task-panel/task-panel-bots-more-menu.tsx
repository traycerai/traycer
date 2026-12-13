import { use, useCallback, type ReactNode } from "react";
import {
  CopyMinus,
  ListChecks,
  MoreHorizontal,
  Plus,
  Search,
} from "lucide-react";
import { CommGraphOpenMenuItem } from "@/components/epic-canvas/comm-graph/comm-graph-open-button";
import { useSwitcherNewChat } from "@/components/epic-canvas/mobile/use-switcher-new-chat";
import { useMaybeSidebarBulkSelection } from "@/components/epic-canvas/sidebar/epic-sidebar-selection";
import { useHeaderMenuPlacement } from "@/components/layout/column-edge-context";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { isEditableRole } from "@/lib/epic-permissions";
import {
  useEpicConnectionStatus,
  useEpicPermissionRole,
  useEpicTreeIndex,
} from "@/lib/epic-selectors";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import {
  usePanelHeaderMenuOpen,
  usePanelHeaderMenuStore,
} from "@/stores/epics/panel-header-menu-store";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";
import { useTaskPanelDrawerClose } from "./task-panel-drawer-context";
import { TeammateTaskBotsContext } from "./use-teammate-task-bots";

const MENU_LABEL = "More worker actions";

/**
 * The Bots panel's ⋯: search the workers, start a worker under no bot, open
 * the agent office, fold every bot and worker, and select workers to archive
 * or delete them together.
 */
export function BotsMoreMenu(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly look: "header" | "list";
}): ReactNode {
  const { epicId, tabId } = props;
  const selection = useMaybeSidebarBulkSelection();
  const permissionRole = useEpicPermissionRole();
  const connectionStatus = useEpicConnectionStatus();
  const canEdit = isEditableRole(permissionRole);
  const disconnected = connectionStatus === "closed";
  const placement = useHeaderMenuPlacement();
  const phone = useIsMobileViewport();
  const open = usePanelHeaderMenuOpen(tabId, "bots", "more");
  const setMenuOpen = usePanelHeaderMenuStore((state) => state.setMenuOpen);
  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      setMenuOpen(tabId, "bots", "more", nextOpen);
    },
    [setMenuOpen, tabId],
  );
  const openSearch = usePanelHeaderSearchStore((state) => state.openSearch);
  const openModal = useNewConversationModalOpenStore((state) => state.open);
  const collapseAll = useCollapseAllBots(tabId);
  const header = props.look === "header";
  return (
    <DropdownMenu open={open} onOpenChange={handleOpenChange}>
      <TooltipWrapper
        label={MENU_LABEL}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant={header ? "muted" : "ghost"}
            size={triggerSize(header, phone)}
            aria-label={MENU_LABEL}
            className="shrink-0"
            data-testid="epic-sidebar-more-chats"
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
      </TooltipWrapper>
      <DropdownMenuContent
        side={header ? placement.side : "bottom"}
        align={header ? placement.align : "start"}
        sideOffset={8}
        avoidCollisions={header ? placement.avoidCollisions : true}
        className="w-[var(--radix-dropdown-menu-content-available-width)] min-w-0 max-w-56"
      >
        <DropdownMenuItem
          onSelect={() => {
            // The search box is the panel's: the menu closes first, so focus
            // lands there rather than back on the trigger.
            setMenuOpen(tabId, "bots", "more", false);
            openSearch(tabId, "bots", "");
          }}
          data-testid="epic-sidebar-more-search-chats"
        >
          <Search className="size-4" />
          Search workers
        </DropdownMenuItem>
        {canEdit && phone ? (
          <PhoneAddAgentItem
            epicId={epicId}
            tabId={tabId}
            disconnected={disconnected}
          />
        ) : null}
        {canEdit && !phone ? (
          <AddAgentItem
            disabled={disconnected}
            onSelect={() => {
              // Names no host, as every in-task trigger does: the dialog
              // resolves the task's own placement.
              openModal({
                epicId,
                tabId,
                placement: null,
                parentId: null,
                hostId: null,
              });
            }}
          />
        ) : null}
        <CommGraphOpenMenuItem epicId={epicId} disabled={false} />
        <DropdownMenuItem onSelect={collapseAll}>
          <CopyMinus className="size-4" />
          Collapse all
        </DropdownMenuItem>
        {canEdit && selection !== null ? (
          <DropdownMenuItem
            disabled={!selection.canSelect || disconnected}
            onSelect={selection.enterSelectionMode}
            data-testid="task-panel-bots-select-workers"
          >
            <ListChecks className="size-4" />
            Select workers
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The trigger's size: a header's, or a list heading's, finger-sized on a phone. */
function triggerSize(
  header: boolean,
  phone: boolean,
): "icon-sm" | "icon-sm-touch" | "icon-xs" {
  if (header) return "icon-sm";
  return phone ? "icon-sm-touch" : "icon-xs";
}

/**
 * Folds every bot and every chat under one: each fold is kept by the tree's
 * own fold store.
 */
function useCollapseAllBots(tabId: string): () => void {
  const tree = useEpicTreeIndex();
  const teammateBots = use(TeammateTaskBotsContext);
  const collapse = useEpicSidebarExpansionStore((state) => state.collapseAll);
  return useCallback(() => {
    collapse(
      tabId,
      "chats",
      new Set([
        ...Object.keys(tree.nodeById),
        ...teammateBots.map((bot) => bot.key),
      ]),
    );
  }, [collapse, tabId, teammateBots, tree]);
}

function AddAgentItem(props: {
  readonly disabled: boolean;
  readonly onSelect: () => void;
}): ReactNode {
  return (
    <DropdownMenuItem
      disabled={props.disabled}
      onSelect={props.onSelect}
      data-testid="epic-sidebar-add-chat-root"
    >
      <Plus className="size-4" />
      Add agent
    </DropdownMenuItem>
  );
}

/**
 * Add agent on a phone, whose drawer never draws the New Conversation
 * dialog: an empty chat under no bot that opens at once, as the drawer's New
 * child agent does. It mounts with the open menu, so the create it holds is
 * set up only then.
 */
function PhoneAddAgentItem(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly disconnected: boolean;
}): ReactNode {
  const closeDrawer = useTaskPanelDrawerClose();
  const newChat = useSwitcherNewChat(
    props.epicId,
    props.tabId,
    closeDrawer ?? keepOpen,
  );
  const { start } = newChat;
  return (
    <AddAgentItem
      disabled={props.disconnected || newChat.unavailable}
      onSelect={() => {
        start(null);
      }}
    />
  );
}

function keepOpen(): void {}
