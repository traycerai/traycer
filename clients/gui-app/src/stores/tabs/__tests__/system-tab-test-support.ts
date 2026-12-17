import { useTabsStore } from "@/stores/tabs/store";

/** Adds a held History tab without changing the currently selected item. */
export function openHeldHistoryTab(): void {
  const activeItemId = useTabsStore.getState().activeItemId;
  useTabsStore.getState().openSystemTab({
    kind: "history",
    name: "History",
    lastPath: "/epics",
  });
  useTabsStore.setState((state) => ({
    ...state,
    activeItemId,
    systemTabs: {
      ...state.systemTabs,
      history: {
        id: "history",
        kind: "history",
        name: "History",
        lastPath: "/epics",
        openedAsTab: true,
      },
    },
  }));
}
