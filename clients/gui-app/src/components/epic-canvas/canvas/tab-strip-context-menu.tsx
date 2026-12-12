import { use, type ReactNode } from "react";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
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
} from "lucide-react";

import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useMaybeOpenEpicId } from "@/lib/epic-selectors";
import { useTaskPanelViewReachable } from "@/components/task-bots/task-panel/task-panel-open";
import type { SplitDirection } from "@/stores/epics/canvas/types";
import {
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
  /**
   * The task panel row a chat tab's reveal lands on; `null` for every other
   * tab. A tab offers the reveal while the panel lists its chat as a bot, a
   * thread or an agent; on desktop, also a tab of any other chat of this task
   * (an archived one, an artifact's) while Agents is not switched off.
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
  readonly onEditTitle: (() => void) | null;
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

/**
 * Whether the task's cloud list holds another owner's chat with this chat's
 * id (a fork keeps its source's id). The Agents tree draws that chat as a row
 * of its own, and a reveal lands on the first row with the id, which may be
 * that one.
 */
function useChatIdSharedInTree(chatId: string, enabled: boolean): boolean {
  const taskId = useMaybeOpenEpicId();
  const owner = useMaybeEpicStore(
    (state) =>
      Object.hasOwn(state.chats.byId, chatId)
        ? state.chats.byId[chatId].userId
        : null,
    null,
  );
  const cloudChats = useCloudChatList({
    client: useEpicSessionHostClient(),
    taskId: taskId ?? "",
    enabled: enabled && taskId !== null,
  }).data?.chats;
  if (!enabled || cloudChats === undefined) return false;
  return cloudChats.some(
    (chat) =>
      chat.identity.chatId === chatId && chat.identity.ownerUserId !== owner,
  );
}

function RevealRowInSidebarItem(props: {
  readonly row: PanelRowRef;
  readonly onSelect: () => void;
}): ReactNode {
  const phone = useIsMobileViewport();
  const hasRow = useTaskPanelHasRow(props.row);
  const inTask = useMaybeEpicStore(
    (state) => Object.hasOwn(state.chats.byId, props.row.id),
    false,
  );
  const agentsShown = useTaskPanelViewReachable("agents");
  // The desktop column's Agents tree has a row for every chat of the task,
  // archived ones included.
  const candidate = !phone && !props.row.published && inTask && agentsShown;
  const shared = useChatIdSharedInTree(props.row.id, !hasRow && candidate);
  if (!hasRow && (!candidate || shared)) return null;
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
  const presentation = use(EpicSessionPresentationContext);
  const readOnly =
    presentation?.kind === "establishing" || presentation?.kind === "failed";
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
    revealRow,
    onCopyFilePath,
    canRename,
    onEditTitle,
    onOpenUsage,
    chatRouting,
  } = props;

  return (
    <ContextMenuContent
      inert={readOnly}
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
          <ContextMenuItem
            disabled={onEditTitle === null}
            onSelect={onEditTitle ?? undefined}
          >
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
      {revealRow === null ? (
        <RevealInSidebarItem onSelect={() => onRevealInSidebar(tabId)} />
      ) : (
        <RevealRowInSidebarItem
          row={revealRow}
          onSelect={() => onRevealInSidebar(tabId)}
        />
      )}
      {chatRouting === null ? null : (
        <>
          <ContextMenuSeparator />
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
