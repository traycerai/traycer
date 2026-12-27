import type { TaskPinDispatch } from "@/components/layout/tabs/tab-strip-controller";
import { useTaskMoveFreeze } from "@/hooks/task-move/use-task-move-progress";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type TouchEvent,
} from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  useDraggable,
  useDroppable,
  type DraggableSyntheticListeners,
} from "@dnd-kit/core";
import {
  HEADER_TAB_DND_TYPE,
  HEADER_TAB_SLOT_DND_TYPE,
  getHeaderTabDragId,
  getHeaderTabSlotDropId,
  type HeaderTabDragData,
  type HeaderTabSlotDropData,
} from "@/components/layout/tabs/header-tab-dnd";
import { useDragSourceDisabled } from "@/components/epic-canvas/dnd/use-drag-source-disabled";
import {
  useRegisteredEpicLocalHome,
  useRegisteredEpicPermissionRole,
} from "@/lib/epic-selectors";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type { TaskPinnedState } from "@/hooks/epic/use-epic-task-pinned-states-query";
import { useEpicWaitingReason } from "@/hooks/epic/use-epic-activity-status";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { isEditableRole } from "@/lib/epic-permissions";
import {
  getEpicSessionHandleHostClient,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { resolveTaskTabTitleRequester } from "@/lib/epic-title-requester";
import {
  readRegisteredTaskTitleBusy,
  runDirectTaskTitleWrite,
  useRegisteredTaskTitleBusy,
} from "@/hooks/epic/use-write-field-busy";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { toastFromHostError } from "@/lib/host-error-toast";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { toastIndeterminateHostWrite } from "@/lib/owner-host-write-error-toast";
import {
  onWritePress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import {
  useInlineRename,
  type InlineRename,
} from "@/hooks/ui/use-inline-rename";
import { reconcileAuthoritativeEpicTitleInCloudTaskCaches } from "@/lib/cloud-epic-tasks-query/cache";
import {
  settleDetachedEpicTitleCommit,
  settleEpicTitleWrite,
  settleUnknownEpicTitleWrite,
} from "@/lib/epic-title-write-settlement";
import { useTabLeaderModifierForIndex } from "@/providers/keybinding-context";
import {
  leaderDigitFor,
  leaderHint,
} from "@/components/ui/leader-digit-shortcuts";
import type { HeaderTabDragGhostSource } from "@/components/epic-canvas/dnd/dnd-store";
import type { TaskCounts } from "@/components/layout/tabs/side-strip/count-ping";
import { useSurfaceNotificationIndicatorState } from "@/components/notifications/notification-indicator-context";
import { useHeaderTabTitle } from "./header-tab-presentation";
import { withWaitingIndicator } from "./tab-waiting";
import { mergeRefs } from "@/lib/merge-refs";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import type { TabSplitCommandId } from "@/stores/tabs/tab-split-commands";
import { tabResolveIntent } from "@/stores/tabs/registry";
import type { HeaderTabKind } from "@/stores/tabs/registry";
import {
  tabAppearance,
  type HeaderTab,
  type HeaderTabAppearance,
} from "@/stores/tabs/types";
import { navigateToTabIntent } from "@/lib/tab-navigation";
import { tabRefKey } from "@/stores/tabs/layout";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import type { NotificationIndicatorState } from "@/stores/notifications/notification-indicator-state";

const LONG_PRESS_CONTEXT_MENU_MS = 500;

export interface HeaderTabDndConfig {
  readonly stripItemId: string;
  readonly index: number;
  readonly isDropSlot: boolean;
}

export interface StripTabItemInput {
  readonly tab: HeaderTab;
  /** Member index; drives the Alt-digit leader badge. */
  readonly index: number;
  /** `null` makes this a member control inside a group-level reorder frame. */
  readonly dnd: HeaderTabDndConfig | null;
  readonly isActive: boolean;
  readonly onClose: (tab: HeaderTab) => void;
  readonly onCloseOtherTabs: (tab: HeaderTab) => void;
  readonly canCloseOtherTabs: boolean;
  readonly onDuplicateTab: (tab: HeaderTab) => void;
  readonly onOpenInNewWindow: (tab: HeaderTab) => void;
  readonly canOpenInNewWindow: boolean;
  readonly onSplitCommand: (id: TabSplitCommandId, tab: HeaderTab) => void;
  readonly taskPinnedState: TaskPinnedState | null;
  readonly isTaskPinPending: boolean;
  readonly onTaskPinMenuOpen: (epicId: string) => void;
  readonly onSetTaskPinned: TaskPinDispatch;
}

/** Attributes and handlers for the element that IS the tab. */
export interface StripTabRootProps {
  readonly role: "tab";
  readonly tabIndex: 0;
  readonly "aria-selected": boolean;
  readonly "data-testid": string;
  readonly "data-header-tab-key": string;
  readonly "data-tab-kind": HeaderTabKind;
  readonly "data-tab-index": number;
  readonly onClick: () => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  readonly onAuxClick: (event: MouseEvent<HTMLDivElement>) => void;
  readonly onTouchStart: (event: TouchEvent<HTMLDivElement>) => void;
  readonly onTouchMove: () => void;
  readonly onTouchEnd: () => void;
  readonly onTouchCancel: () => void;
}

export interface StripTabLeaderBadge {
  readonly modifier: "alt";
  readonly index: number;
  readonly hint: string;
}

export interface StripTabItem {
  readonly rootRef: (node: HTMLDivElement | null) => void;
  /** Spread AFTER `dragListeners`, so the tab's own key handler wins. */
  readonly rootProps: StripTabRootProps;
  readonly dragListeners: DraggableSyntheticListeners;
  readonly isDragging: boolean;
  /**
   * Called by a rail tile with the counts it draws, so a drag that starts
   * carries them.
   */
  readonly publishTileCounts: (counts: TaskCounts) => void;
  readonly appearance: HeaderTabAppearance | null;
  /** The notification indicator with the waiting reason merged in. */
  readonly indicatorState: NotificationIndicatorState;
  readonly displayName: string;
  readonly displayTab: HeaderTab;
  readonly canClose: boolean;
  readonly canEditTitle: boolean;
  readonly titleBusy: boolean;
  readonly rename: InlineRename;
  readonly leaderBadge: StripTabLeaderBadge | null;
  readonly close: () => void;
  readonly setTaskPinned: (
    pinned: boolean,
    reading: TaskPinnedState | null,
  ) => void;
}

/**
 * A cloud-homed epic's rename is a CLOUD write sent over the local-host
 * connection, which does not carry the renderer's verdict - so the role
 * alone is not admission once the session is `unverified`. A local-homed
 * epic renames on this machine's own disk and stays editable. Same rule and
 * exemption as the History rows and the mobile header.
 */
function canEditEpicTabTitle(input: {
  readonly isEpicTab: boolean;
  /** The assistant task keeps the name it was created with. */
  readonly isAssistantTask: boolean;
  readonly permissionRole: PermissionRole | null;
  readonly localHome: boolean;
  readonly cloudAuthorized: boolean;
  /** A moving task's title waits for the move to end. */
  readonly moving: boolean;
}): boolean {
  return (
    input.isEpicTab &&
    !input.isAssistantTask &&
    !input.moving &&
    isEditableRole(input.permissionRole) &&
    (input.localHome || input.cloudAuthorized)
  );
}

/**
 * Every per-tab behaviour of a strip tab - activation, drag, rename, long-press
 * menu, pin, leader badge and the merged indicator - independent of how the
 * tab is painted.
 */
export function useStripTabItem(input: StripTabItemInput): StripTabItem {
  return useStripTabControls(input, useStripTabDrag(input));
}

export interface StripTabDrag {
  readonly dndRef: (element: HTMLElement | null) => void;
  readonly listeners: DraggableSyntheticListeners;
  readonly isDragging: boolean;
  readonly publishTileCounts: (counts: TaskCounts) => void;
  readonly dragGhost: HeaderTabDragGhostSource;
}

export function useStripTabDrag(input: StripTabItemInput): StripTabDrag {
  const { tab, dnd } = input;
  const tabEpicId = tab.kind === "epic" ? tab.epicId : null;
  const appearance = tabAppearance(tab);
  // Read once here rather than inside `TabLeadingIcon`, so the SAME resolved
  // value can also ride the drag payload below - the strip item is the drag
  // source, and at the moment a drag starts it already holds everything the
  // ghost needs.
  const notificationState = useSurfaceNotificationIndicatorState(
    { epicId: tabEpicId ?? tab.id },
    null,
  );
  const sessionWaitingReason = useEpicWaitingReason(tabEpicId);
  const indicatorState = withWaitingIndicator(
    notificationState,
    sessionWaitingReason,
  );
  // `selectNotificationIndicatorState` returns a fresh object on every render
  // once any field is set, so a memo that closed over `indicatorState` itself
  // would recompute - and cascade into the draggable's `data` - on every
  // unrelated re-render. Destructured to locals here so the memo below closes
  // over the primitives it actually depends on, which is the same thing
  // `exhaustive-deps` then verifies rather than something it has to be told.
  const {
    unreadFailure,
    unreadNonTerminalFailure,
    unreadTerminalFailure,
    pendingApproval,
    pendingInterview,
    unreadDone,
  } = indicatorState;
  // The counts a rail tile draws are read below this hook, under the strip's
  // per-chat scopes; the tile keeps this box current, and a drag reads it as
  // it starts.
  const tileCounts = useRef<TaskCounts | null>(null);
  const publishTileCounts = useCallback((counts: TaskCounts) => {
    tileCounts.current = counts;
  }, []);
  const dragGhost = useMemo<HeaderTabDragGhostSource>(
    () => ({
      appearance,
      indicatorState: {
        unreadFailure,
        unreadNonTerminalFailure,
        unreadTerminalFailure,
        pendingApproval,
        pendingInterview,
        unreadDone,
      },
      tileCounts,
    }),
    [
      appearance,
      unreadFailure,
      unreadNonTerminalFailure,
      unreadTerminalFailure,
      pendingApproval,
      pendingInterview,
      unreadDone,
    ],
  );
  const {
    ref: dndRef,
    listeners,
    isDragging,
  } = useHeaderTabDnd(tab.kind, tab.id, dnd, dragGhost);
  return { dndRef, listeners, isDragging, publishTileCounts, dragGhost };
}

export function useStripTabControls(
  input: StripTabItemInput,
  drag: StripTabDrag,
): StripTabItem {
  const { tab, index, isActive, onClose, onSetTaskPinned } = input;
  const tabEpicId = tab.kind === "epic" ? tab.epicId : null;
  const { dndRef, listeners, isDragging, publishTileCounts, dragGhost } = drag;
  const { appearance, indicatorState } = dragGhost;
  const tabRef = useRef<HTMLDivElement | null>(null);
  // No reveal of its own: the STRIP owns it (L-146). A per-item
  // `scrollIntoView` had no drag gate, revealed one half of a split group
  // rather than the member, and scrolled every scrollable ancestor with it.
  const rootRef = useCallback(
    (node: HTMLDivElement | null) => {
      dndRef(node);
      tabRef.current = node;
    },
    [dndRef],
  );
  const longPressTimerRef = useRef<number | null>(null);
  const modifier = useTabLeaderModifierForIndex(index);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { resolvedTabName, displayName } = useHeaderTabTitle(tab);
  const permissionRole = useRegisteredEpicPermissionRole(tabEpicId);
  const localHome = useRegisteredEpicLocalHome(tabEpicId);
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const titleBusy = useRegisteredTaskTitleBusy(tabEpicId);
  const moving = useTaskMoveFreeze(tabEpicId ?? "") !== null;
  const isAssistantTask = useIsAssistantTask(tabEpicId);
  const canEditTitle = canEditEpicTabTitle({
    isEpicTab: tab.kind === "epic",
    isAssistantTask,
    permissionRole,
    localHome,
    cloudAuthorized,
    moving,
  });
  const canClose = tab.kind !== "epic" || tab.canClose;
  const displayTab = useMemo(
    () =>
      resolvedTabName === tab.name
        ? tab
        : {
            ...tab,
            name: resolvedTabName,
          },
    [resolvedTabName, tab],
  );
  const press = useWritePress();
  const commitEpicTitle = useCallback(
    async (next: string, write: WritePress) => {
      if (tab.kind !== "epic") return;
      // An edit opened before a move started still commits on blur or Enter.
      if (useTaskMoveDialogStore.getState().frozenTasks.has(tab.epicId)) return;
      // Re-checked at COMMIT: an edit opened before a demotion must not land
      // on the retained credential afterwards.
      if (
        !localHome &&
        !authorizesCloudCapability(useAuthStore.getState().status)
      ) {
        return;
      }
      const epicId = tab.epicId;
      const tabHostId = tab.hostId;
      const handle = getOpenEpicRegistry().peek(epicId);
      if (handle !== null) {
        const client = getEpicSessionHandleHostClient(handle);
        const hostId = client?.getActiveHostId() ?? null;
        const userId = client?.getRequestContextUserId() ?? null;
        const state = handle.store.getState();
        const submission = state.submitWriteCommand({
          kind: "update-epic-title",
          title: next,
          updatedAt: Date.now(),
        });
        if (submission === "busy") return;
        const commandId = await submission;
        if (commandId === null) return;
        settleEpicTitleWrite(state.waitForWriteCommand(commandId), {
          onCommitted: () => {
            if (userId === null) return;
            reconcileAuthoritativeEpicTitleInCloudTaskCaches(
              queryClient,
              { hostId, userId },
              epicId,
              next,
            );
          },
          source: "Task tabs",
          handle,
        });
        return;
      }
      const client = resolveTaskTabTitleRequester({
        binding: getHostBindingSnapshot(),
        queryClient,
        epicId,
        tabHostId,
        localHome,
      });
      if (client === null) {
        reportableErrorToast(
          "Couldn't reach the host to rename the task.",
          undefined,
          {
            title: "Could not rename task",
            message: "The host was unavailable.",
            code: null,
            source: "Task tabs",
          },
        );
        return;
      }
      const hostId = client.getActiveHostId();
      const userId = client.getRequestContextUserId();
      // Sent only while the sign-in the rename was committed on is current.
      return runDirectTaskTitleWrite(epicId, () =>
        onWritePress(write, "epic.updateTitle", null, () =>
          client.request("epic.updateTitle", {
            epicDelta: { id: epicId, title: next, updatedAt: Date.now() },
          }),
        ).then(
          () => {
            if (userId === null) return;
            reconcileAuthoritativeEpicTitleInCloudTaskCaches(
              queryClient,
              { hostId, userId },
              epicId,
              next,
            );
          },
          (error: unknown) => {
            if (!(error instanceof HostRpcError)) {
              reportableErrorToast("Couldn't rename task.", undefined, {
                title: "Could not rename task",
                message: null,
                code: null,
                source: "Task tabs",
              });
              return;
            }
            const unknown = settleUnknownEpicTitleWrite(
              error,
              queryClient,
              hostId,
              userId,
            );
            if (unknown && !(error instanceof SettingsSaveSignInEndedError))
              toastIndeterminateHostWrite();
            else toastFromHostError(error, "Couldn't rename task.");
          },
        ),
      );
    },
    // The overlay reveals the authoritative title on failure rather than
    // restoring a captured one, so this callback does not depend on
    // `resolvedTabName`.
    [localHome, queryClient, tab],
  );
  const rename = useInlineRename({
    // Bind to the RAW title, not `displayName` - editing must never seed the
    // "Untitled task" fallback into the input and persist it as a real title.
    value: resolvedTabName,
    canEdit: canEditTitle,
    isBlocked: () => readRegisteredTaskTitleBusy(tabEpicId),
    // Wrapped: the property is declared void-returning and the commit is a
    // round trip now. Fire-and-forget, but SETTLED - the enqueue inside can
    // reject on a real bridge fault, and unhandled that is a rename which
    // silently did nothing.
    onCommit: (next: string) => {
      settleDetachedEpicTitleCommit(
        commitEpicTitle(next, press()),
        "Task tabs",
      );
    },
  });

  const activateTab = useCallback(() => {
    if (rename.isEditing) return;
    navigateToTabIntent(navigate, tabResolveIntent(tab), undefined);
  }, [navigate, rename.isEditing, tab]);
  // Chrome selects a tab the moment a drag picks it up, not on release - the
  // tab travelling under the pointer must be the active one. Click activation
  // cannot cover this: a completed drag suppresses the click. Runs only on the
  // false→true edge (isActive flips right after, ending the effect's work).
  useEffect(() => {
    if (!isDragging || isActive) return;
    activateTab();
  }, [activateTab, isActive, isDragging]);
  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (rename.isEditing) return;
      // A key on a button inside the tab (close, chevron) is that button's.
      if (event.target !== event.currentTarget) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      activateTab();
    },
    [activateTab, rename.isEditing],
  );
  const cancelLongPress = useCallback(() => {
    if (longPressTimerRef.current === null) return;
    window.clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = null;
  }, []);
  const handleTouchStart = useCallback(
    (event: TouchEvent<HTMLDivElement>) => {
      cancelLongPress();
      if (event.touches.length !== 1) return;
      const touch = event.touches[0];
      longPressTimerRef.current = window.setTimeout(() => {
        longPressTimerRef.current = null;
        tabRef.current?.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: touch.clientX,
            clientY: touch.clientY,
          }),
        );
      }, LONG_PRESS_CONTEXT_MENU_MS);
    },
    [cancelLongPress],
  );
  const setTaskPinned = useCallback(
    (pinned: boolean, reading: TaskPinnedState | null) => {
      if (tab.kind !== "epic") return;
      onSetTaskPinned(tab.epicId, pinned, displayName, reading);
    },
    [displayName, onSetTaskPinned, tab],
  );
  const close = useCallback(() => onClose(displayTab), [displayTab, onClose]);
  // Middle-click closes, as it does on a tile's tab, through the same flow as
  // the close button and the menu's Close Tab.
  const handleAuxClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (event.button !== 1 || rename.isEditing) return;
      event.preventDefault();
      if (canClose) close();
    },
    [canClose, close, rename.isEditing],
  );

  const leaderBadge: StripTabLeaderBadge | null =
    modifier === null
      ? null
      : {
          modifier,
          index,
          hint: leaderHint(
            leaderDigitFor(index),
            modifier,
            "to switch to",
            displayName,
          ),
        };
  return {
    rootRef,
    rootProps: {
      role: "tab",
      tabIndex: 0,
      "aria-selected": isActive,
      "data-testid": `tab-${tab.kind}-${tab.id}`,
      "data-header-tab-key": tabRefKey(tab),
      "data-tab-kind": tab.kind,
      "data-tab-index": index,
      onClick: activateTab,
      onKeyDown: handleKeyDown,
      onAuxClick: handleAuxClick,
      onTouchStart: handleTouchStart,
      onTouchMove: cancelLongPress,
      onTouchEnd: cancelLongPress,
      onTouchCancel: cancelLongPress,
    },
    dragListeners: listeners,
    isDragging,
    publishTileCounts,
    appearance,
    indicatorState,
    displayName,
    displayTab,
    canClose,
    canEditTitle,
    titleBusy,
    rename,
    leaderBadge,
    close,
    setTaskPinned,
  };
}

