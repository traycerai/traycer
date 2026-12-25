import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  useActiveHeaderTab,
  useHeaderStripDropIndex,
  useHeaderStripOffsets,
} from "@/components/epic-canvas/dnd/dnd-store";
import { useTabOpenInNewWindowFlow } from "@/components/layout/tabs/use-tab-open-in-new-window";
import { UnsyncedEpicMoveDialog } from "@/components/layout/dialogs/unsynced-epic-move-dialog";
import {
  useCloseTabFlow,
  type CloseTabFlow,
} from "@/components/layout/dialogs/use-close-tab-flow";
import {
  useAnySystemOverlayActive,
  useSystemTabModalActions,
} from "@/stores/tabs/use-system-tab-modal";
import {
  getHeaderTabs,
  useHeaderStripItemIds,
} from "@/stores/tabs/use-header-tabs";
import { useTabsStore } from "@/stores/tabs/store";
import { useHostClient } from "@/lib/host";
import { readServingTierHostId } from "@/lib/host/app-serving-decision";
import { getEpicSessionHostId } from "@/lib/registries/epic-session-registry";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { tabDuplicate, tabResolveIntent } from "@/stores/tabs/registry";
import type { HeaderTab, TabRef } from "@/stores/tabs/types";
import type { StripItem } from "@/stores/tabs/layout";
import { startNewTask } from "@/components/task-bots/new-conversation-actions";
import { registerDynamicActionHandler } from "@/lib/keybindings/dispatch";
import {
  activatePreparedPairTabIntent,
  homeTabIntent,
  navigateToTabIntent,
} from "@/lib/tab-navigation";
import {
  useHeaderTabIndicators,
  type HeaderTabIndicators,
} from "./header-tab-presentation";
import { useHomeTabDrawn } from "./use-home-tab-drawn";
import { useTracyStrip, type TracyEntry } from "./use-tracy-entry";
import {
  executeTabSplitCommand,
  preparePairTabsCommand,
  resolveTabSplitCommandAvailability,
  type TabSplitCommandAvailability,
  type TabSplitCommandId,
} from "@/stores/tabs/tab-split-commands";
import {
  epicPinDispatchAdmitted,
  useEpicSetPinned,
  usePendingSetPinnedEpicIds,
} from "@/hooks/epic/use-epic-set-pinned-mutation";
import {
  useEpicTaskPinnedStates,
  useRetryUnansweredTaskPinReading,
  type TaskPinnedState,
} from "@/hooks/epic/use-epic-task-pinned-states-query";

export type TaskPinDispatch = (
  epicId: string,
  pinned: boolean,
  displayName: string,
  addressedReading: TaskPinnedState | null,
) => void;

/**
 * Everything a tab strip does that is not layout: the projection it draws,
 * the per-tab handlers, the pin dispatch, the `tab.split.*` and `epic.close`
 * keybindings and the dialogs those flows raise. Exactly one presentation
 * mounts over it at a time, so each registration stays single. DOM ownership
 * (the scroller, the trailing drop slot, overflow measurement, wheel and
 * reveal) belongs to the presentation.
 */
export interface TabStripController {
  readonly headerItemIds: ReadonlyArray<string>;
  readonly layoutItems: ReadonlyArray<StripItem>;
  /** The open tabs the strip's rows draw: every one but Tracy's own. */
  readonly tabs: ReadonlyArray<HeaderTab>;
  readonly activeItemId: string | null;
  /** Tracy's fixed row, or `null` while it is not drawn. */
  readonly tracy: TracyEntry | null;
  /** The strip items Tracy's row draws, which the strip's rows leave out. */
  readonly tracyItemIds: ReadonlySet<string>;
  readonly homeTabDrawn: boolean;
  readonly homeIsActive: boolean;
  /** No fixed row, no tabs, on the landing route: the strip has nothing to draw. */
  readonly isEmptyLanding: boolean;
  readonly dropIndicatorIndex: number | null;
  /** The strip item being dragged, which the drop's line is placed around. */
  readonly dragSourceItemId: string | null;
  readonly offsets: ReadonlyMap<string, number>;
  readonly indicators: HeaderTabIndicators;
  readonly onClose: (tab: HeaderTab) => void;
  readonly onCloseOtherTabs: (tab: HeaderTab) => void;
  readonly canCloseOtherTabs: boolean;
  readonly onDuplicateTab: (tab: HeaderTab) => void;
  readonly onOpenInNewWindow: (tab: HeaderTab) => void;
  readonly canOpenInNewWindow: boolean;
  readonly onSplitCommand: (id: TabSplitCommandId, tab: HeaderTab) => void;
  readonly taskPinnedStates: ReadonlyMap<string, TaskPinnedState>;
  readonly pendingSetPinnedEpicIds: ReadonlySet<string>;
  readonly onTaskPinMenuOpen: (epicId: string) => void;
  readonly onSetTaskPinned: TaskPinDispatch;
  readonly onNewTab: () => void;
  readonly onHomeTab: () => void;
  /** Returned for the presentation to render, never rendered by the hook. */
  readonly dialogs: ReactNode;
}

