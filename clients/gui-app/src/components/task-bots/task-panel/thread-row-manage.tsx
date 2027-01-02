import { notificationMenuEntry } from "@/components/notifications/notification-menu-entry";
import { Bot, Square } from "lucide-react";
import { StopChildrenDialog } from "@/components/chat/chat-stop-children-dialog";
import { MakeRoleDialog } from "@/components/chat-role-change/make-role-dialog";
import { useWorkerRoleChanges } from "@/components/chat-role-change/use-worker-role-changes";
import { useMessageBotAction } from "@/components/epic-canvas/renderers/use-message-bot";
import { useHasRoleChange } from "@/lib/chat-role-change/supported-changes";
import {
  useState,
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import {
  chatRowArchiveState,
  chatRowManageEntries,
  useChatRowManage,
  useChatRowOwnStatusKind,
  useChatRowSharing,
  type ChatRowManage,
} from "@/components/epic-canvas/sidebar/chat-row-actions";
import { AgentDeleteConfirmDialog } from "@/components/epic-canvas/sidebar/agent-delete-confirm-dialog";
import { rowControlSize } from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import { SidebarRowMenuHost } from "@/components/epic-canvas/sidebar/sidebar-row-menu-host";
import {
  SidebarContextMenuItems,
  SidebarDropdownMenuItems,
  type SidebarRowMenuEntry,
} from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import {
  SidebarRowMoreMenu,
  SidebarRowMoreMenuFrame,
} from "@/components/epic-canvas/sidebar/sidebar-row-more-menu";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { chatRow } from "@/components/task-bots/chat-rows";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { ContextMenuContent } from "@/components/ui/context-menu";
import {
  OverlayAnchorHoldContext,
  useOverlayAnchorHold,
} from "@/components/ui/overlay-anchor-hold";
import {
  useAgentStopControls,
  type AgentRow,
} from "@/hooks/agent/use-agent-stop-controls";
import { useStopAgentOnHost } from "@/hooks/agent/use-stop-agent-on-host";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useEpicStore } from "@/hooks/use-epic-store";
import { chatDeleteTitle } from "@/lib/bots-in-tasks/chat-title-kind";
import { ChatTitleKindContext } from "@/lib/bots-in-tasks/chat-title-kind-context";
import { settleDetachedEpicMutation } from "@/lib/artifacts/detached-epic-mutation";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import type { ChatSharingMenuDecision } from "@/lib/chats/chat-sharing-ux";
import { displayTitle as shownTitle } from "@/lib/display-title";
import { hasPrimaryFocusIntent } from "@/lib/focus/primary-focus-coordinator";
import { isEditableRole } from "@/lib/epic-permissions";
import {
  useEpicConnectionStatus,
  useEpicPermissionRole,
} from "@/lib/epic-selectors";
import { cn } from "@/lib/utils";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useChatsDrawnAhead } from "@/providers/open-chat-rows-context";
import { ArchiveRowActionContext } from "./task-rail-context";
import { isProvisionalRecordRow } from "@/stores/epics/open-epic/record-stand-ins";
import { useRowPressOpensMenu } from "./row-press-menu-context";
import {
  useTaskPanelDrawerClose,
  useTaskPanelDrawerCloseThen,
} from "./task-panel-drawer-context";

interface ManagedRowProps {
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
}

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
export function ManagedThreadRow(props: ManagedRowProps): ReactNode {
  return <ManagedRow {...props} kind="thread" />;
}

/**
 * A worker's row in the task panel on the same host as a thread's
 * (`ManagedThreadRow`), with the worker's menu (`WorkerRowMenuItems`).
 */
export function ManagedWorkerRow(props: ManagedRowProps): ReactNode {
  return <ManagedRow {...props} kind="agent" />;
}

/** The words and test ids that name a row's kind. */
const ROW_COPY = {
  thread: {
    slug: "thread",
    actions: "Thread actions for",
    remove: "Delete thread",
  },
  agent: {
    slug: "worker",
    actions: "Worker actions for",
    remove: "Delete worker",
  },
} as const;

