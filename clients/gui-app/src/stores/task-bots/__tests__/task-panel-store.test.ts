/**
 * The task panel store's Agents view: a view tab with no choice reads the
 * default, and each view tab keeps its own, in memory.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_AGENTS_VIEW,
  showTaskPanelViewForLeftPanel,
  useTaskAgentsView,
  useTaskPanelStore,
} from "../task-panel-store";

afterEach(() => {
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
});

describe("the Agents view of a view tab", () => {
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

  it("starts as every bot, not working, nothing folded", () => {
    expect(DEFAULT_AGENTS_VIEW).toEqual({
      bot: null,
      working: false,
      folded: [],
    });
    expect(useTaskPanelStore.getState().agentsViewByTabId).toEqual({});

    const { result } = renderHook(() => useTaskAgentsView("tab-1"));

    expect(result.current).toBe(DEFAULT_AGENTS_VIEW);
  });

  it("is kept as set, and read back by the hook", () => {
    const { result } = renderHook(() => useTaskAgentsView("tab-1"));

    act(() => {
      useTaskPanelStore
        .getState()
        .setAgentsView("tab-1", { bot: "bot-a", working: true, folded: ["x"] });
    });

    expect(result.current).toEqual({
      bot: "bot-a",
      working: true,
      folded: ["x"],
    });
    expect(useTaskPanelStore.getState().agentsViewByTabId["tab-1"]).toBe(
      result.current,
    );
  });

  it("keeps each view tab's own, and leaves another tab on the default", () => {
    const first = renderHook(() => useTaskAgentsView("tab-1"));
    const second = renderHook(() => useTaskAgentsView("tab-2"));
    const third = renderHook(() => useTaskAgentsView("tab-3"));

    act(() => {
      const { setAgentsView } = useTaskPanelStore.getState();
      setAgentsView("tab-1", { bot: "bot-a", working: false, folded: [] });
      setAgentsView("tab-2", { bot: null, working: true, folded: ["y"] });
    });

    expect(first.result.current).toEqual({
      bot: "bot-a",
      working: false,
      folded: [],
    });
    expect(second.result.current).toEqual({
      bot: null,
      working: true,
      folded: ["y"],
    });
    expect(third.result.current).toBe(DEFAULT_AGENTS_VIEW);
  });

  it("replaces a tab's view as a whole, and leaves the other views of the store alone", () => {
    const { setAgentsView, setThreadFilter } = useTaskPanelStore.getState();
    setThreadFilter("tab-1", "all");
    setAgentsView("tab-1", { bot: "bot-a", working: true, folded: ["x"] });

    setAgentsView("tab-1", DEFAULT_AGENTS_VIEW);

    const state = useTaskPanelStore.getState();
    expect(state.agentsViewByTabId["tab-1"]).toEqual(DEFAULT_AGENTS_VIEW);
    expect(state.threadFilterByTabId["tab-1"]).toBe("all");
  });
});
