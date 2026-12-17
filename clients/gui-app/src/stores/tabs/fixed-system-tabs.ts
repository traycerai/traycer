import type { StripItem, SystemTabs } from "@/stores/tabs/layout";

/**
 * The strip item of the person's `kind` tab (opened from its modal,
 * `openedAsTab`) while it is drawn as a fixed row above the desktop task list
 * rather than among the tabs - while it is a strip item of its own - else
 * `null`. The rail's tiles and the directional closes leave that item out, so
 * it is drawn once, and only the rows drawn below a task count as below it.
 */
export function fixedSystemTabItemId(
  layout: {
    readonly systemTabs: SystemTabs;
    readonly items: readonly StripItem[];
  },
  kind: "settings" | "history",
): string | null {
  if (layout.systemTabs[kind]?.openedAsTab !== true) return null;
  const item = layout.items.find(
    (candidate) => candidate.kind === "tab" && candidate.ref.kind === kind,
  );
  return item?.id ?? null;
}