const ROW_CLASS = "group/tree-item relative flex min-w-0 items-center";

type RowWithKind = ManagedRowProps & { readonly kind: "thread" | "agent" };

function ManagedRow(props: RowWithKind): ReactNode {
  // The list can still have rows while their management actions have no session.
  if (useMaybeOpenEpicHandle() === null) {
    return (
      <div className={cn(ROW_CLASS, props.className)}>{props.children}</div>
    );
  }
  return <SessionManagedRow {...props} />;
}

function SessionManagedRow(props: RowWithKind): ReactNode {
  const { epicId, tabId, chatId, displayTitle, kind } = props;
  const copy = ROW_COPY[kind];
  const canEdit = isEditableRole(useEpicPermissionRole());
  const connected = useEpicConnectionStatus() !== "closed";
  const provisional = useEpicStore((state) =>
    isProvisionalRecordRow(state, chatId),
  );
  const ahead = useChatsDrawnAhead();
  const canMutate = canEdit && connected && !provisional && !ahead;
  const hold = use(OverlayAnchorHoldContext);
  const archiveAction = use(ArchiveRowActionContext);
  const row = useRef<HTMLDivElement | null>(null);
  const deleteHold = useRef<(() => void) | null>(null);
  const bindRow = useCallback((element: HTMLDivElement | null) => {
    row.current = element;
    if (element !== null) return;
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
    canSubmit: archiveAction?.canSubmit,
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
  const [making, setMaking] = useRowQuestion<"thread" | "bot">(canMutate);
  const holdArchivePages = useEffectEvent(() => archiveAction?.hold());
  const actionOpen = isRenaming || deletion.open;
  useLayoutEffect(() => {
    if (actionOpen) return holdArchivePages() ?? undefined;
  }, [actionOpen]);
  const [stopping, setStopping] =
    useRowQuestion<ReadonlyArray<AgentRow>>(canMutate);
  useOverlayAnchorHold(
    making !== null || stopping !== null || actionOpen || deletion.pending,
  );
  const pick = useMenuPick();
  const more = {
    nodeId: chatId,
    label: `${copy.actions} ${displayTitle}`,
    drawn: drawnMore(pressOpensMenu, revealed),
  };
  const menu = { epicId, chatId, canMutate, manage };
  const workerItems = (variant: "dropdown" | "context"): ReactNode => (
    <WorkerRowMenuItems
      {...menu}
      variant={variant}
      onMake={setMaking}
      onStopWith={setStopping}
      onPick={pick.keep}
      onGone={pick.run}
    />
  );
  const menus =
    kind === "thread"
      ? {
          context: (
            <ThreadRowMenuContent
              {...menu}
              onPromote={() => setMaking("bot")}
              render={(entries) => (
                <ContextMenuContent>
                  <SidebarContextMenuItems entries={entries} />
                </ContextMenuContent>
              )}
            />
          ),
          more: (
            <ThreadRowMenuContent
              {...menu}
              onPromote={() => setMaking("bot")}
              render={(entries) => (
                <SidebarRowMoreMenu {...more} entries={entries} />
              )}
            />
          ),
        }
      : {
          context: (
            <ContextMenuContent onCloseAutoFocus={pick.onCloseAutoFocus}>
              {workerItems("context")}
            </ContextMenuContent>
          ),
          more: (
            <SidebarRowMoreMenuFrame
              {...more}
              onCloseAutoFocus={pick.onCloseAutoFocus}
            >
              {workerItems("dropdown")}
            </SidebarRowMoreMenuFrame>
          ),
        };
  return (
    <>
      <SidebarRowMenuHost
        containerRef={bindRow}
        testId={`task-panel-${copy.slug}-menu-host-${chatId}`}
        pressOpensMenu={pressOpensMenu}
        contextMenu={isRenaming ? null : menus.context}
        className={cn(
          ROW_CLASS,
          "[-webkit-touch-callout:none]",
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
                `task panel ${copy.slug}`,
                "rename commit",
              );
            }}
            onKeyDown={onRenameKeyDown}
            className="min-h-7 min-w-0 flex-1 rounded border-0 bg-transparent px-2 text-ui-sm text-foreground outline-none focus:ring-1 focus:ring-ring"
            aria-label={`Rename ${displayTitle}`}
            data-testid={`task-panel-${copy.slug}-rename-input-${chatId}`}
          />
        ) : (
          props.children
        )}
        {isRenaming ? null : menus.more}
      </SidebarRowMenuHost>
      <RowRoleDialog
        epicId={epicId}
        chatId={chatId}
        title={displayTitle}
        kind={kind}
        making={making}
        close={() => setMaking(null)}
      />
      {stopping === null ? null : (
        <WorkerStopChildren
          epicId={epicId}
          chatId={chatId}
          hostId={manage.ownerHostId}
          agents={stopping}
          close={() => setStopping(null)}
        />
      )}
      <AgentDeleteConfirmDialog
        nodeId={chatId}
        blockedReason={manage.botDeleteReason}
        open={deletion.open}
        onOpenChange={deletion.setOpen}
        title={chatDeleteTitle(kind, displayTitle)}
        actionLabel={copy.remove}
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

/** What a row asks about, `null` for nothing: gone once the row can't change. */
function useRowQuestion<T>(
  canMutate: boolean,
): readonly [T | null, (about: T | null) => void] {
  const [about, setAbout] = useState<T | null>(null);
  if (about !== null && !canMutate) setAbout(null);
  return [about, setAbout];
}

/** How a row's "…" is drawn; `null` on touch, where a long press opens it. */
function drawnMore(pressOpensMenu: boolean, revealed: boolean) {
  if (pressOpensMenu) return null;
  return {
    size: rowControlSize(revealed),
    className: cn(
      "absolute right-1 top-1/2 -translate-y-1/2 transition-opacity",
      revealed
        ? "opacity-100"
        : "opacity-0 focus-visible:opacity-100 group-hover/tree-item:opacity-100 aria-expanded:opacity-100",
    ),
  };
}

/**
 * Keeps a menu pick that moves focus elsewhere until its menu is gone, so the
 * closed menu does not take focus back to the row: `keep` on the pick,
 * `onCloseAutoFocus` on the menu's content, and `run` once the items are gone,
 * for a menu whose close is skipped.
 */
function useMenuPick(): {
  readonly keep: (run: () => void) => void;
  readonly run: () => void;
  readonly onCloseAutoFocus: (event: Event) => void;
} {
  const picked = useRef<(() => void) | null>(null);
  const keep = useCallback((run: () => void): void => {
    picked.current = run;
  }, []);
  const run = useCallback((): void => {
    const pick = picked.current;
    picked.current = null;
    pick?.();
  }, []);
  const onCloseAutoFocus = useCallback(
    (event: Event): void => {
      if (picked.current === null) return;
      event.preventDefault();
      run();
    },
    [run],
  );
  return { keep, run, onCloseAutoFocus };
}

/** The question before a row's chat is given the role `making`. */
function RowRoleDialog(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly title: string;
  readonly kind: "thread" | "agent";
  readonly making: "thread" | "bot" | null;
  readonly close: () => void;
}): ReactNode {
  const { kind, making, ...dialog } = props;
  if (making === null) return null;
  return kind === "thread" ? (
    <MakeRoleDialog {...dialog} from="thread" to="bot" />
  ) : (
    <MakeRoleDialog {...dialog} from="agent" to={making} />
  );
}

