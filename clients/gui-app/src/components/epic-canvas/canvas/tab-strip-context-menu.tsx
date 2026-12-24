import { use, type ReactNode } from "react";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";

import {
  PanelTop,
  PanelBottom,
  PanelLeft,
  PanelRight,
  X,
  Copy,
  Eye,
  LineChart,
  Pencil,
} from "lucide-react";

import type {
  EpicCanvasTileRef,
  SplitDirection,
} from "@/stores/epics/canvas/types";
import {
  useTaskPanelHasRow,
  type PanelRowRef,
} from "@/components/task-bots/chat-rows";
import { useShownChord } from "@/stores/settings/keybinding-store";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import { ChatRoutingTabMenu } from "@/components/epic-canvas/canvas/chat-routing-menu";

export interface TabStripContextMenuProps {
  readonly groupId: string;
  readonly tab: EpicCanvasTileRef;
  readonly canCloseRight: boolean;
  readonly canCloseOthers: boolean;
  readonly shortcutTargetsTab: boolean;
  readonly shortcutTargetsGroup: boolean;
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
  readonly onRevealInSidebar: (tab: EpicCanvasTileRef) => void;
  /**
   * The task panel row a chat tab's reveal lands on; `null` for every other
   * tab. A tab offers the reveal only while the panel has a row for its chat:
   * a bot, or a thread, under its bot. No panel lists a worker.
   */
  readonly revealRow: PanelRowRef | null;
  /** Copies the absolute path for workspace-file tabs; absent for other kinds. */
  readonly onCopyFilePath: (() => void) | null;
  /**
   * Commit handler for inline title editing. Consumed by the tab item when
   * the rename is committed (Enter / blur), not by the menu itself - the menu
   * only triggers `onEditTitle` to enter edit mode.
   */
  readonly onRename: (tab: EpicCanvasTileRef, title: string) => void;
  /** Whether this tab kind can be renamed (chat / artifact / terminal). */
  readonly canRename: boolean;
  /** Switches the tab title into the inline editable input. */
  readonly onEditTitle: (() => void) | null;
  /** Why it cannot, where that does not settle on its own. */
  readonly renameOffReason: string | null;
  /**
   * The chat cost line - opens the chat's usage/drill-down dialog.
   * `null` for every non-chat tab and for a chat whose host has not
   * negotiated `host.usage.summary` (the overflow item itself is the
   * "unsupported chats show nothing" case - see `ChatUsageDialog`).
   */
  readonly onOpenUsage: (() => void) | null;
  /**
   * The chat this tab shows, for the per-agent "On a usage limit or error"
   * setting. `null` for every non-chat tab.
   */
  readonly chatRouting: {
    readonly epicId: string;
    readonly chatId: string;
    readonly hostId: string;
  } | null;
}

function RenameItem(props: {
  readonly onEditTitle: (() => void) | null;
  readonly offReason: string | null;
}): ReactNode {
  return (
    <ContextMenuItem
      disabled={props.onEditTitle === null && props.offReason === null}
      disabledReason={props.offReason}
      onSelect={props.onEditTitle ?? undefined}
    >
      <Pencil className="size-4" />
      Rename
    </ContextMenuItem>
  );
}

function RevealInSidebarItem(props: {
  readonly onSelect: () => void;
}): ReactNode {
  return (
    <ContextMenuItem onSelect={props.onSelect}>
      <Eye className="size-4" />
      Reveal in task panel
    </ContextMenuItem>
  );
}

function RevealRowInSidebarItem(props: {
  readonly row: PanelRowRef;
  readonly onSelect: () => void;
}): ReactNode {
  // Only bots and threads have rows: no list holds a worker or any other
  // chat, so there is nothing to reveal on its tab.
  if (!useTaskPanelHasRow(props.row)) return null;
  return <RevealInSidebarItem onSelect={props.onSelect} />;
}

/**
 * Sets the splits apart only while the reveal row is above them: the two come
 * and go together, so Close is at the same height with and without them.
 */
function SplitsSeparator(props: {
  readonly revealRow: PanelRowRef | null;
}): ReactNode {
  return props.revealRow === null ? (
    <ContextMenuSeparator />
  ) : (
    <RowSplitsSeparator row={props.revealRow} />
  );
}

function RowSplitsSeparator(props: { readonly row: PanelRowRef }): ReactNode {
  return useTaskPanelHasRow(props.row) ? <ContextMenuSeparator /> : null;
}

