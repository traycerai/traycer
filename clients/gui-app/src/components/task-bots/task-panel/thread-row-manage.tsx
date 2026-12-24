import { notificationMenuEntry } from "@/components/notifications/notification-menu-entry";
import { InlineThreadMove } from "./inline-thread-move";
import { Bot, FolderInput } from "lucide-react";
import { useThreadPlacementSupported } from "@/hooks/epic/use-epic-chat-mutations";
import { ThreadPlacementDialog } from "./thread-placement-dialog";
import { useState, use, useCallback, useRef, type ReactNode } from "react";
import {
  chatRowArchiveState,
  chatRowManageEntries,
  useChatRowManage,
  useChatRowOwnStatusKind,
  useChatRowSharing,
  type ChatRowManage,
} from "@/components/epic-canvas/sidebar/chat-row-actions";
import { AgentDeleteConfirmDialog } from "@/components/epic-canvas/sidebar/agent-delete-confirm-dialog";
import { useDragSourceDisabled } from "@/components/epic-canvas/dnd/use-drag-source-disabled";
import { rowControlSize } from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import { SidebarRowMenuHost } from "@/components/epic-canvas/sidebar/sidebar-row-menu-host";
import {
  SidebarContextMenuItems,
  type SidebarRowMenuEntry,
} from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import { SidebarRowMoreMenu } from "@/components/epic-canvas/sidebar/sidebar-row-more-menu";
import { ContextMenuContent } from "@/components/ui/context-menu";
import {
  OverlayAnchorHoldContext,
  useOverlayAnchorHold,
} from "@/components/ui/overlay-anchor-hold";
import { useEpicStore } from "@/hooks/use-epic-store";
import { EPIC_NODE_SENTENCE_NOUNS } from "@/lib/artifacts/node-display";
import { settleDetachedEpicMutation } from "@/lib/artifacts/detached-epic-mutation";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import { hasPrimaryFocusIntent } from "@/lib/focus/primary-focus-coordinator";
import { isEditableRole } from "@/lib/epic-permissions";
import {
  useEpicConnectionStatus,
  useEpicPermissionRole,
} from "@/lib/epic-selectors";
import { cn } from "@/lib/utils";
import { isProvisionalRecordRow } from "@/stores/epics/open-epic/record-stand-ins";
import { useRowPressOpensMenu } from "./row-press-menu-context";
import { useTaskPanelDrawerClose } from "./task-panel-drawer-context";

/**
 * A thread's row in the task panel with the thread's own menu: Rename,
 * Archive or Unarchive, Share with task or Make private, and Delete, from its
 * context menu and its "…", or on a touch device a long press, where no "…" is
 * drawn (`useRowPressOpensMenu`). The items, wording, gates and confirmation
 * are the ones every chat menu uses (`chatRowManageEntries`,
 * `useChatRowManage`). Managing one thread never goes through its bot.
 *
 * `children` is the row as the list draws it; while the thread is being
 * renamed, an input stands in its place.
 */