interface RowMenuProps {
  readonly epicId: string;
  readonly chatId: string;
  readonly canMutate: boolean;
  readonly manage: ChatRowManage;
}

/** A row's own entries around the ones every chat row has. */
interface RowMenuSlots {
  readonly first: ReadonlyArray<SidebarRowMenuEntry>;
  readonly beforeDelete: ReadonlyArray<SidebarRowMenuEntry>;
}

/**
 * A row's menu entries around `slots`, resolved where a menu renders them,
 * and whether the chat has a turn running. The archive entry reads the chat's
 * own status, so it is soft-disabled with its reason while the chat works, as
 * on every chat row; a host without the method offers no archive entry at all.
 */
function useRowManageEntries(
  props: RowMenuProps,
  sharing: {
    readonly entry: ChatSharingMenuDecision;
    readonly onToggle: () => void;
  },
): {
  readonly inTurn: boolean;
  readonly entries: (slots: RowMenuSlots) => ReadonlyArray<SidebarRowMenuEntry>;
} {
  const { epicId, chatId, canMutate, manage } = props;
  const status = useChatRowOwnStatusKind({
    epicId,
    nodeId: chatId,
    ownerHostId: manage.ownerHostId,
    artifactType: "chat",
  });
  const chatKind = useChatTitleKind(chatId);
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
  return {
    inTurn: status.running === "turn",
    entries: (slots) =>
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
            ...slots.first,
            notificationMenuEntry({
              epicId,
              chatId,
              hostId: manage.ownerHostId,
            }),
          ],
          beforeDelete: slots.beforeDelete,
        },
      ),
  };
}

