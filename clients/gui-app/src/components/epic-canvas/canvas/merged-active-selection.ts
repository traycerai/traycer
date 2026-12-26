import { use, useLayoutEffect, useState } from "react";
import { ScopeContext } from "../first-chat-pending";
import type { EpicCanvasTileRef, TilePane } from "@/stores/epics/canvas/types";
import { resolveActivePaneTab } from "@/stores/epics/canvas/tile-tree";
export function resolveMergedActiveSelection(
  panes: ReadonlyArray<TilePane>,
  tabs: ReadonlyArray<EpicCanvasTileRef>,
  activePaneId: string | null,
  paneIdByInstanceId: ReadonlyMap<string, string>,
): { readonly pane: TilePane; readonly tab: EpicCanvasTileRef } | null {
  if (tabs.length === 0) return null;
  const tabsByInstanceId = new Map(tabs.map((tab) => [tab.instanceId, tab]));
  const activePane =
    activePaneId === null
      ? null
      : (panes.find((pane) => pane.id === activePaneId) ?? null);
  const ordered =
    activePane === null
      ? panes
      : [activePane, ...panes.filter((pane) => pane.id !== activePane.id)];
  for (const candidate of ordered) {
    const resolvedId = resolveActivePaneTab(
      candidate.activeTabId,
      candidate.tabInstanceIds,
    );
    if (resolvedId === null) continue;
    const resolvedTab = tabsByInstanceId.get(resolvedId);
    if (resolvedTab !== undefined) {
      return { pane: candidate, tab: resolvedTab };
    }
  }
  const fallbackTab = tabs[0];
  const fallbackPaneId = paneIdByInstanceId.get(fallbackTab.instanceId);
  const fallbackPane =
    panes.find((pane) => pane.id === fallbackPaneId) ?? panes[0];
  return { pane: fallbackPane, tab: fallbackTab };
}

export function useMergedActivePane(
  activePaneId: string | null,
  paneIds: ReadonlySet<string>,
  besideFixed: boolean,
): { readonly shownPaneId: string | null; readonly globallyActive: boolean } {
  const scope = use(ScopeContext);
  const [lastActivePaneId, setLastActivePaneId] = useState(
    () => scope?.selections.get("lastMerged") ?? activePaneId,
  );
  useLayoutEffect(() => {
    if (besideFixed) scope?.selections.set("lastMerged", lastActivePaneId);
  }, [scope, besideFixed, lastActivePaneId]);
  if (!besideFixed) return { shownPaneId: activePaneId, globallyActive: true };
  if (activePaneId === null || !paneIds.has(activePaneId)) {
    return { shownPaneId: lastActivePaneId, globallyActive: false };
  }
  if (lastActivePaneId !== activePaneId) setLastActivePaneId(activePaneId);
  return { shownPaneId: activePaneId, globallyActive: true };
}
