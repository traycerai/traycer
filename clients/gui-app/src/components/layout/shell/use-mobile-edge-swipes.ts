import { useEffect, useRef } from "react";
import { modalLayerCoversApp } from "@/components/layout/shell/shell-gestures";
import { useEdgeNavSwipe } from "@/components/layout/shell/use-edge-nav-swipe";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";
import { useMobileSwitcherStore } from "@/stores/epics/mobile-switcher-store";
import { isMobileApp } from "@/lib/mobile-app";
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
 * What an edge swipe opens in the installed app: the task sidebar or the menu
 * from the left edge, the focused task's own panel from the right. The closed
 * iPhone Duo has no menu button, so there the left swipe is the only way in.
 * The drawer and blocking layers claim the edges while the content is covered.
 */
export function useMobileEdgeSwipes(): void {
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
  // The open Duo's swipe does what its button does, whichever way it is held:
  // slid over the content, the sidebar would blur the chat and the buttons
  // beside the clock.
  const docks = useMobileSidebarButton() === "dock";
  const column = useStatusColumn();
  const swipeDocks = docks && (column === "open" || column === "open-upright");
  const setSidebarDocked = useSetMobileSidebarDocked();
  useEdgeNavSwipe({
    canStart: (direction) => {
      if (direction === "back") return !sidebarDocked;
      const focused = selectHostFocusedRef(useTabsStore.getState());
      return (
        focused?.kind === "epic" &&
        useMobileSwitcherStore.getState().swipeOpenByTabId[focused.id] !==
          undefined
      );
    },
    onDragStart: (direction) => {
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
      drawerDrag.current?.move(travelPx);
    },
    onDragEnd: (release) => {
      const drawer = drawerDrag.current;
      drawerDrag.current = null;
      drawer?.end(release);
    },
    onNavigate: (direction) => {
      if (direction === "forward") swipeTarget.current?.();
      else if (swipeDocks) setSidebarDocked(true);
      else useMobileNavStore.getState().setOpen(true);
    },
    edgesClaimed: () =>
      useMobileNavStore.getState().open || modalLayerCoversApp(),
  });
}
