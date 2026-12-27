import { useCallback, useEffect, useRef, type ReactElement } from "react";
import { useRouter } from "@tanstack/react-router";
import { modalLayerCoversApp } from "@/components/layout/shell/shell-gestures";
import { SwipeNavTransitionLayers } from "@/components/layout/shell/swipe-nav-transition-layers";
import { useEdgeNavSwipe } from "@/components/layout/shell/use-edge-nav-swipe";
import type { EdgeNavDirection } from "@/components/layout/shell/use-edge-nav-swipe";
import { useSwipeNavTransition } from "@/components/layout/shell/use-swipe-nav-transition";
import {
  goBack,
  goForward,
  historyStepWaits,
  resolveEligibleHistoryTarget,
} from "@/lib/commands/actions";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";
import { useMobileSwitcherStore } from "@/stores/epics/mobile-switcher-store";
import { isMobileApp } from "@/lib/mobile-app";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  readNavDrawerOpenDrag,
  type NavDrawerOpenDrag,
} from "@/components/layout/shell/nav-drawer-open-drag";
import {
  useMobileSidebarButton,
  useMobileStripForm,
  useSetMobileSidebarDocked,
} from "@/components/layout/tabs/mobile-strip-form-context";
import { useStatusColumn } from "@/lib/layout/status-column";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";

/**
 * Route edge swipes to panels or to the shared history actions. Transition
 * layers stay in the shell so their frozen screens overlay the live surface.
 * The drawer and blocking layers claim the edges while the content is covered.
 */
export function useMobileHistorySwipes(): ReactElement | null {
  const router = useRouter();
  // Capture before a pointer on the other split pane can change engagement.
  const swipeTarget = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    if (!isMobileApp()) return;
    const captureTarget = () => {
      const focused = selectHostFocusedRef(useTabsStore.getState());
      swipeTarget.current =
        focused?.kind === "epic"
          ? useMobileSwitcherStore.getState().swipeOpenByTabId[focused.id]
          : undefined;
    };
    document.addEventListener("pointerdown", captureTarget, true);
    return () =>
      document.removeEventListener("pointerdown", captureTarget, true);
  }, []);
  // The drawer the running swipe is pulling out, held for that swipe alone.
  const drawerDrag = useRef<NavDrawerOpenDrag | null>(null);
  // Docked, the sidebar is already on screen and only its button moves it.
  const sidebarDocked = useMobileStripForm() === "expanded";
  // The open Duo's swipe does what its button does: slid over the content, the
  // sidebar would blur the rail's buttons beside it.
  const docks = useMobileSidebarButton() === "dock";
  const statusColumn = useStatusColumn();
  const swipeDocks = statusColumn && docks;
  const setSidebarDocked = useSetMobileSidebarDocked();
  const navigate = useCallback(
    (direction: EdgeNavDirection): void => {
      if (direction === "back") {
        goBack(router);
        return;
      }
      goForward(router);
    },
    [router],
  );
  // The same eligibility scan the navigation itself runs, asked ahead of it:
  // the screen shown travelling under the finger must be the screen the
  // committed step lands on, and only the action layer knows which one that
  // is. The transition receives the entry's stable KEY - the identity frozen
  // screens are filed under - not its index, which re-stamping can move. A
  // step that waits shows nothing travelling: the screen would arrive before
  // the step did.
  const resolveDestination = useCallback(
    (direction: EdgeNavDirection): string | null => {
      const step = direction === "back" ? -1 : 1;
      if (historyStepWaits(router, step)) return null;
      return resolveEligibleHistoryTarget(router, step)?.key ?? null;
    },
    [router],
  );
  const transition = useSwipeNavTransition(
    router,
    navigate,
    resolveDestination,
  );
  useEdgeNavSwipe({
    canStart: (direction) => {
      if (useSettingsStore.getState().mobileSwipeHistory)
        return transition.canStart(direction);
      if (direction === "back") return !sidebarDocked;
      const focused = selectHostFocusedRef(useTabsStore.getState());
      return (
        focused?.kind === "epic" &&
        useMobileSwitcherStore.getState().swipeOpenByTabId[focused.id] !==
          undefined
      );
    },
    onDragStart: (direction) => {
      if (useSettingsStore.getState().mobileSwipeHistory) {
        return transition.beginDrag(direction);
      }
      if (direction === "back") {
        if (swipeDocks) return "instant";
        drawerDrag.current = readNavDrawerOpenDrag();
        if (drawerDrag.current === null) return "instant";
        drawerDrag.current.begin();
        return "follow";
      }
      return swipeTarget.current === undefined ? "pass" : "instant";
    },
    onDragMove: (travelPx) => {
      if (drawerDrag.current === null) transition.updateDrag(travelPx);
      else drawerDrag.current.move(travelPx);
    },
    onDragEnd: (release) => {
      const drawer = drawerDrag.current;
      drawerDrag.current = null;
      if (drawer === null) transition.endDrag(release);
      else drawer.end(release);
    },
    onNavigate: (direction) => {
      if (useSettingsStore.getState().mobileSwipeHistory) {
        navigate(direction);
      } else if (direction === "back") {
        if (swipeDocks) setSidebarDocked(true);
        else useMobileNavStore.getState().setOpen(true);
      } else {
        swipeTarget.current?.();
      }
    },
    edgesClaimed: () =>
      useMobileNavStore.getState().open || modalLayerCoversApp(),
  });
  if (transition.view === null) return null;
  return (
    <SwipeNavTransitionLayers
      progress={transition.progress}
      view={transition.view}
    />
  );
}