function PrimaryTabMenuItems(props: TabStripContextMenuProps): ReactNode {
  const {
    canRename,
    onEditTitle,
    renameOffReason,
    onOpenUsage,
    onCopyFilePath,
    revealRow,
  } = props;
  const reveal = () => props.onRevealInSidebar(props.tab);
  return (
    <>
      {canRename ? (
        <RenameItem onEditTitle={onEditTitle} offReason={renameOffReason} />
      ) : null}
      {revealRow === null ? (
        <RevealInSidebarItem onSelect={reveal} />
      ) : (
        <RevealRowInSidebarItem row={revealRow} onSelect={reveal} />
      )}
      {onOpenUsage === null ? null : (
        <ContextMenuItem onSelect={onOpenUsage}>
          <LineChart className="size-4" />
          Usage
        </ContextMenuItem>
      )}
      {onCopyFilePath === null ? null : (
        <ContextMenuItem onSelect={onCopyFilePath}>
          <Copy className="size-4" />
          Copy path
        </ContextMenuItem>
      )}
    </>
  );
}

/**
 * Right-click menu rendered inside a `<ContextMenu>` parent. Moving a row
 * keeps as many above Close: a habitual click must not land on it. The
 * close-family items map to the canvas store's `closeTab*` actions; the
 * split-family items move this tab into a new group on the chosen
 * edge. `Reveal in task panel` activates the panel that owns the tab's
 * artifact and scrolls the tree to highlight it.
 */
export function TabStripContextMenu(props: TabStripContextMenuProps) {
  const presentation = use(EpicSessionPresentationContext);
  const readOnly =
    presentation?.kind === "establishing" || presentation?.kind === "failed";
  const {
    groupId,
    tab,
    canCloseRight,
    canCloseOthers,
    onClose,
    onCloseOthers,
    onCloseRight,
    onCloseAll,
    onSplit,
    chatRouting,
  } = props;
  const tabId = tab.instanceId;
  const closeChord = useShownChord("tab.close");
  const closeOthersChord = useShownChord("tab.close-others");
  const closeRightChord = useShownChord("tab.close-right");
  const closeAllChord = useShownChord("tab.close-all");

  return (
    <ContextMenuContent
      inert={readOnly}
      className="w-max [&_[data-slot=context-menu-item]]:whitespace-nowrap"
      onCloseAutoFocus={(event) => event.preventDefault()}
    >
      <PrimaryTabMenuItems {...props} />
      <SplitsSeparator revealRow={props.revealRow} />
      <ContextMenuItem
        onSelect={() => onSplit(groupId, tabId, "horizontal", false)}
      >
        <PanelRight className="size-4" />
        Split right
      </ContextMenuItem>
      <ContextMenuItem
        onSelect={() => onSplit(groupId, tabId, "vertical", false)}
      >
        <PanelBottom className="size-4" />
        Split down
      </ContextMenuItem>
      <ContextMenuItem
        onSelect={() => onSplit(groupId, tabId, "horizontal", true)}
      >
        <PanelLeft className="size-4" />
        Split left
      </ContextMenuItem>
      <ContextMenuItem
        onSelect={() => onSplit(groupId, tabId, "vertical", true)}
      >
        <PanelTop className="size-4" />
        Split up
      </ContextMenuItem>
      {chatRouting === null ? null : <ChatRoutingTabMenu {...chatRouting} />}
      <ContextMenuSeparator />
      <ContextMenuItem onSelect={() => onClose(groupId, tabId)}>
        <X className="size-4" />
        Close <MenuChord chord={props.shortcutTargetsTab ? closeChord : null} />
      </ContextMenuItem>
      {canCloseOthers ? (
        <ContextMenuItem onSelect={() => onCloseOthers(groupId, tabId)}>
          <X className="size-4" />
          Close others{" "}
          <MenuChord
            chord={props.shortcutTargetsTab ? closeOthersChord : null}
          />
        </ContextMenuItem>
      ) : null}
      {canCloseRight ? (
        <ContextMenuItem onSelect={() => onCloseRight(groupId, tabId)}>
          <X className="size-4" />
          Close to the right{" "}
          <MenuChord
            chord={props.shortcutTargetsTab ? closeRightChord : null}
          />
        </ContextMenuItem>
      ) : null}
      <ContextMenuItem onSelect={() => onCloseAll(groupId)}>
        <X className="size-4" />
        Close all{" "}
        <MenuChord chord={props.shortcutTargetsGroup ? closeAllChord : null} />
      </ContextMenuItem>
    </ContextMenuContent>
  );
}

function MenuChord(props: { readonly chord: string | null }): ReactNode {
  if (props.chord === null) return null;
  return (
    <ShortcutHint>
      <span className="ml-auto text-ui-xs text-muted-foreground">
        {formatChordForDisplay(props.chord)}
      </span>
    </ShortcutHint>
  );
}
