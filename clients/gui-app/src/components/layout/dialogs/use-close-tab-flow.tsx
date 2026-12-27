import { finishCanvasTyping } from "@/components/canvas-artifact/finish-canvas-typing";
import { useShallow } from "zustand/react/shallow";
import {
  readAssistantTaskId,
  useAssistantTaskId,
} from "@/hooks/epic/use-is-assistant-task";
import { mayCloseTaskTab } from "@/lib/canvas/may-close-tiles";
import { batchHeaderTabRecovery } from "@/lib/tab-recovery/history";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { navigateToTabIntent } from "@/lib/tab-navigation";
import {
  readTabStripLayout,
  selectTabStripLayout,
  useTabsStore,
} from "@/stores/tabs/store";
import {
  findStripItemForRef,
  flattenLayoutRefs,
  flattenStripItemRefs,
  tabRefKey,
  type PersistedTabStripLayout,
} from "@/stores/tabs/layout";
import { getHeaderTabs, useHeaderTabs } from "@/stores/tabs/use-header-tabs";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import {
  visualTabRows,
  useTabVisualOrderStore,
} from "@/stores/tabs/tab-visual-order-store";
import {
  isTabCloseLocked,
  subscribeTabStructuralLocks,
} from "@/stores/tabs/tab-structural-lock";
import { tabMatchesPath, tabResolveIntent } from "@/stores/tabs/registry";
import type { HeaderTab, TabRef } from "@/stores/tabs/types";
import { useTabCloseCommand } from "@/components/layout/tabs/use-tab-close-command";
import { useNeighborTabPicker } from "@/components/layout/tabs/use-neighbor-tab-picker";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { useWindowsBridge } from "@/providers/windows-bridge-context";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";

export interface CloseTabFlow {
  readonly requestCloseTab: (tab: HeaderTab) => void;
  readonly closeOtherTabs: (tab: HeaderTab) => void;
  readonly closeActiveTab: () => void;
}

export function useCloseTabFlow(): CloseTabFlow {
  const navigate = useNavigate();
  const closeTab = useTabCloseCommand();
  const closeTabsInBulk = useCloseTabsInBulk();
  const picker = useNeighborTabPicker();
  const windowsBridge = useWindowsBridge();
  // The active route is read when a close runs, not subscribed to: a reactive
  // pathname rebuilt `closeActiveTab`, and with it this flow, on every
  // navigation (see `useNeighborTabPicker`).
  const router = useRouter();

  const requestCloseTab = useCallback(
    (tab: HeaderTab) => {
      if (windowsBridge !== null && isOnlyBlankStartPage(tab)) {
        void windowsBridge.requestClose(windowsBridge.windowId);
        return;
      }
      finishCanvasTyping(document);
      if (isTabCloseLocked(tab) || !mayCloseHeaderTab(tab)) return;
      const captured = picker.capture(tab);
      closeTab(tab);
      if (tab.kind === "epic") {
        Analytics.getInstance().track(AnalyticsEvent.TabClosed, {
          target: "task",
        });
      }
      picker.navigateToCaptured(captured);
    },
    [closeTab, picker, windowsBridge],
  );

  const closeOtherTabs = useCallback(
    (target: HeaderTab) => {
      const layout = readTabStripLayout();
      const targetItem = findStripItemForRef(layout, {
        kind: target.kind,
        id: target.id,
      });
      if (targetItem === null) return;
      const preserved = new Set(
        flattenStripItemRefs(targetItem).map(tabRefKey),
      );
      const candidates = getHeaderTabs().filter(
        (other) => !preserved.has(tabRefKey(other)),
      );
      const pending = pendingDraftRefs(layout).filter(
        (ref) => !preserved.has(tabRefKey(ref)),
      );
      closeTabsInBulk(candidates, pending, layout, () => {
        navigateToTabIntent(navigate, tabResolveIntent(target), undefined);
      });
    },
    [closeTabsInBulk, navigate],
  );

  const closeActiveTab = useCallback(() => {
    // Deliberately keyed off the route, NOT `selectHostFocusedRef`. A split
    // only moves `routeBackingSide` onto the focused side when that side holds
    // a tab, so focusing the fillable half leaves the two diverged and the
    // focused ref reading `null` - which is exactly where `createEmptySplit`
    // starts ("Add tab to new split view" focuses the empty side). Gating on
    // the focused ref made Cmd+W silently do nothing there. Whenever the
    // focused side does hold a tab the two agree, so the route-backed tab is
    // the right target in both cases.
    const active = getHeaderTabs().find((t) =>
      tabMatchesPath(t, router.state.location.pathname),
    );
    if (active !== undefined) requestCloseTab(active);
  }, [requestCloseTab, router]);

  // Stable identity: consumers list the whole flow in `useCallback` /
  // `useEffect` deps. A fresh object literal per render gave every derived
  // handler a new identity, which defeated the memoized strip items and
  // re-registered the split action handlers on each render.
  return useMemo(
    () => ({
      requestCloseTab,
      closeOtherTabs,
      closeActiveTab,
    }),
    [closeActiveTab, closeOtherTabs, requestCloseTab],
  );
}

