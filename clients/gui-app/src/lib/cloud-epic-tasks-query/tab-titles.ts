import type { ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { isRealEpicTitle } from "@/lib/display-title";
import {
  getOpenEpicRegistry,
  isEpicSessionLive,
} from "@/lib/registries/epic-session-registry";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicViewTab } from "@/stores/epics/canvas/types";

export function applyTabTitles(
  userId: string,
  titleFor: (tab: EpicViewTab) => string | undefined,
): void {
  if (signedInUserId(useAuthStore.getState()) !== userId) return;
  const canvas = useEpicCanvasStore.getState();
  for (const id of canvas.openTabOrder) {
    const tab = canvas.tabsById[id];
    if (tab === undefined) continue;
    const title = titleFor(tab)?.trim();
    if (title === undefined || title === tab.name || !isRealEpicTitle(title))
      continue;
    const handle = getOpenEpicRegistry().peek(tab.epicId);
    if (handle !== null && isEpicSessionLive(handle)) continue;
    canvas.renameTab(id, title);
  }
}

export function beginTabTitleRead(
  userId: string,
): (page: ListTasksResponse) => void {
  // Renaming replaces the tab record, so a late result cannot undo a rename.
  const { tabsById } = useEpicCanvasStore.getState();
  return (page) => {
    if (page.completeness?.cloudPage !== "settled") return;
    const titles = new Map<string, string>();
    for (const task of page.tasks) {
      if (task.preservation === "orphaned-local-edits") continue;
      const light = task.epic?.light;
      if (light) titles.set(light.id, light.title);
    }
    applyTabTitles(userId, (tab) =>
      tabsById[tab.tabId] === tab ? titles.get(tab.epicId) : undefined,
    );
  };
}
