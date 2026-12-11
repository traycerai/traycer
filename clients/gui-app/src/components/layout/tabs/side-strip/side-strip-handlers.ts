import { useCallback, useMemo, type KeyboardEvent } from "react";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { VERTICAL_STRIP_AXIS } from "@/components/epic-canvas/dnd/strip-axis";
import { listNavigationKey } from "@/lib/keybindings/list-navigation-key";
import {
  flattenStripItemRefs,
  tabItemId,
  tabRefKey,
} from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabSplitCommandId } from "@/stores/tabs/tab-split-commands";
import type { HeaderTab } from "@/stores/tabs/types";
import {
  armHeaderStripCommitHandoff,
  seedHeaderStripItemFrom,
} from "../header-strip-commit-handoff";
import type { TabStripController } from "../tab-strip-controller";
import type { SideStripHandlers } from "./side-strip-item-input";
import { stripArrowTarget } from "./strip-arrow-keys";

/**
 * An arrow key on a tab moves focus to the next tab it names (Up and Down
 * through the list, Left and Right between a pair's halves); it activates
 * nothing. A key on something inside a tab (its rename input, its close) is
 * that control's, and a keyboard drag owns the arrows while it lasts.
 */
export function moveFocusByArrow(event: KeyboardEvent<HTMLDivElement>): void {
  const { target } = event;
  if (!(target instanceof HTMLElement)) return;
  if (target.getAttribute("role") !== "tab") return;
  if (useEpicDndStore.getState().activeHeaderTab !== null) return;
  const next = stripArrowTarget(
    event.currentTarget,
    target,
    listNavigationKey(event),
  );
  if (next === null) return;
  event.preventDefault();
  next.focus();
}

/**
 * Before a split command on `tab`'s pair, let the strip's row motion carry
 * what it changes: a row that takes the pair's place (a separated half, the
 * partner of a closed one) starts where the pair is drawn, so separating opens
 * the pair into its rows, and the rows after it move with the commit's
 * re-base. Reduced motion settles at once, as the displacement does.
 */
function prepareSplitMotion(tab: HeaderTab): void {
  const pair = useTabsStore
    .getState()
    .items.find(
      (item) =>
        item.kind === "split" &&
        flattenStripItemRefs(item).some(
          (ref) => tabRefKey(ref) === tabRefKey(tab),
        ),
    );
  if (pair === undefined) return;
  armHeaderStripCommitHandoff();
  for (const ref of flattenStripItemRefs(pair)) {
    seedHeaderStripItemFrom(tabItemId(ref), pair.id, VERTICAL_STRIP_AXIS);
  }
}

/** The controller's handler fields, held stable across unrelated renders. */
export function useSideStripHandlers(
  controller: TabStripController,
): SideStripHandlers {
  const {
    onClose,
    onCloseOtherTabs,
    canCloseOtherTabs,
    onDuplicateTab,
    onOpenInNewWindow,
    canOpenInNewWindow,
    onSplitCommand,
    taskPinnedStates,
    pendingSetPinnedEpicIds,
    onSetTaskPinned,
    onTaskPinMenuOpen,
  } = controller;
  // Its own callback: made inside the object below, it would change with the
  // pin batch and hand every row new props.
  const splitWithMotion = useCallback(
    (id: TabSplitCommandId, tab: HeaderTab) => {
      prepareSplitMotion(tab);
      onSplitCommand(id, tab);
    },
    [onSplitCommand],
  );
  return useMemo(
    () => ({
      onClose,
      onCloseOtherTabs,
      canCloseOtherTabs,
      onDuplicateTab,
      onOpenInNewWindow,
      canOpenInNewWindow,
      onSplitCommand: splitWithMotion,
      taskPinnedStates,
      pendingSetPinnedEpicIds,
      onSetTaskPinned,
      onTaskPinMenuOpen,
    }),
    [
      onClose,
      onCloseOtherTabs,
      canCloseOtherTabs,
      onDuplicateTab,
      onOpenInNewWindow,
      canOpenInNewWindow,
      splitWithMotion,
      taskPinnedStates,
      pendingSetPinnedEpicIds,
      onSetTaskPinned,
      onTaskPinMenuOpen,
    ],
  );
}
