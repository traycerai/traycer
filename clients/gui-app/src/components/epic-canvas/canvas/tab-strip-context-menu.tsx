import type { ReactNode } from "react";
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";

import {
  ChevronUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  LineChart,
  Pencil,
  Settings,
} from "lucide-react";

import type { SplitDirection } from "@/stores/epics/canvas/types";
import { openBotSettings } from "@/components/task-bots/bot-settings-dialog-store";
import {
  useSettingsBotChatId,
  useTaskPanelHasRow,
  type PanelRowRef,
} from "@/components/task-bots/chat-rows";
import { ChatRoutingTabMenu } from "@/components/epic-canvas/canvas/chat-routing-menu";
import { ContinueOnOpencodeTwoTabMenu } from "@/components/epic-canvas/canvas/continue-on-opencode-two-menu";

export interface TabStripContextMenuProps {
  readonly groupId: string;
  readonly tabId: string;
  readonly canCloseRight: boolean;
  readonly onClose: (groupId: string, tabId: string) => void;
  readonly onCloseOthers: (groupId: string, tabId: string) => void;
  readonly onCloseRight: (groupId: string, tabId: string) => void;
  readonly onCloseAll: (groupId: string) => void;
  readonly onSplit: (
    groupId: string,
    tabId: string,
    axis: SplitDirection,
    leading: boolean,
  ) => void;
  readonly onRevealInSidebar: (tabId: string) => void;
  /** Whether the panel that lists this tab is on, so a reveal can land. */
  readonly canRevealInSidebar: boolean;
  /**
   * The sidebar row a chat or terminal-agent tab's reveal lands on; `null`
   * for every other tab. A tab whose row the sidebar does not list offers no
   * reveal.
   */
  readonly revealRow: PanelRowRef | null;
  /** Copies the absolute path for workspace-file tabs; absent for other kinds. */
  readonly onCopyFilePath: (() => void) | null;
  /**
   * Commit handler for inline title editing. Consumed by the tab item when
   * the rename is committed (Enter / blur), not by the menu itself - the menu
   * only triggers `onEditTitle` to enter edit mode.
   */
  readonly onRename: (groupId: string, tabId: string, title: string) => void;
  /** Whether this tab kind can be renamed (chat / artifact / terminal). */
  readonly canRename: boolean;
  /** Switches the tab title into the inline editable input. */
  readonly onEditTitle: () => void;
  /**
   * The chat cost line - opens the chat's usage/drill-down dialog.
   * `null` for every non-chat tab and for a chat whose host has not
   * negotiated `host.usage.summary` (the overflow item itself is the
   * "unsupported chats show nothing" case - see `ChatUsageDialog`).
   */
  readonly onOpenUsage: (() => void) | null;
  /**
   * The chat this tab shows, for the per-agent "On a usage limit or error"
   * setting and "Continue on OpenCode 2". `null` for every non-chat tab.
   */
  readonly chatRouting: {
    readonly epicId: string;
    readonly chatId: string;
    readonly hostId: string;
  } | null;
}

/**
 * "Bot settings" on a bot's or a thread's tab, in any pane: a layout saved
 * before task panes existed has no More menu to carry it.
 */
function BotSettingsContextItem(props: {
  readonly epicId: string;
  readonly chatId: string;
}): ReactNode {
  const botChatId = useSettingsBotChatId(props.chatId);
  if (botChatId === null) return null;
  return (
    <ContextMenuItem onSelect={() => openBotSettings(props.epicId, botChatId)}>
      <Settings className="size-4" />
      Bot settings
    </ContextMenuItem>
  );
}

function RevealInSidebarItem(props: {
  readonly onSelect: () => void;
}): ReactNode {
  return (
    <ContextMenuItem onSelect={props.onSelect}>
      <Eye className="size-4" />
      Reveal in Sidebar
    </ContextMenuItem>
  );
}

function RevealRowInSidebarItem(props: {
  readonly row: PanelRowRef;
  readonly onSelect: () => void;
}): ReactNode {
  if (!useTaskPanelHasRow(props.row)) return null;
  return <RevealInSidebarItem onSelect={props.onSelect} />;
}

/**
 * Right-click menu rendered inside a `<ContextMenu>` parent. The
 * close-family items map to the canvas store's `closeTab*` actions; the
 * split-family items move this tab into a new group on the chosen
 * edge. `Reveal in Sidebar` activates the panel that owns the tab's
 * artifact and scrolls the tree to highlight it.
 */
export function TabStripContextMenu(props: TabStripContextMenuProps) {
  const {
    groupId,
    tabId,
    canCloseRight,
    onClose,
    onCloseOthers,
    onCloseRight,
    onCloseAll,
    onSplit,
    onRevealInSidebar,
    canRevealInSidebar,
    revealRow,
    onCopyFilePath,
    canRename,
    onEditTitle,
    onOpenUsage,
    chatRouting,
  } = props;

  return (
    <ContextMenuContent
      className="w-56"
      onCloseAutoFocus={(event) => event.preventDefault()}
    >
      <ContextMenuItem onSelect={() => onClose(groupId, tabId)}>
        Close
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => onCloseOthers(groupId, tabId)}>
        Close Others
      </ContextMenuItem>
      <ContextMenuItem
        disabled={!canCloseRight}
        onSelect={() => onCloseRight(groupId, tabId)}
      >
        Close to the Right
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => onCloseAll(groupId)}>
        Close All
      </ContextMenuItem>
      {canRename ? (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={onEditTitle}>
            <Pencil className="size-4" />
            Edit Title
          </ContextMenuItem>
        </>
      ) : null}
      <ContextMenuSeparator />
      <ContextMenuItem
        onSelect={() => onSplit(groupId, tabId, "vertical", true)}
      >
        <ChevronUp className="size-4" />
        Split Up
      </ContextMenuItem>
      <ContextMenuItem
        onSelect={() => onSplit(groupId, tabId, "vertical", false)}
      >
        <ChevronDown className="size-4" />
        Split Down
      </ContextMenuItem>
      <ContextMenuItem
        onSelect={() => onSplit(groupId, tabId, "horizontal", true)}
      >
        <ChevronLeft className="size-4" />
        Split Left
      </ContextMenuItem>
      <ContextMenuItem
        onSelect={() => onSplit(groupId, tabId, "horizontal", false)}
      >
        <ChevronRight className="size-4" />
        Split Right
      </ContextMenuItem>
      <ContextMenuSeparator />
      {onCopyFilePath === null ? null : (
        <ContextMenuItem onSelect={onCopyFilePath}>
          <Copy className="size-4" />
          Copy File Path
        </ContextMenuItem>
      )}
      {revealRow === null ? null : (
        <RevealRowInSidebarItem
          row={revealRow}
          onSelect={() => onRevealInSidebar(tabId)}
        />
      )}
      {revealRow === null && canRevealInSidebar ? (
        <RevealInSidebarItem onSelect={() => onRevealInSidebar(tabId)} />
      ) : null}
      {chatRouting === null ? null : (
        <>
          <ContextMenuSeparator />
          <BotSettingsContextItem
            epicId={chatRouting.epicId}
            chatId={chatRouting.chatId}
          />
          <ChatRoutingTabMenu {...chatRouting} />
          <ContinueOnOpencodeTwoTabMenu {...chatRouting} tabId={tabId} />
        </>
      )}
      {onOpenUsage === null ? null : (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={onOpenUsage}>
            <LineChart className="size-4" />
            Usage
          </ContextMenuItem>
        </>
      )}
    </ContextMenuContent>
  );
}