export function useTabStripController(): TabStripController {
  const navigate = useNavigate();
  const headerItemIds = useHeaderStripItemIds();
  const layoutItems = useTabsStore((state) => state.items);
  const { entry: tracy, itemIds: tracyItemIds, tabs } = useTracyStrip();
  const activeItemId = useTabsStore((state) => state.activeItemId);
  const openInNewWindowFlow = useTabOpenInNewWindowFlow();
  const closeTabFlow = useCloseTabFlow();
  const homeTabDrawn = useHomeTabDrawn();
  // `activeItemId === null` over a populated strip means Home holds the
  // selection; over an empty one it means the same thing, since Home is the
  // only surface left to hold it.
  const homeIsActive = homeTabDrawn && activeItemId === null;
  const activePathname = useRouterState({
    select: (s) => s.location.pathname,
  });
  // Single insertion index covering header-tab reorder AND canvas tear-off
  // hovers - both flow through the root DndContext into the drag store.
  const dropIndicatorIndex = useHeaderStripDropIndex();
  const dragSourceItemId = useActiveHeaderTab()?.stripItemId ?? null;
  // Explicit per-item displacement resolved by the drag model - the same
  // mechanism the tile strip uses. No provisional CSS `order`, no layout
  // projection, so no projection can be stranded mid-flight.
  const offsets = useHeaderStripOffsets();
  const indicators = useHeaderTabIndicators(tabs);
  const taskPinnedStates = useEpicTaskPinnedStates(indicators.epicIds);
  const onTaskPinMenuOpen = useRetryUnansweredTaskPinReading(
    indicators.epicIds,
  );
  const pendingSetPinnedEpicIds = usePendingSetPinnedEpicIds();
  const onSetTaskPinned = useTaskPinDispatch(taskPinnedStates);

  const onNewTab = useCallback(() => {
    startNewTask({ replace: false });
  }, []);

  const onHomeTab = useCallback(() => {
    navigateToTabIntent(navigate, homeTabIntent(), undefined);
  }, [navigate]);

  const onDuplicateTab = useCallback(
    (tab: HeaderTab) => {
      const intent = tabDuplicate(tab);
      if (intent === null) return;
      navigateToTabIntent(navigate, intent, undefined);
    },
    [navigate],
  );

  const onSplitCommand = useCallback(
    (id: TabSplitCommandId, tab: HeaderTab): void => {
      const ref: TabRef = { kind: tab.kind, id: tab.id };
      const availability = resolveTabSplitCommandAvailability(ref);
      if (id === "close-left" || id === "close-right") {
        requestCloseSplitNeighbour(
          id,
          availability,
          closeTabFlow.requestCloseTab,
        );
        return;
      }
      if (id === "pair") {
        const prepared = preparePairTabsCommand(ref);
        if (prepared === null) return;
        activatePreparedPairTabIntent(
          navigate,
          prepared.command,
          tabResolveIntent(tab),
          undefined,
        );
        return;
      }
      executeTabSplitCommand(id, ref);
    },
    [closeTabFlow, navigate],
  );

  useTabStripCommands(closeTabFlow);

  return {
    headerItemIds,
    layoutItems,
    tabs,
    activeItemId,
    tracy,
    tracyItemIds,
    homeTabDrawn,
    homeIsActive,
    // Home and Tracy are fixed tabs, so with either drawn there is always
    // something to render: the one control that opens it must not disappear
    // exactly when no tab is open.
    isEmptyLanding:
      !homeTabDrawn &&
      tracy === null &&
      tabs.length === 0 &&
      activePathname === "/",
    dropIndicatorIndex,
    dragSourceItemId,
    offsets,
    indicators,
    onClose: closeTabFlow.requestCloseTab,
    onCloseOtherTabs: closeTabFlow.closeOtherTabs,
    canCloseOtherTabs: headerItemIds.length > 1,
    onDuplicateTab,
    onOpenInNewWindow: openInNewWindowFlow.requestOpen,
    canOpenInNewWindow: openInNewWindowFlow.isAvailable,
    onSplitCommand,
    taskPinnedStates,
    pendingSetPinnedEpicIds,
    onSetTaskPinned,
    onTaskPinMenuOpen,
    onNewTab,
    onHomeTab,
    dialogs: <UnsyncedEpicMoveDialog flow={openInNewWindowFlow.epicFlow} />,
  };
}

