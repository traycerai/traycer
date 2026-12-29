import type { ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { isRealEpicTitle } from "@/lib/display-title";
import {
  getOpenEpicRegistry,
  isEpicSessionLive,
} from "@/lib/registries/epic-session-registry";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicViewTab } from "@/stores/epics/canvas/types";

// Any rename, including a live session write, replaces the immutable record.
// Closing only hides it, so explicitly forget it before it can be reopened.
let firstEligibleRead = new WeakMap<EpicViewTab, number>();
let latestRead = 0;

function trackTabLifetimes(): void {
  useEpicCanvasStore.subscribe((state, previous) => {
    if (state.openTabOrder === previous.openTabOrder) return;
    const open = new Set(state.openTabOrder);
    for (const id of previous.openTabOrder) {
      const tab = previous.tabsById[id];
      if (tab !== undefined && !open.has(id)) firstEligibleRead.delete(tab);
    }
  });
  useAuthStore.subscribe((state, previous) => {
    if (signedInUserId(state) !== signedInUserId(previous))
      firstEligibleRead = new WeakMap();
  });
}

export function applyTabTitles(
  userId: string,
  titles: ReadonlyMap<string, string>,
  read: number | null,
): void {
  if (signedInUserId(useAuthStore.getState()) !== userId) return;
  const canvas = useEpicCanvasStore.getState();
  for (const id of canvas.openTabOrder) {
    const tab = canvas.tabsById[id];
    if (tab === undefined) continue;
    const title = titles.get(tab.epicId)?.trim();
    if (title === undefined || !isRealEpicTitle(title)) continue;
    const handle = getOpenEpicRegistry().peek(tab.epicId);
    if (handle !== null && isEpicSessionLive(handle)) continue;
    // A confirmation can match one copy's saved title and still supersede
    // an older request. Avoid a canvas write for the matching copy.
    if (title === tab.name)
      firstEligibleRead.set(tab, (read ?? latestRead) + 1);
    else canvas.renameTab(id, title);
  }
}

export function beginTabTitleRead(
  userId: string,
): (page: ListTasksResponse) => void {
  const { openTabOrder, tabsById } = useEpicCanvasStore.getState();
  if (latestRead === 0) trackTabLifetimes();
  const read = ++latestRead;
  for (const id of openTabOrder) {
    const tab = tabsById[id];
    if (tab !== undefined && !firstEligibleRead.has(tab))
      firstEligibleRead.set(tab, read);
  }
  return (page) => {
    const titles = new Map<string, string>();
    for (const task of page.tasks) {
      if (task.preservation === "orphaned-local-edits") continue;
      const light = task.epic?.light;
      if (light) titles.set(light.id, light.title);
    }
    // All copies must still be eligible, even if just one of them changed.
    const canvas = useEpicCanvasStore.getState();
    for (const id of canvas.openTabOrder) {
      const tab = canvas.tabsById[id];
      if (tab !== undefined && (firstEligibleRead.get(tab) ?? Infinity) > read)
        titles.delete(tab.epicId);
    }
    applyTabTitles(userId, titles, read);
  };
}