interface UseHeaderTabDndReturn {
  readonly ref: (element: HTMLElement | null) => void;
  readonly listeners: DraggableSyntheticListeners;
  readonly isDragging: boolean;
}

function useHeaderTabDnd(
  tabKind: HeaderTabKind,
  tabId: string,
  config: HeaderTabDndConfig | null,
  ghost: HeaderTabDragGhostSource,
): UseHeaderTabDndReturn {
  const dragData = useMemo<
    HeaderTabDragData & { readonly ghost: HeaderTabDragGhostSource }
  >(
    () => ({
      kind: HEADER_TAB_DND_TYPE,
      stripItemId: config?.stripItemId ?? `member:${tabKind}:${tabId}`,
      tabKind,
      tabId,
      index: config?.index ?? 0,
      // Render-ready enrichment for the drag ghost - read once, right here,
      // where the strip already holds it resolved. `root-dnd-provider.tsx`
      // reads it back via `readHeaderTabDragGhost` at drag start, so the
      // overlay never re-derives it with a host RPC / notifications query.
      ghost,
    }),
    [config, tabId, tabKind, ghost],
  );
  // A `tab:` strip item is already unique per tab, so it keys on the tab id
  // alone. A split member shares its tab id with nothing but must stay distinct
  // per half, so it keys on `<splitId>:<tabId>`; an unconfigured (undraggable)
  // item falls back to the same shape under `member`.
  const stripItemId = config?.stripItemId ?? "member";
  const dragKey = stripItemId.startsWith("tab:")
    ? tabId
    : `${stripItemId}:${tabId}`;
  const dragDisabled = useDragSourceDisabled();
  const {
    listeners,
    setNodeRef: dragRef,
    isDragging,
  } = useDraggable({
    id: getHeaderTabDragId(tabKind, dragKey),
    data: dragData,
    disabled: config === null || dragDisabled,
  });
  const dropData = useMemo<HeaderTabSlotDropData>(
    () => ({
      kind: HEADER_TAB_SLOT_DND_TYPE,
      index: config?.index ?? 0,
      isTrailing: false,
    }),
    [config],
  );
  const { setNodeRef: dropRef } = useDroppable({
    id: getHeaderTabSlotDropId(
      tabKind,
      `${config?.stripItemId ?? "member"}:${tabId}`,
    ),
    data: dropData,
    // The source stays mounted as a full-width layout placeholder while the
    // overlay follows the pointer. It must not remain a collision target: once
    // provisional order moves that placeholder under the pointer it would
    // steal `over` from the neighbour whose center actually opened the slot.
    disabled: config === null || !config.isDropSlot || isDragging,
  });
  const ref = useMemo(
    () => mergeRefs<HTMLElement>(dragRef, dropRef),
    [dragRef, dropRef],
  );
  return { ref, listeners, isDragging };
}
