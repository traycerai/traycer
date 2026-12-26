import { useTabStripPlacement } from "@/components/layout/tabs/use-tab-strip-placement";
import { SIDE_STRIP_RAIL_WIDTH_PX } from "@/components/layout/tabs/side-strip/side-strip-tokens";
import { sideTabStripEdge } from "@/lib/layout/layout-arrangement";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { useEffect, useSyncExternalStore } from "react";
import { useRouterState } from "@tanstack/react-router";
import { useWindowsBridge } from "@/providers/windows-bridge-context";
import { useSavedTabsKnown } from "@/providers/use-saved-tabs-known";
import {
  desktopLandingAdmission,
  subscribeDesktopLandingAdmission,
} from "@/stores/tabs/desktop-landing-admission";
import {
  agreedDesktopLandingAdmission,
  desktopRestoredRouteWaiting,
} from "@/stores/tabs/desktop-tabs-persistence";
import { readActiveEpicTabIdFromPath } from "@/lib/routes";
import { useUsesModalTaskPanel } from "@/stores/tabs/tab-split-mode";
import { useArrangementValue } from "@/lib/layout-overrides";
import {
  useMainPanelCollapsed,
  useSidebarWidthPx,
} from "@/stores/epics/left-panel-store";
import type { DesktopWindowsBridge } from "@/lib/windows/types";

export function LaunchPanelReporter() {
  const bridge = useWindowsBridge();
  return bridge?.reportLaunchPanel ? (
    <ReportPanel report={bridge.reportLaunchPanel} />
  ) : null;
}

function ReportPanel({
  report,
}: {
  readonly report: NonNullable<DesktopWindowsBridge["reportLaunchPanel"]>;
}) {
  const known = useSavedTabsKnown();
  const { applied } = useSyncExternalStore(
    subscribeDesktopLandingAdmission,
    desktopLandingAdmission,
    desktopLandingAdmission,
  );
  const path = useRouterState({
    select: (state) =>
      state.status === "idle" ? state.location.pathname : null,
  });
  const tabId = path && readActiveEpicTabIdFromPath(path);
  const modal = useUsesModalTaskPanel(tabId ?? "");
  const folded = useMainPanelCollapsed(tabId ?? "");
  const width = useSidebarWidthPx();
  const side = useArrangementValue("sidebarSide");
  const edge = sideTabStripEdge(useTabStripPlacement());
  const stripWidth = useSideTabStripStore((s) =>
    s.collapsed ? SIDE_STRIP_RAIL_WIDTH_PX : s.widthPx,
  );

  // The router can still show / for a commit after the route is consumed.
  // Only the committed size reaches the store, never an in-progress drag.
  useEffect(() => {
    if (
      !known ||
      applied === null ||
      !path ||
      path === "/" ||
      desktopRestoredRouteWaiting() ||
      agreedDesktopLandingAdmission(applied) !== applied
    )
      return;
    const strip = edge ? { side: edge, width: stripWidth } : null;
    void report(
      applied,
      tabId && !modal ? { width, side, folded, strip } : null,
    ).catch(() => {
      /* The next launch can use window center. */
    });
  }, [
    applied,
    known,
    path,
    tabId,
    modal,
    side,
    width,
    folded,
    edge,
    stripWidth,
    report,
  ]);
  return null;
}
