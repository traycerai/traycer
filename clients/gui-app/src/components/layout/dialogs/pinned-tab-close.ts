import { readTabStripLayout } from "@/stores/tabs/store";
import { findStripItemForRef } from "@/stores/tabs/layout";
import { getHeaderTabs } from "@/stores/tabs/use-header-tabs";
import type { HeaderTab } from "@/stores/tabs/types";

/**
 * What a tab close needs to know of the person's pins. A task has one pin, the
 * same in the task list and in History, so closing a pinned task's tab takes
 * it off both, as Unpin does. The bulk closes (Close Other Tabs, Close Tabs
 * Below / to the Right) leave a pinned task's tabs open, as a browser leaves
 * its pinned tabs. Closing a window or quitting never comes here.
 */
export interface PinnedTabCloser {
  /** Whether the task is pinned now. */
  readonly isPinned: (epicId: string) => boolean;
  /** Unpins the task, with the Unpin toast and its Undo. */
  readonly unpin: (epicId: string, title: string) => void;
}

let current: PinnedTabCloser | null = null;

/**
 * Installs the reader of the pins (`PinnedTabCloseBridge`). Until one is
 * installed no tab counts as pinned. The returned function removes it.
 */
export function registerPinnedTabCloser(next: PinnedTabCloser): () => void {
  current = next;
  return () => {
    if (current === next) current = null;
  };
}

/** Whether the tab is a pinned task's, which a bulk close leaves open. */
export function isPinnedTab(tab: HeaderTab): boolean {
  return (
    tab.kind === "epic" && current !== null && current.isPinned(tab.epicId)
  );
}

/**
 * The one close of a single tab a person asked for (its cross, Close Tab, a
 * middle click, the close shortcut): closes it with `close`, then unpins its
 * task when the task was pinned and this was its last tab here. A duplicate
 * tab, or one half of a split, closed while another tab of the task stays
 * open keeps the pin. A close the tab refused unpins nothing.
 */
export function closeTabUnpinningLast(
  tab: HeaderTab,
  close: (tab: HeaderTab) => void,
): void {
  const unpin = isPinnedTab(tab) && !hasOtherTabOfTask(tab);
  close(tab);
  if (!unpin || tab.kind !== "epic") return;
  const stillOpen =
    findStripItemForRef(readTabStripLayout(), {
      kind: tab.kind,
      id: tab.id,
    }) !== null;
  if (stillOpen) return;
  current?.unpin(tab.epicId, tab.name);
}

function hasOtherTabOfTask(tab: HeaderTab): boolean {
  if (tab.kind !== "epic") return false;
  return getHeaderTabs().some(
    (other) =>
      other.kind === "epic" &&
      other.epicId === tab.epicId &&
      other.id !== tab.id,
  );
}
