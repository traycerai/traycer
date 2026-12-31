import React from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as epicSelectors from "@/lib/epic-selectors";
import * as epicStore from "@/hooks/use-epic-store";
import { showsTask } from "@/stores/epics/open-epic/task-reload";
import {
  cleanupBotsListAfterEach,
  botsListState,
  mountBotsList,
  resetBotsListBeforeEach,
} from "./task-panel-bots-list-test-fixture";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { BotListStatusContext } from "../task-rail-context";

describe("task panel subscription cost", () => {
  beforeEach(() => resetBotsListBeforeEach());
  afterEach(() => cleanupBotsListAfterEach());

  it("keeps subscriptions at their expected level in normal, search and pending states through workers off→on→off", async () => {
    const user = userEvent.setup();
    let shownSubscriptions = 0;
    let directShownSubscriptions = 0;
    let taskPanelSubscriptions = 0;
    const useEpicShown = epicSelectors.useEpicShown;
    const syncExternalStore = React.useSyncExternalStore;
    const taskPanelSubscribe = useTaskPanelStore.subscribe;
    function useCountedEpicShown(): boolean {
      const shown = useEpicShown();
      React.useEffect(() => {
        shownSubscriptions += 1;
        return () => {
          shownSubscriptions -= 1;
        };
      }, []);
      return shown;
    }
    vi.spyOn(epicSelectors, "useEpicShown").mockImplementation(
      useCountedEpicShown,
    );
    const useMaybeEpicStoreWhen = epicStore.useMaybeEpicStoreWhen;
    function useCountedMaybeEpicStoreWhen<T>(
      selector: Parameters<typeof useMaybeEpicStoreWhen<T>>[0],
      fallback: T,
      enabled: boolean,
    ): T {
      const selected = useMaybeEpicStoreWhen(selector, fallback, enabled);
      const tracked = Object.is(selector, showsTask) && enabled;
      React.useEffect(() => {
        if (!tracked) return;
        directShownSubscriptions += 1;
        return () => {
          directShownSubscriptions -= 1;
        };
      }, [tracked]);
      return selected;
    }
    vi.spyOn(epicStore, "useMaybeEpicStoreWhen").mockImplementation(
      useCountedMaybeEpicStoreWhen,
    );
    vi.spyOn(React, "useSyncExternalStore").mockImplementation(
      (subscribe, getSnapshot, getServerSnapshot) =>
        syncExternalStore(
          subscribe === taskPanelSubscribe
            ? (onStoreChange) => {
                taskPanelSubscriptions += 1;
                const unsubscribe = subscribe(onStoreChange);
                return () => {
                  taskPanelSubscriptions -= 1;
                  unsubscribe();
                };
              }
            : subscribe,
          getSnapshot,
          getServerSnapshot,
        ),
    );
    onTestFinished(() => {
      vi.restoreAllMocks();
    });

    const mounted = mountBotsList([]);
    const count = () => ({
      shown: shownSubscriptions + directShownSubscriptions,
      taskPanel: taskPanelSubscriptions,
    });
    // The heading and standalone list each subscribe to visibility. The task
    // panel store has search-clear, filter, thread-filter and heading-action listeners.
    const normal = { shown: 2, taskPanel: 4 };
    await waitFor(() => expect(count()).toEqual(normal));
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    await user.click(screen.getByRole("button", { name: /Filter bots/ }));
    expect(
      screen
        .getByRole("menuitemcheckbox", { name: "Show workers" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    await user.keyboard("{Escape}");
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, false),
    );
    await waitFor(() => expect(count()).toEqual(normal));

    const searchInput = screen
      .getByTestId("task-panel-bots-search-bar")
      .querySelector("input");
    if (!(searchInput instanceof HTMLInputElement))
      throw new Error("The Bots search input is missing");
    await user.type(searchInput, "needle");
    // Search removes the heading, list and filter, leaving search-clear only.
    await waitFor(() => expect(count()).toEqual({ shown: 0, taskPanel: 1 }));
    const searching = count();
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, false),
    );
    await waitFor(() => expect(count()).toEqual(searching));

    await user.clear(searchInput);
    await waitFor(() => expect(searchInput.value).toBe(""));
    mounted.view.rerender(
      <BotListStatusContext.Provider value="pending">
        {mounted.panelTree("visible")}
      </BotListStatusContext.Provider>,
    );
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    // Pending leaves the heading visibility listener and its controls, plus
    // search-clear and filter listeners.
    const pending = { shown: 1, taskPanel: 3 };
    await waitFor(() => expect(count()).toEqual(pending));
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, false),
    );
    await waitFor(() => expect(count()).toEqual(pending));
  });
});
