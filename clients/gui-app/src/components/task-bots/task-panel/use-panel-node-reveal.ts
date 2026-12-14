import { useLayoutEffect, useRef, type RefObject } from "react";
import { revealSidebarNode } from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import type { LeftPanelId } from "@/lib/left-panel-ids";
import { useActiveLeftPanelId } from "@/stores/epics/left-panel-store";
import {
  clearSidebarNodeRevealRequest,
  useSidebarNodeRevealRequest,
} from "@/stores/epics/sidebar-node-reveal-store";

/**
 * Scrolls to and flashes the row a tile's "Reveal in Sidebar" asked for, once
 * the list in the returned region draws it, while `panelId` is the tab's
 * active panel. A request the list has no row for stays pending for the list
 * that has one. `rows` is whatever the list
 * draws from, so a row that arrives later is still found.
 */
export function usePanelNodeReveal<T extends HTMLElement>(
  rows: unknown,
  panelId: LeftPanelId,
): RefObject<T | null> {
  const region = useRef<T>(null);
  const tabId = useEpicViewTabId();
  const request = useSidebarNodeRevealRequest(tabId ?? "");
  // Only the panel the reveal shows serves it: a panel being left may still
  // draw the row, and would take the request from the one on its way in.
  const inFront = useActiveLeftPanelId(tabId ?? "") === panelId;
  useLayoutEffect(() => {
    if (tabId === null || request === null || region.current === null) return;
    if (
      !inFront ||
      (request.destination !== undefined && request.destination !== panelId)
    )
      return;
    if (revealSidebarNode(region.current, request.nodeId, request.nonce)) {
      clearSidebarNodeRevealRequest(tabId, request.nonce);
    }
  }, [inFront, panelId, request, rows, tabId]);
  return region;
}
