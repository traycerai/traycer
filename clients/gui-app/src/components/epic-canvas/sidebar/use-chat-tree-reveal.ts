import { useLayoutEffect } from "react";
import type { ChatTreeVirtualApi } from "@/components/epic-canvas/sidebar/chat-tree-virtual-context";
import type { ChatTreeRowModel } from "@/components/epic-canvas/sidebar/chat-tree-rows";
import { revealSidebarNode } from "@/components/epic-canvas/sidebar/epic-sidebar-tree-shared";
import type { LeftPanelId } from "@/lib/left-panel-ids";
import { useActiveLeftPanelId } from "@/stores/epics/left-panel-store";
import {
  clearSidebarNodeRevealRequest,
  useSidebarNodeRevealRequest,
} from "@/stores/epics/sidebar-node-reveal-store";

/**
 * Serves the tab's sidebar reveal request: scrolls the row into view, flashes
 * it and clears the request. The panel has already opened the row's ancestors.
 *
 * Only rendered rows are in the DOM. A row outside the window is scrolled to
 * first, and the next run, once the window has moved, finds it and reveals it
 * exactly as a rendered row is: `scrollIntoView` to the nearest edge, then the
 * flash. A row not in the rows yet (its ancestors still opening, its projection
 * on its way) leaves the request for a later run.
 *
 * A hidden tab has no layout to scroll. Even a pinned row waits for the tab
 * to show.
 */
export function useChatTreeReveal(
  api: ChatTreeVirtualApi,
  tabId: string,
  panelId: LeftPanelId,
): void {
  const request = useSidebarNodeRevealRequest(tabId);
  // Only the panel the reveal shows serves it: a panel being left may still
  // draw the row, and would take the request from the one on its way in.
  const inFront = useActiveLeftPanelId(tabId) === panelId;
  const {
    virtualizer,
    model,
    scrollElement,
    regionElement,
    indexOfNodeId,
    scrollToIndex,
    rangeVersion,
    measureVersion,
    attachmentVersion,
  } = api;
  const hasLayout = (virtualizer.scrollRect?.height ?? 0) > 0;
  useLayoutEffect(() => {
    if (
      request === null ||
      !inFront ||
      (request.destination !== undefined && request.destination !== panelId)
    )
      return;
    const region = regionElement();
    const scroller = scrollElement();
    if (
      region === null ||
      scroller === null ||
      scroller.clientHeight === 0 ||
      virtualizer.scrollElement !== scroller ||
      !hasLayout
    )
      return;
    if (!regionIsVisible(region)) return;
    // A re-presented tree can have old row sizes until its observer delivers.
    // Bring mounted measurements up to date before consuming the request.
    if (refreshMountedSizes(virtualizer)) return;
    const index = indexOfNodeId(request.nodeId, request.localChat);
    // A request for the task's own chat looks only inside that chat's row, so
    // another owner's row with the same id is never the one revealed.
    const scope = request.localChat ? rowElement(region, model, index) : region;
    if (
      scope !== null &&
      revealSidebarNode(scope, request.nodeId, request.nonce)
    ) {
      clearSidebarNodeRevealRequest(tabId, request.nonce);
      return;
    }
    if (index >= 0) scrollToIndex(index);
  }, [
    inFront,
    panelId,
    request,
    tabId,
    hasLayout,
    model,
    regionElement,
    scrollElement,
    indexOfNodeId,
    scrollToIndex,
    rangeVersion,
    measureVersion,
    attachmentVersion,
    virtualizer,
  ]);
}

function regionIsVisible(region: HTMLElement): boolean {
  return (
    typeof region.checkVisibility !== "function" || region.checkVisibility()
  );
}

function refreshMountedSizes(
  virtualizer: ChatTreeVirtualApi["virtualizer"],
): boolean {
  let resized = false;
  for (const shell of virtualizer.elementsCache.values()) {
    if (!shell.isConnected) continue;
    const index = virtualizer.indexFromElement(shell);
    const size = shell.offsetHeight;
    if (size > 0 && size !== virtualizer.measurementsCache[index]?.size) {
      virtualizer.resizeItem(index, size);
      resized = true;
    }
  }
  return resized;
}

/** The drawn element of the row at `index`, or null while it is not drawn. */
function rowElement(
  region: HTMLElement,
  model: ChatTreeRowModel,
  index: number,
): HTMLElement | null {
  if (index < 0) return null;
  const key = model.rows[index].key;
  return (
    Array.from(region.querySelectorAll<HTMLElement>("li[data-row-key]")).find(
      (element) => element.dataset.rowKey === key,
    ) ?? null
  );
}