/**
 * The thread's menu entries. A thread is moved by dragging its row, so no
 * entry moves it.
 */
function ThreadRowMenuContent(
  props: RowMenuProps & {
    readonly onPromote: () => void;
    readonly render: (entries: ReadonlyArray<SidebarRowMenuEntry>) => ReactNode;
  },
): ReactNode {
  const { epicId, chatId, canMutate, manage } = props;
  const { entries } = useRowManageEntries(
    props,
    useChatRowSharing(epicId, chatId, "chat", canMutate),
  );
  const supported = useHasRoleChange(manage.ownerHostId);
  const assistantTask = useIsAssistantTask(epicId);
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
  return props.render(
    entries({
      first: [],
      beforeDelete:
        movable && supported && !assistantTask
          ? [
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
                onSelect: props.onPromote,
              },
            ]
          : [],
    }),
  );
}

/** A worker's row offers no sharing entry: its bot's sharing decides it. */
const NO_SHARING = {
  entry: { kind: "hidden" },
  onToggle: () => undefined,
} as const;

/**
 * The items of a worker's menu, for its "…" or its context menu: Stop while
 * the person's own worker has a turn running, the bot to message about it,
 * the entries every chat row has, and the roles it can be given. Rendered
 * inside the menu, so a row with no open menu reads none of it.
 */
