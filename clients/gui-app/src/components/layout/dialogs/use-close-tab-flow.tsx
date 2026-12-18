import { fixedSystemTabItemId } from "@/stores/tabs/fixed-system-tabs";
import { batchHeaderTabRecovery } from "@/lib/tab-recovery/history";
import { useCallback, useMemo, type ReactNode } from "react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { toast } from "sonner";
import { navigateToTabIntent } from "@/lib/tab-navigation";
import { readTabStripLayout } from "@/stores/tabs/store";
import {
  findStripItemForRef,
  flattenLayoutRefs,
  flattenStripItemRefs,
  tabRefKey,
  type PersistedTabStripLayout,
} from "@/stores/tabs/layout";
import { getHeaderTabs } from "@/stores/tabs/use-header-tabs";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { inVisualOrder } from "@/stores/tabs/tab-visual-order-store";
import { isTabCloseLocked } from "@/stores/tabs/tab-structural-lock";
import {
  tabMatchesPath,
  tabResolveIntent,
  tabRequiresCloseConfirm,
} from "@/stores/tabs/registry";
import type { HeaderTab, TabRef } from "@/stores/tabs/types";
import { useTabCloseCommand } from "@/components/layout/tabs/use-tab-close-command";
import { useNeighborTabPicker } from "@/components/layout/tabs/use-neighbor-tab-picker";
import { useUnsyncedCloseDialog } from "@/components/layout/dialogs/use-unsynced-close-dialog";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { useWindowsBridge } from "@/providers/windows-bridge-context";
import { discardEpicDeviceCopyOnClose } from "@/lib/registries/epic-session-registry";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { closeTabUnpinningLast, isPinnedTab } from "./pinned-tab-close";

export interface CloseTabFlow {
  readonly requestCloseTab: (tab: HeaderTab) => void;
  readonly closeOtherTabs: (tab: HeaderTab) => void;
  readonly closeActiveTab: () => void;
  readonly unsyncedDialog: ReactNode;
}

export function useCloseTabFlow(): CloseTabFlow {
  const navigate = useNavigate();
  const closeTab = useTabCloseCommand();
  const closeTabsInBulk = useCloseTabsInBulk();
  const picker = useNeighborTabPicker();
  const dialog = useUnsyncedCloseDialog();
  const windowsBridge = useWindowsBridge();
  // The active route is read when a close runs, not subscribed to: a reactive
  // pathname rebuilt `closeActiveTab`, and with it this flow, on every
  // navigation (see `useNeighborTabPicker`).
  const router = useRouter();

  const finalizeCloseTab = useCallback(
    (tab: HeaderTab) => {
      if (windowsBridge !== null && isOnlyBlankStartPage(tab)) {
        void windowsBridge.requestClose(windowsBridge.windowId);
        return;
      }
      const captured = picker.capture(tab);
      closeTabUnpinningLast(tab, closeTab);
      if (tab.kind === "epic") {
        Analytics.getInstance().track(AnalyticsEvent.TabClosed, {
          target: "task",
        });
      }
      picker.navigateToCaptured(captured);
    },
    [closeTab, picker, windowsBridge],
  );

  const requestCloseTab = useCallback(
    (tab: HeaderTab) => {
      // Read before the prompt, because the prompt is what turns a dirty tab
      // into a confirmed one.
      const confirmed = tabRequiresCloseConfirm(tab)
        ? new Set([tabRefKey(tab)])
        : new Set<string>();
      const finalize = () => {
        if (splitByUnsyncedEdits([tab], confirmed).held.length > 0) {
          warnAboutHeldTabs([tab]);
          return;
        }
        discardConfirmedDeviceCopy(tab, confirmed);
        finalizeCloseTab(tab);
      };
      if (dialog.promptOrConfirm(tab, finalize)) return;
      finalize();
    },
    [dialog, finalizeCloseTab],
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
      unsyncedDialog: dialog.dialog,
    }),
    [closeActiveTab, closeOtherTabs, dialog.dialog, requestCloseTab],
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
 * item and stays. A tab that cannot close is left out, so the menu item is disabled when nothing
 * after the target can close; the pinned Tracy entry is one of those, and so
 * is a pinned task's tab, which a bulk close leaves open.
 */
export function tabsDrawnAfter(
  target: TabRef,
  layout: PersistedTabStripLayout,
): ReadonlyArray<HeaderTab> {
  const targetItem = findStripItemForRef(layout, target);
  if (targetItem === null) return [];
  const ownItem = new Set(flattenStripItemRefs(targetItem).map(tabRefKey));
  // The fixed Settings and History rows are drawn above every task, never
  // below one.
  const drawn = inVisualOrder(getHeaderTabs()).filter(
    (tab) =>
      (tab.kind !== "settings" && tab.kind !== "history") ||
      fixedSystemTabItemId(layout, tab.kind) === null,
  );
  const lastOwnIndex = drawn.findLastIndex((tab) =>
    ownItem.has(tabRefKey(tab)),
  );
  if (lastOwnIndex < 0) return [];
  return drawn
    .slice(lastOwnIndex + 1)
    .filter((tab) => !isTabCloseLocked(tab) && !isPinnedTab(tab));
}

/**
 * The close behind every multi-tab menu gesture. Nothing in it is prompted:
 * a tab holding unsynced edits is kept open and named in a toast instead,
 * and a close-locked tab or a pinned task's tab is left out entirely, so it
 * is never counted or navigated away from. `layout` is the strip as it stood at the gesture, which
 * Reopen Closed Tab restores from. `afterClose` receives the tabs that
 * actually closed.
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
      // Nothing here is ever prompted, so nothing here is ever confirmed.
      const { closing, held } = splitByUnsyncedEdits(
        candidates.filter((tab) => !isTabCloseLocked(tab) && !isPinnedTab(tab)),
        new Set<string>(),
      );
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
      warnAboutHeldTabs(held);
      afterClose(closing);
    },
    [closeTab],
  );
}

/**
 * A task tab whose close the person confirmed over its unsaved words: those
 * words leave the device too. Every other close keeps them for the next open.
 */
function discardConfirmedDeviceCopy(
  tab: HeaderTab,
  confirmed: ReadonlySet<string>,
): void {
  if (tab.kind !== "epic" || !confirmed.has(tabRefKey(tab))) return;
  discardEpicDeviceCopyOnClose(tab.epicId, tab.id);
}

/**
 * Splits a close into the tabs it may take and the tabs their own unsynced
 * edits hold back.
 *
 * `confirmed` is the tabs that were already dirty when the gesture began and
 * whose discard the user then confirmed. They are never held: refusing those
 * would overrule the answer they just gave. A tab that was CLEAN at the
 * gesture was never asked about, so edits it gains later belong to no
 * answer at all.
 */
function splitByUnsyncedEdits(
  tabs: readonly HeaderTab[],
  confirmed: ReadonlySet<string>,
): { readonly closing: HeaderTab[]; readonly held: HeaderTab[] } {
  const closing: HeaderTab[] = [];
  const held: HeaderTab[] = [];
  for (const tab of tabs) {
    if (confirmed.has(tabRefKey(tab)) || !tabRequiresCloseConfirm(tab))
      closing.push(tab);
    else held.push(tab);
  }
  return { closing, held };
}

/** What the user is told about tabs kept open. */
function warnAboutHeldTabs(held: readonly HeaderTab[]): void {
  if (held.length === 0) return;
  const detail =
    held.length === 1 ? `"${held[0]?.name ?? ""}"` : `${held.length} tabs`;
  toast.warning(`Kept ${detail} open with unsynced edits`, {
    description: "Close those tabs individually to discard their edits.",
  });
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
