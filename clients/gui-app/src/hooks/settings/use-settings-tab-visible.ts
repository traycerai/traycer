import { flattenStripItemRefs } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";

/**
 * Whether the tab in front is Settings or a split with Settings on one side.
 * The route names only the focused side, so it misses the other one.
 */
export function useSettingsTabVisible(): boolean {
  return useTabsStore((state) => {
    const item = state.items.find(
      (candidate) => candidate.id === state.activeItemId,
    );
    return (
      item !== undefined &&
      flattenStripItemRefs(item).some((ref) => ref.kind === "settings")
    );
  });
}