function WorkerRowMenuItems(
  props: RowMenuProps & {
    readonly variant: "dropdown" | "context";
    readonly onMake: (to: "thread" | "bot") => void;
    /** Stop was picked while `agents` under the worker were working. */
    readonly onStopWith: (agents: ReadonlyArray<AgentRow>) => void;
    /** Keeps what a pick does until the menu is gone. */
    readonly onPick: (run: () => void) => void;
    readonly onGone: () => void;
  },
): ReactNode {
  const { epicId, chatId, canMutate, manage, onGone } = props;
  const { inTurn, entries } = useRowManageEntries(props, NO_SHARING);
  const own = useEpicStore(
    (state) => chatRow(state.chats.byId, chatId)?.ownedByViewer === true,
  );
  const stop = useStopAgentOnHost();
  const under = useAgentStopControls({ epicId, rootAgentId: chatId });
  const bots = useMessageBotAction(epicId, chatId);
  const roles = useWorkerRoleChanges(chatId);
  const closeDrawerThen = useTaskPanelDrawerCloseThen();
  // Gone with a pick outstanding and no close to run it (its pane lost focus).
  useEffect(
    () => () => {
      window.setTimeout(onGone, 0);
    },
    [onGone],
  );
  const cannotMake = !canMutate || manage.writeRoutes.rename !== "registry-rpc";
  const first: SidebarRowMenuEntry[] = [];
  if (inTurn && own && canMutate) {
    first.push({
      kind: "item",
      id: "stop",
      label: "Stop",
      icon: <Square className="size-3.5 fill-current" />,
      disabled: false,
      disabledTooltip: null,
      variant: "default",
      testIds: {
        dropdown: `worker-stop-${chatId}`,
        context: `worker-context-stop-${chatId}`,
      },
      onSelect: () => {
        if (under.descendants.length > 0) {
          props.onStopWith(under.descendants);
          return;
        }
        stop.mutate({
          hostId: manage.ownerHostId,
          epicId,
          agentId: chatId,
          cascade: false,
        });
      },
    });
  }
  if (bots.targets !== null) {
    const bot = bots.targets.primary;
    first.push({
      kind: "item",
      id: "message-bot",
      label: `Message ${shownTitle(bot.title, "bot")}`,
      icon: (
        <BotMascot
          chatId={bot.id}
          appearance={bot.appearance ?? null}
          taskId={null}
          size="xs"
        />
      ),
      disabled: false,
      disabledTooltip: null,
      variant: "default",
      testIds: {
        dropdown: `worker-message-bot-${chatId}`,
        context: `worker-context-message-bot-${chatId}`,
      },
      onSelect: () => {
        const message = (): void => {
          bots.message(bot.id);
        };
        // The phone's drawer lies over the bot's chat and holds the focus.
        props.onPick(
          closeDrawerThen === null
            ? message
            : () => {
                closeDrawerThen(message);
              },
        );
      },
    });
  }
  if (first.length > 0) first.push({ kind: "separator", id: "after-worker" });
  const beforeDelete: SidebarRowMenuEntry[] = [];
  if (roles.thread) {
    beforeDelete.push({
      kind: "item",
      id: "make-thread",
      label: "Make thread…",
      icon: <ThreadMark className="size-3.5" />,
      disabled: cannotMake,
      disabledTooltip: null,
      variant: "default",
      testIds: {
        dropdown: `worker-make-thread-${chatId}`,
        context: `worker-context-make-thread-${chatId}`,
      },
      onSelect: () => {
        props.onMake("thread");
      },
    });
  }
  if (roles.bot) {
    beforeDelete.push({
      kind: "item",
      id: "make-bot",
      label: "Make bot…",
      icon: <Bot className="size-3.5" />,
      disabled: cannotMake,
      disabledTooltip: null,
      variant: "default",
      testIds: {
        dropdown: `worker-make-bot-${chatId}`,
        context: `worker-context-make-bot-${chatId}`,
      },
      onSelect: () => {
        props.onMake("bot");
      },
    });
  }
  const all = entries({ first, beforeDelete });
  return props.variant === "dropdown" ? (
    <SidebarDropdownMenuItems entries={all} />
  ) : (
    <SidebarContextMenuItems entries={all} />
  );
}

/**
 * Asked when Stop is picked on a worker's row while workers it started are
 * working: stop them all, or only this one.
 */
function WorkerStopChildren(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string | null;
  readonly agents: ReadonlyArray<AgentRow>;
  readonly close: () => void;
}): ReactNode {
  const stop = useStopAgentOnHost();
  // The workers working now; the ones at the pick once none is left.
  const working = useAgentStopControls({
    epicId: props.epicId,
    rootAgentId: props.chatId,
  }).descendants;
  const send = (cascade: boolean): void => {
    props.close();
    stop.mutate({
      hostId: props.hostId,
      epicId: props.epicId,
      agentId: props.chatId,
      cascade,
    });
  };
  return (
    <ChatTitleKindContext value="agent">
      <StopChildrenDialog
        open
        onOpenChange={(open) => {
          if (!open) props.close();
        }}
        agents={working.length > 0 ? working : props.agents}
        onStopAll={() => {
          send(true);
        }}
        onStopOnlyThis={() => {
          send(false);
        }}
      />
    </ChatTitleKindContext>
  );
}