export function ManagedThreadRow(props: {
  readonly epicId: string;
  /** The panel's view tab, whose saved tab titles a landed rename updates. */
  readonly tabId: string;
  readonly chatId: string;
  /** The chat's own title, which Rename starts from. */
  readonly chatTitle: string;
  /** The title the row shows, which the "…" and the confirmation name it by. */
  readonly displayTitle: string;
  readonly className: string;
  readonly children: ReactNode;
}): ReactNode {
  const { epicId, tabId, chatId, displayTitle } = props;
  const canEdit = isEditableRole(useEpicPermissionRole());
  const connected = useEpicConnectionStatus() !== "closed";
  const provisional = useEpicStore((state) =>
    isProvisionalRecordRow(state, chatId),
  );
  const canMutate = canEdit && connected && !provisional;
  const hold = use(OverlayAnchorHoldContext);
  const row = useRef<HTMLDivElement | null>(null);
  const deleteHold = useRef<(() => void) | null>(null);
  const focusAfterCancel = useRef(false);
  const bindRow = useCallback((element: HTMLDivElement | null) => {
    row.current = element;
    if (element !== null) {
      if (focusAfterCancel.current) {
        focusAfterCancel.current = false;
        element
          .querySelector<HTMLButtonElement>("[data-row-menu-trigger]")
          ?.focus({ preventScroll: true });
      }
      return;
    }
    deleteHold.current?.();
    deleteHold.current = null;
  }, []);
  const manage = useChatRowManage({
    epicId,
    tabId,
    nodeId: chatId,
    nodeName: props.chatTitle,
    artifactType: "chat",
    canMutate,
    holdArchive: hold,
  });
  const pressOpensMenu = useRowPressOpensMenu();
  // The phone's drawer with a mouse: shown without a hover.
  const revealed = useTaskPanelDrawerClose() !== null;
  const { deletion } = manage;
  const {
    isRenaming,
    value: renameValue,
    inputRef,
    setValue: setRenameValue,
    commit: commitRename,
    onKeyDown: onRenameKeyDown,
  } = manage.rename;
  const [action, setAction] = useState<"move" | "promote" | null>(null);
  if (action && !canMutate) setAction(null);
  useOverlayAnchorHold(
    action !== null || isRenaming || deletion.open || deletion.pending,
  );
  if (action === "move")
    return (
      <InlineThreadMove
        epicId={epicId}
        chatId={chatId}
        cancel={() => {
          focusAfterCancel.current = true;
          setAction(null);
        }}
        close={() => setAction(null)}
      />
    );
  return (
    <>
      <SidebarRowMenuHost
        containerRef={bindRow}
        testId={`task-panel-thread-menu-host-${chatId}`}
        pressOpensMenu={pressOpensMenu}
        contextMenu={
          isRenaming ? null : (
            <ThreadRowMenuContent
              onPlacement={setAction}
              epicId={epicId}
              chatId={chatId}
              canMutate={canMutate}
              manage={manage}
              render={(entries) => (
                <ContextMenuContent>
                  <SidebarContextMenuItems entries={entries} />
                </ContextMenuContent>
              )}
            />
          )
        }
        className={cn(
          "group/tree-item relative flex min-w-0 items-center [-webkit-touch-callout:none]",
          pressOpensMenu && "rounded-md",
          props.className,
        )}
      >
        {isRenaming ? (
          <input
            ref={inputRef}
            value={renameValue}
            onChange={(event) => {
              setRenameValue(event.target.value);
            }}
            onBlur={() => {
              settleDetachedEpicMutation(
                commitRename(),
                "task panel thread",
                "rename commit",
              );
            }}
            onKeyDown={onRenameKeyDown}
            className="min-h-7 min-w-0 flex-1 rounded border-0 bg-transparent px-2 text-ui-sm text-foreground outline-none focus:ring-1 focus:ring-ring"
            aria-label={`Rename ${displayTitle}`}
            data-testid={`task-panel-thread-rename-input-${chatId}`}
          />
        ) : (
          props.children
        )}
        {isRenaming ? null : (
          <ThreadRowMenuContent
            onPlacement={setAction}
            epicId={epicId}
            chatId={chatId}
            canMutate={canMutate}
            manage={manage}
            render={(entries) => (
              <SidebarRowMoreMenu
                nodeId={chatId}
                label={`Thread actions for ${displayTitle}`}
                entries={entries}
                drawn={
                  pressOpensMenu
                    ? null
                    : {
                        size: rowControlSize(revealed),
                        className: cn(
                          "absolute right-1 top-1/2 -translate-y-1/2 transition-opacity",
                          revealed
                            ? "opacity-100"
                            : "opacity-0 focus-visible:opacity-100 group-hover/tree-item:opacity-100 aria-expanded:opacity-100",
                        ),
                      }
                }
              />
            )}
          />
        )}
      </SidebarRowMenuHost>
      {action === "promote" ? (
        <ThreadPlacementDialog
          epicId={epicId}
          chatId={chatId}
          title={displayTitle}
          close={() => setAction(null)}
        />
      ) : null}
      <AgentDeleteConfirmDialog
        nodeId={chatId}
        blockedReason={manage.botDeleteReason}
        open={deletion.open}
        onOpenChange={deletion.setOpen}
        title={`Delete ${EPIC_NODE_SENTENCE_NOUNS.chat} "${displayTitle}"?`}
        description={deletion.disclosure.description}
        cascadeSummary={deletion.disclosure.cascadeSummary}
        cascadeNestedUnder={deletion.disclosure.cascadeNestedUnder}
        actionLabel="Delete"
        isPending={deletion.pending}
        onConfirm={deletion.confirm}
        onPresent={() => {
          if (deleteHold.current === null)
            deleteHold.current = hold?.() ?? null;
        }}
        onCloseAutoFocus={(event) => {
          const active = document.activeElement;
          const trigger = row.current?.querySelector<HTMLButtonElement>(
            "[data-row-menu-trigger]",
          );
          if (
            (active === null || active === document.body) &&
            !hasPrimaryFocusIntent(() => true) &&
            trigger?.isConnected
          ) {
            event.preventDefault();
            trigger.focus({ preventScroll: true });
          }
        }}
        onFocusReturnComplete={() => {
          deleteHold.current?.();
          deleteHold.current = null;
        }}
      />
    </>
  );
}

