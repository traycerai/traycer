import { create } from "zustand";
import { tabRefKey, type PersistedTabStripLayout } from "@/stores/tabs/layout";
import type { HeaderTab } from "@/stores/tabs/types";
import { readAssistantTaskId } from "@/hooks/epic/use-is-assistant-task";
import { assistantTabsOf } from "@/stores/tabs/assistant-tabs";
import { fixedSystemTabItemId } from "@/stores/tabs/fixed-system-tabs";
import { readTabStripLayout } from "@/stores/tabs/store";

/**
 * The tab keys in the order the strip draws them, while that is not the
 * strip's own order (the Activity view lists its tabs in sections); `null`
 * while it is. The strip publishes it, and the tab-number and next/previous
 * shortcuts read it, so the Nth badge a person sees is the tab its digit
 * opens and the next tab is the row drawn below.
 */
export const useTabVisualOrderStore = create<{
  readonly keys: ReadonlyArray<string> | null;
}>(() => ({ keys: null }));

/**
 * `tabs` in the order the strip draws them; a tab it does not list follows, in
 * strip order. The tabs drawn as fixed rows above the desktop list follow
 * every other tab in every view, as their rows read: Tracy's
 * (`assistantTabsOf`), then the person's Settings and History
 * (`fixedSystemTabItemId`). So a digit opens the same tab whether the list is
 * expanded or on the rail.
 */
export function inVisualOrder(
  tabs: ReadonlyArray<HeaderTab>,
): ReadonlyArray<HeaderTab> {
  const { rows, fixed } = visualTabRows(
    tabs,
    readTabStripLayout(),
    useTabVisualOrderStore.getState().keys,
    readAssistantTaskId(),
  );
  return [...rows, ...fixed];
}

/** Directional closes only count rows in the scrolling list. */
export function visualTabRows(
  tabs: ReadonlyArray<HeaderTab>,
  layout: PersistedTabStripLayout,
  keys: ReadonlyArray<string> | null,
  assistantTaskId: string | null,
): { rows: ReadonlyArray<HeaderTab>; fixed: ReadonlyArray<HeaderTab> } {
  const fixedOf = (kind: "settings" | "history"): HeaderTab[] =>
    fixedSystemTabItemId(layout, kind) === null
      ? []
      : tabs.filter((tab) => tab.kind === kind);
  const fixed = [
    ...assistantTabsOf(layout.items, tabs, assistantTaskId).tabs,
    ...fixedOf("settings"),
    ...fixedOf("history"),
  ];
  const rest = tabs.filter((tab) => !fixed.includes(tab));
  if (keys === null) return { rows: rest, fixed };
  const rank = new Map(keys.map((key, index) => [key, index]));
  const ranked = [...rest].sort(
    (a, b) =>
      (rank.get(tabRefKey(a)) ?? keys.length) -
      (rank.get(tabRefKey(b)) ?? keys.length),
  );
  return { rows: ranked, fixed };
}