/**
 * The menu's "Close Tabs to the Right" (or "Below" on a side strip): closes
 * every tab drawn after the target, as one bulk close.
 */
export function useCloseTabsAfter(): (target: HeaderTab) => void {
  const navigate = useNavigate();
  const closeTabsInBulk = useCloseTabsInBulk();
  return useCallback(
    (target: HeaderTab) => {
      const layout = readTabStripLayout();
      const activeItem = layout.items.find(
        (item) => item.id === layout.activeItemId,
      );
      const activeKeys = new Set(
        activeItem === undefined
          ? []
          : flattenStripItemRefs(activeItem).map(tabRefKey),
      );
      closeTabsInBulk(tabsDrawnAfter(target, layout), [], layout, (closed) => {
        // The view stays where it is unless its own tab just closed; then it
        // lands on the tab the menu was opened on, as Close Other Tabs does.
        if (!closed.some((tab) => activeKeys.has(tabRefKey(tab)))) return;
        navigateToTabIntent(navigate, tabResolveIntent(target), undefined);
      });
    },
    [closeTabsInBulk, navigate],
  );
}

function pendingDraftRefs(layout: PersistedTabStripLayout): readonly TabRef[] {
  const { omittedDrafts } = useLandingDraftStore.getState();
  if (omittedDrafts.size === 0) return [];
  return flattenLayoutRefs(layout).filter(
    (ref) =>
      ref.kind === "draft" && omittedDrafts.get(ref.id)?.closed === false,
  );
}

/**
 * The tabs drawn after the target's strip item, in the order the person sees
 * them: the Activity view's sections when the side strip draws those, the
 * strip's own order otherwise. A split's other half belongs to the target's
 * item and stays.
 */
function followingRows(
  target: TabRef,
  layout: PersistedTabStripLayout,
  drawn: ReadonlyArray<HeaderTab>,
): ReadonlyArray<HeaderTab> {
  const targetItem = findStripItemForRef(layout, target);
  if (targetItem === null) return [];
  const ownItem = new Set(flattenStripItemRefs(targetItem).map(tabRefKey));
  const lastOwnIndex = drawn.findLastIndex((tab) =>
    ownItem.has(tabRefKey(tab)),
  );
  if (lastOwnIndex < 0) return [];
  return drawn.slice(lastOwnIndex + 1);
}

// The menu can reopen on the same tab while its exit animation is running.
export function useHasTabsAfter(target: TabRef): boolean {
  const layout = useTabsStore(useShallow(selectTabStripLayout));
  const keys = useTabVisualOrderStore((state) => state.keys);
  const { rows } = visualTabRows(
    useHeaderTabs(),
    layout,
    keys,
    useAssistantTaskId(),
  );
  const following = followingRows(target, layout, rows);
  return useSyncExternalStore(subscribeTabStructuralLocks, () =>
    following.some((tab) => !isTabCloseLocked(tab)),
  );
}

// Recheck the live order and locks when the command runs.
function tabsDrawnAfter(
  target: TabRef,
  layout: PersistedTabStripLayout,
): ReadonlyArray<HeaderTab> {
  const { rows } = visualTabRows(
    getHeaderTabs(),
    layout,
    useTabVisualOrderStore.getState().keys,
    readAssistantTaskId(),
  );
  return followingRows(target, layout, rows).filter(
    (tab) => !isTabCloseLocked(tab),
  );
}

/**
 * Keep structurally locked tabs in place. Reopen Closed Tab restores
 * the layout as it stood at the start of this gesture.
 */
function useCloseTabsInBulk(): (
  candidates: ReadonlyArray<HeaderTab>,
  pending: ReadonlyArray<TabRef>,
  layout: PersistedTabStripLayout,
  afterClose: (closed: ReadonlyArray<HeaderTab>) => void,
) => void {
  const closeTab = useTabCloseCommand();
  return useCallback(
    (candidates, pending, layout, afterClose) => {
      finishCanvasTyping(document);
      const closing = candidates.filter((tab) => !isTabCloseLocked(tab));
      if (!closing.every(mayCloseHeaderTab)) return;
      batchHeaderTabRecovery(() => {
        for (const other of closing) {
          closeTab(other);
          if (other.kind === "epic") {
            Analytics.getInstance().track(AnalyticsEvent.TabClosed, {
              target: "task",
            });
          }
        }
        for (const ref of pending)
          tabCommandCoordinator.closeRefAfterConfirmed(ref);
      }, layout);
      afterClose(closing);
    },
    [closeTab],
  );
}

function mayCloseHeaderTab(tab: HeaderTab): boolean {
  return tab.kind !== "epic" || mayCloseTaskTab(tab.id);
}

function isOnlyBlankStartPage(tab: HeaderTab): boolean {
  if (tab.kind !== "draft") return false;
  const tabs = getHeaderTabs();
  if (tabs.length !== 1 || tabs[0]?.kind !== "draft" || tabs[0].id !== tab.id) {
    return false;
  }
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((candidate) => candidate.id === tab.id);
  return draft !== undefined && isEmptyLandingDraftContent(draft.content);
}
