import { create } from "zustand";
import { tabRefKey } from "@/stores/tabs/layout";
import type { HeaderTab } from "@/stores/tabs/types";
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
 * strip order. The person's Settings and History tabs drawn as fixed rows
 * above the desktop list (`fixedSystemTabItemId`) follow every other tab in
 * every view, Settings before History as their rows read, so a digit opens
 * the same tab whether the list is expanded or on the rail.
 */
export function inVisualOrder(
  tabs: ReadonlyArray<HeaderTab>,
): ReadonlyArray<HeaderTab> {
  const { keys } = useTabVisualOrderStore.getState();
  const layout = readTabStripLayout();
  const fixedOf = (kind: "settings" | "history"): HeaderTab[] =>
    fixedSystemTabItemId(layout, kind) === null
      ? []
      : tabs.filter((tab) => tab.kind === kind);
  const fixed = [...fixedOf("settings"), ...fixedOf("history")];
  const rest = tabs.filter((tab) => !fixed.includes(tab));
  if (keys === null) return [...rest, ...fixed];
  const rank = new Map(keys.map((key, index) => [key, index]));
  const ranked = [...rest].sort(
    (a, b) =>
      (rank.get(tabRefKey(a)) ?? keys.length) -
      (rank.get(tabRefKey(b)) ?? keys.length),
  );
  return [...ranked, ...fixed];
}
