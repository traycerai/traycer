import type { StripItem, SystemTabs } from "@/stores/tabs/layout";
import type { TabRef } from "@/stores/tabs/types";

/** The tab kinds the task list draws a row for, a split's included. */
export const LISTED_KINDS: ReadonlySet<TabRef["kind"]> = new Set([
  "epic",
  "draft",
  "sample-workspace",
]);

/**
 * The strip item holding the `kind` tab while it is drawn as a fixed row above
 * the desktop task list rather than among the tabs, else `null`: the person's
 * tab (opened from its modal, `openedAsTab`) as a strip item of its own, or a
 * split the task list draws no row for, because no task or draft is in it,
 * that holds one of the person's tabs. Every Settings and History tab in such
 * a split draws as a fixed row, so one the person did not open as a tab stays
 * reachable beside one they did. Beside a task or a draft, the split's own row
 * draws them. The rail's tiles and the directional closes leave that item out,
 * so it is drawn once, and only the rows drawn below a task count as below it.
 */
export function fixedSystemTabItemId(
  layout: {
    readonly systemTabs: SystemTabs;
    readonly items: readonly StripItem[];
  },
  kind: "settings" | "history",
): string | null {
  const item = layout.items.find((candidate) =>
    candidate.kind === "tab"
      ? candidate.ref.kind === kind
      : [candidate.left, candidate.right].some(
          (side) => side.kind === "tab" && side.ref.kind === kind,
        ),
  );
  if (item === undefined) return null;
  const heldAsTab = (ref: TabRef): boolean =>
    (ref.kind === "settings" || ref.kind === "history") &&
    layout.systemTabs[ref.kind]?.openedAsTab === true;
  if (item.kind === "tab") return heldAsTab(item.ref) ? item.id : null;
  const refs = [item.left, item.right].flatMap((side) =>
    side.kind === "tab" ? [side.ref] : [],
  );
  if (refs.some((ref) => LISTED_KINDS.has(ref.kind))) return null;
  return refs.some(heldAsTab) ? item.id : null;
}
