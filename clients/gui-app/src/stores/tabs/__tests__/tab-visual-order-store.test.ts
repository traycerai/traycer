import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tabItemId, tabRefKey } from "@/stores/tabs/layout";
import { getHeaderTabs } from "@/stores/tabs/use-header-tabs";
import {
  inVisualOrder,
  useTabVisualOrderStore,
} from "@/stores/tabs/tab-visual-order-store";
import { useTabsStore } from "@/stores/tabs/store";

describe("inVisualOrder fixed system tabs", () => {
  beforeEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useTabVisualOrderStore.setState({ keys: null });
  });

  afterEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useTabVisualOrderStore.setState({ keys: null });
  });

  it("puts fixed Settings before History after tasks with and without a published order", () => {
    const taskId = useEpicCanvasStore.getState().openEpicTab("epic-a", "Alpha");
    const task = { kind: "epic" as const, id: taskId };
    useTabsStore.setState({
      version: 2,
      items: [{ kind: "tab", id: tabItemId(task), ref: task }],
      activeItemId: tabItemId(task),
      stripOrder: [task],
      systemTabs: { history: null, settings: null },
    });
    const tabs = useTabsStore.getState();
    tabs.openSystemTab({
      kind: "history",
      name: "History",
      lastPath: "/epics",
    });
    tabs.openSystemTab({
      kind: "settings",
      name: "Settings",
      lastPath: "/settings/general",
    });
    useTabsStore.setState((state) => ({
      ...state,
      systemTabs: {
        history: {
          id: "history",
          kind: "history",
          name: "History",
          lastPath: "/epics",
          openedAsTab: true,
        },
        settings: {
          id: "settings",
          kind: "settings",
          name: "Settings",
          lastPath: "/settings/general",
          openedAsTab: true,
        },
      },
    }));

    const kinds = (): ReadonlyArray<string> =>
      inVisualOrder(getHeaderTabs()).map((tab) => tab.kind);
    expect(kinds()).toEqual(["epic", "settings", "history"]);

    useTabVisualOrderStore.setState({ keys: [tabRefKey(task)] });
    expect(kinds()).toEqual(["epic", "settings", "history"]);
  });
});