/**
 * The strip's keybindings that act on the active tab: `tab.split.*`, and
 * `epic.close` through the close flow. The controller registers them for whichever strip is
 * drawn; where none is (the phone held upright), the shell registers them
 * alone. Exactly one owner is mounted at a time.
 */
export function useTabStripCommands(closeTabFlow: CloseTabFlow): void {
  const { close: closeModal } = useSystemTabModalActions();
  const modalActive = useAnySystemOverlayActive();
  const executeActiveSplitCommand = useCallback(
    (id: TabSplitCommandId): void => {
      if (id === "close-left" || id === "close-right") {
        requestCloseSplitNeighbour(
          id,
          resolveTabSplitCommandAvailability(null),
          closeTabFlow.requestCloseTab,
        );
        return;
      }
      executeTabSplitCommand(id, null);
    },
    [closeTabFlow],
  );

  useEffect(() => {
    const unregisterAdd = registerDynamicActionHandler("tab.split.add", () => {
      executeActiveSplitCommand("add");
    });
    const unregisterSwap = registerDynamicActionHandler(
      "tab.split.swap",
      () => {
        executeActiveSplitCommand("swap");
      },
    );
    const unregisterSeparate = registerDynamicActionHandler(
      "tab.split.separate",
      () => {
        executeActiveSplitCommand("separate");
      },
    );
    const unregisterCloseLeft = registerDynamicActionHandler(
      "tab.split.close-left",
      () => {
        executeActiveSplitCommand("close-left");
      },
    );
    const unregisterCloseRight = registerDynamicActionHandler(
      "tab.split.close-right",
      () => {
        executeActiveSplitCommand("close-right");
      },
    );
    return () => {
      unregisterAdd();
      unregisterSwap();
      unregisterSeparate();
      unregisterCloseLeft();
      unregisterCloseRight();
    };
  }, [executeActiveSplitCommand]);

  // `epic.close` (default ⇧⌘W) closes the active tab whatever its kind -
  // epic, draft, history or settings - through the close flow. The
  // system-tab modal takes precedence: while it is open, the chord closes
  // the modal first instead of the tab under it.
  const closeActiveStripTab = closeTabFlow.closeActiveTab;
  useEffect(() => {
    return registerDynamicActionHandler("epic.close", () => {
      if (modalActive) {
        closeModal();
        return;
      }
      closeActiveStripTab();
    });
  }, [closeActiveStripTab, closeModal, modalActive]);
}

