/**
 * The task panel store's views.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  showTaskPanelViewForLeftPanel,
  useTaskPanelStore,
} from "../task-panel-store";

afterEach(() => {
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
});

describe("the task panel's views", () => {
  it.each([
    ["bots", "bots"],
    ["threads", "threads"],
    ["skills", "skills"],
  ] as const)("opens the %s task panel view", (panelId, view) => {
    showTaskPanelViewForLeftPanel("tab-new-member", panelId);

    expect(useTaskPanelStore.getState().viewByTabId["tab-new-member"]).toBe(
      view,
    );
  });
});
