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
  titles: ReadonlyMap<string, string>,
  atStart: WeakSet<EpicViewTab> | null,
): void {
  if (signedInUserId(useAuthStore.getState()) !== userId) return;
  const canvas = useEpicCanvasStore.getState();
  for (const id of canvas.openTabOrder) {
    const tab = canvas.tabsById[id];
    if (tab === undefined || (atStart !== null && !atStart.has(tab))) continue;
    const title = titles.get(tab.epicId)?.trim();
    if (title === undefined || title === tab.name || !isRealEpicTitle(title))
      continue;
    const handle = getOpenEpicRegistry().peek(tab.epicId);
    if (handle !== null && isEpicSessionLive(handle)) continue;
    canvas.renameTab(id, title);
  }
}

// Every rename (session, direct or list) replaces the immutable tab record.
// A read may only update records still unchanged since it started.
export function beginTabTitleRead(
  userId: string,
): (page: ListTasksResponse) => void {
  const { openTabOrder, tabsById } = useEpicCanvasStore.getState();
  const atStart = new WeakSet<EpicViewTab>();
  for (const id of openTabOrder) {
    const tab = tabsById[id];
    if (tab !== undefined) atStart.add(tab);
  }
  return (page) => {
    const titles = new Map<string, string>();
    for (const task of page.tasks) {
      const light = task.epic?.light;
      if (light) titles.set(light.id, light.title);
    }
    applyTabTitles(userId, titles, atStart);
  };
}
