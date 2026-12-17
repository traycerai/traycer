import {
  useEpicCanvasStore,
  type EpicCanvasStore,
} from "@/stores/epics/canvas/store";
import type { ChatListCoverage } from "./store";

/**
 * The chat-list coverage a task's session last had, kept after that session
 * parks or is released while a tab of the task stays open, for Back and
 * Forward to read when no session is live. A live session's own coverage
 * always wins over it.
 *
 * Only the mode, per viewer and task, in memory, and only while a tab of the
 * task is open to restore from. It can stop this app's bare-id delete mark
 * from discarding a chat payload, and decides nothing else: no removal and no
 * permission rest on it.
 */
interface ReleasedCoverage {
  readonly viewerUserId: string;
  readonly coverage: ChatListCoverage;
}

const releasedByEpicId = new Map<string, ReleasedCoverage>();
let stopWatchingTabs: (() => void) | null = null;

function taskHasOpenTab(state: EpicCanvasStore, epicId: string): boolean {
  return state.openTabOrder.some(
    (tabId) => state.tabsById[tabId]?.epicId === epicId,
  );
}

function forgetTasksWithoutTabs(state: EpicCanvasStore): void {
  for (const epicId of Array.from(releasedByEpicId.keys())) {
    if (!taskHasOpenTab(state, epicId)) releasedByEpicId.delete(epicId);
  }
  if (releasedByEpicId.size === 0) stopTabWatch();
}

function stopTabWatch(): void {
  stopWatchingTabs?.();
  stopWatchingTabs = null;
}

export function rememberReleasedChatListCoverage(
  epicId: string,
  viewerUserId: string,
  coverage: ChatListCoverage,
): void {
  if (!taskHasOpenTab(useEpicCanvasStore.getState(), epicId)) return;
  releasedByEpicId.set(epicId, { viewerUserId, coverage });
  stopWatchingTabs ??= useEpicCanvasStore.subscribe(forgetTasksWithoutTabs);
}

/** The coverage `viewerUserId`'s released session of `epicId` last had. */
export function releasedChatListCoverage(
  epicId: string,
  viewerUserId: string,
): ChatListCoverage | null {
  const released = releasedByEpicId.get(epicId);
  return released?.viewerUserId === viewerUserId ? released.coverage : null;
}

/** At account teardown. */
export function forgetEveryReleasedChatListCoverage(): void {
  releasedByEpicId.clear();
  stopTabWatch();
}