/**
 * The thread's menu entries, resolved where a menu renders them. The archive
 * entry reads the thread's own status, so it is soft-disabled with its reason
 * while the thread works, as on every chat row; a host without the method
 * offers no archive entry at all. A thread is moved by dragging its row, so
 * "Move thread…" is listed only where rows cannot be dragged.
 */
function ThreadRowMenuContent(props: {
  readonly onPlacement: (action: "move" | "promote") => void;
  readonly epicId: string;
  readonly chatId: string;
  readonly canMutate: boolean;
  readonly manage: ChatRowManage;
  readonly render: (entries: ReadonlyArray<SidebarRowMenuEntry>) => ReactNode;
}): ReactNode {
  const { epicId, chatId, canMutate, manage } = props;
  const supported = useThreadPlacementSupported(manage.ownerHostId);
  const dragDisabled = useDragSourceDisabled();
  const movable = useEpicStore((state) => {
    const chat = state.chats.byId[chatId];
    return (
      Object.hasOwn(state.chats.byId, chatId) &&
      chat.chatKind === "thread" &&
      chat.ownedByViewer &&
      !chat.external &&
      !chat.pendingMove
    );
  });
  const status = useChatRowOwnStatusKind({
    epicId,
    nodeId: chatId,
    ownerHostId: manage.ownerHostId,
    artifactType: "chat",
  });
  const chatKind = useChatTitleKind(chatId);
  const sharing = useChatRowSharing(epicId, chatId, "chat", canMutate);
  const archiveEntry = manage.archive.supported
    ? chatRowArchiveState({
        chatKind,
        canMutate,
        isArchived: manage.archive.isArchived,
        archivePending: manage.archive.pending,
        status,
        selectionMode: false,
        isRenaming: manage.rename.isRenaming,
        hasChildren: false,
        expanded: false,
      }).entry
    : null;
  const moveEntry: SidebarRowMenuEntry = {
    kind: "item",
    id: "move",
    label: "Move thread…",
    icon: <FolderInput className="size-3.5" />,
    disabled: !canMutate || manage.writeRoutes.rename !== "registry-rpc",
    disabledTooltip: null,
    variant: "default",
    testIds: {
      dropdown: `thread-move-${chatId}`,
      context: `thread-context-move-${chatId}`,
    },
    onSelect: () => props.onPlacement("move"),
  };
  return props.render(
    chatRowManageEntries(
      {
        nodeId: chatId,
        canMutate,
        writeRoutes: manage.writeRoutes,
        botDeleteReason: manage.botDeleteReason,
        archiveEntry,
        sharingEntry: sharing.entry,
        onStartRename: manage.rename.start,
        onToggleArchive: manage.archive.onToggle,
        onToggleSharing: sharing.onToggle,
        onPerformDelete: manage.deletion.perform,
      },
      {
        first: [
          notificationMenuEntry({ epicId, chatId, hostId: manage.ownerHostId }),
        ],
        beforeDelete:
          movable && supported
            ? [
                ...(dragDisabled ? [moveEntry] : []),
                {
                  kind: "item",
                  id: "promote",
                  label: "Make bot…",
                  icon: <Bot className="size-3.5" />,
                  disabled:
                    !canMutate || manage.writeRoutes.rename !== "registry-rpc",
                  disabledTooltip: null,
                  variant: "default",
                  testIds: {
                    dropdown: `thread-promote-${chatId}`,
                    context: `thread-context-promote-${chatId}`,
                  },
                  onSelect: () => props.onPlacement("promote"),
                },
              ]
            : [],
      },
    ),
  );
}