/** The one pin dispatch site for the whole tab tree, Undo included. */
function useTaskPinDispatch(
  taskPinnedStates: ReadonlyMap<string, TaskPinnedState>,
): TaskPinDispatch {
  const { mutate: setEpicPinned } = useEpicSetPinned();
  const hostClient = useHostClient();
  // Read when a pin is dispatched, not closed over: the batch is rebuilt
  // whenever the strip's task list changes, and a dispatch that changed with
  // it would hand every tab new props.
  const taskPinnedStatesRef = useRef(taskPinnedStates);
  useLayoutEffect(() => {
    taskPinnedStatesRef.current = taskPinnedStates;
  }, [taskPinnedStates]);
  return useCallback(
    (epicId, pinned, displayName, addressedReading) => {
      // The same reading the menu rendered its label and availability from -
      // NOT a second derivation, which is how a control and its dispatch come
      // to disagree. A local-homed epic on a `@1.1` host is served off that
      // host's disk and spends no cloud capability, so it is admissible with
      // no verdict; everything else still needs one.
      const poolConfigured = readProcessHostRpcTierPlan().pool !== null;
      const reading = resolveDispatchPinReading(
        poolConfigured,
        addressedReading,
        taskPinnedStatesRef.current.get(epicId),
      );
      const isLocalHome = reading?.home === "local";
      const poolHostId = poolConfigured
        ? resolvePoolTaskPinHostId(
            getEpicSessionHostId(epicId),
            addressedReading,
            hostClient.getActiveHostId(),
          )
        : null;
      if (poolConfigured && poolHostId === null) return;
      // Local-home pins must reach the owning computer. On another host,
      // epicHomeVerdict would fall through to a cloud write for a missing row.
      // When a pool is configured, a cloud pin follows this open task's session
      // (or the peer answering `epic.listPinned` for a restored/parked pinned
      // tab with no live session) so an unrelated serving computer cannot act
      // on its behalf.
      const hostId = isLocalHome ? reading.hostId : poolHostId;
      const variables = { epicId, pinned, isLocalHome, hostId };
      // Fail closed on the CAPABILITY, not just in the menu. The Undo action
      // below is a second entry into this dispatch that no menu gate can
      // reach: the toast outlives the click, so a verdict withdrawn - or a
      // host rolled back to `@1.0` - in between would let Undo spend a cloud
      // capability the session no longer holds. `epicPinDispatchAdmitted` is
      // the mutation's own gate, so this edge and `onMutate` cannot answer
      // differently; it re-reads both the verdict and the negotiation rather
      // than closing over either.
      if (!epicPinDispatchAdmitted(variables, hostClient.getActiveHostId())) {
        return;
      }
      setEpicPinned(variables, {
        onSuccess: () => {
          toast.success(pinConfirmationMessage(displayName, pinned), {
            action: {
              label: "Undo",
              onClick: () => {
                // `hostId` rides the closure exactly as `isLocalHome` does,
                // and that is what lets the pin host be per-dispatch at all:
                // this toast outlives the row's menu, so a host resolved from a
                // mounted row would be gone by now.
                const undo = { epicId, pinned: !pinned, isLocalHome, hostId };
                if (
                  !epicPinDispatchAdmitted(undo, hostClient.getActiveHostId())
                ) {
                  return;
                }
                setEpicPinned(undo);
              },
            },
          });
        },
      });
    },
    [hostClient, setEpicPinned],
  );
}

/** Routes a split's close-left / close-right through the tab close flow. */
function requestCloseSplitNeighbour(
  id: "close-left" | "close-right",
  availability: TabSplitCommandAvailability,
  requestCloseTab: (tab: HeaderTab) => void,
): void {
  const closeRef =
    id === "close-left" ? availability.closeLeft : availability.closeRight;
  if (closeRef === null) return;
  const closeTab = getHeaderTab(closeRef);
  if (closeTab !== null) requestCloseTab(closeTab);
}

function getHeaderTab(ref: TabRef): HeaderTab | null {
  return (
    getHeaderTabs().find((tab) => tab.kind === ref.kind && tab.id === ref.id) ??
    null
  );
}

function resolvePoolTaskPinHostId(
  sessionHostId: string | null,
  addressedReading: TaskPinnedState | null,
  callerHostId: string | null,
): string | null {
  if (addressedReading === null || addressedReading.hostId === null) {
    return null;
  }
  if (sessionHostId !== null) {
    return addressedReading.hostId === sessionHostId ? sessionHostId : null;
  }
  // Restored or parked pinned open tab with no live session: allow unpinning
  // through the peer currently answering `epic.listPinned`.
  if (!addressedReading.pinnedKnown || !addressedReading.pinned) {
    return null;
  }
  const pinnedPeerId = readServingTierHostId(
    "epic.listPinned",
    callerHostId,
    null,
    null,
  );
  return pinnedPeerId !== null && addressedReading.hostId === pinnedPeerId
    ? pinnedPeerId
    : null;
}

function resolveDispatchPinReading(
  poolConfigured: boolean,
  addressedReading: TaskPinnedState | null,
  cachedReading: TaskPinnedState | undefined,
): TaskPinnedState | null | undefined {
  if (poolConfigured) return addressedReading;
  if (cachedReading?.pinnedKnown === true) return cachedReading;
  return addressedReading ?? cachedReading;
}

function pinConfirmationMessage(displayName: string, pinned: boolean): string {
  return pinned ? `Pinned “${displayName}”` : `Unpinned “${displayName}”`;
}
