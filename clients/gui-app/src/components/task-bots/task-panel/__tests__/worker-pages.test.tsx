import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  __resetWorkerPagesForTests,
  collapseWorkers,
  rememberBotPages,
  setWorkerPage,
  useWorkerPages,
} from "@/stores/task-bots/worker-pages";
import type { WorkerFold } from "../worker-outline";

const fold = (id: string, initial: boolean): WorkerFold => ({
  botId: "bot",
  id,
  held: false,
  open: initial,
  first: "worker-1",
  initial,
});

afterEach(() => {
  cleanup();
  __resetWorkerPagesForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("worker page state", () => {
  it("remembers the bot's first-page state once and collapse resets every row and limit", () => {
    const tabId = "worker-pages-collapse";
    const { result } = renderHook(() => useWorkerPages(tabId));
    act(() => rememberBotPages(tabId, [{ fold: fold("bot", true) }]));
    expect(result.current.open).toBe(1);
    expect(result.current.byBot.get("bot")?.get("bot")).toEqual({
      open: true,
      limit: 50,
      extra: null,
    });

    act(() =>
      setWorkerPage({ tabId, source: "panes" }, "bot", "thread", {
        open: true,
        limit: 100,
        extra: null,
      }),
    );
    act(() =>
      setWorkerPage({ tabId, source: "panes" }, "bot", "bot", {
        open: false,
        limit: 100,
        extra: null,
      }),
    );
    act(() => rememberBotPages(tabId, [{ fold: fold("bot", true) }]));
    expect(result.current.byBot.get("bot")?.get("bot")).toEqual({
      open: false,
      limit: 100,
      extra: null,
    });

    act(() => collapseWorkers(tabId));
    expect(result.current.open).toBe(0);
    expect([...(result.current.byBot.get("bot")?.values() ?? [])]).toEqual([
      { open: false, limit: 50, extra: null },
      { open: false, limit: 50, extra: null },
    ]);
    act(() =>
      setWorkerPage({ tabId, source: "panes" }, "bot", "bot", {
        open: true,
        limit: 50,
        extra: null,
      }),
    );
    expect(result.current.byBot.get("bot")?.get("bot")).toEqual({
      open: true,
      limit: 50,
      extra: null,
    });
  });

  it("keeps two panels of the same task independent", () => {
    const first = renderHook(() => useWorkerPages("worker-pages-first"));
    const second = renderHook(() => useWorkerPages("worker-pages-second"));
    act(() =>
      rememberBotPages("worker-pages-first", [{ fold: fold("bot", true) }]),
    );

    expect(first.result.current.open).toBe(1);
    expect(second.result.current.open).toBe(0);
    act(() => collapseWorkers("worker-pages-first"));
    expect(first.result.current.open).toBe(0);
    expect(second.result.current.open).toBe(0);
  });

  it("retains a tab's page through temporary list unmount and remount", () => {
    const tabId = "worker-pages-temporary-unmount";
    const first = renderHook(() => useWorkerPages(tabId));
    act(() => rememberBotPages(tabId, [{ fold: fold("bot", true) }]));
    first.unmount();

    const remounted = renderHook(() => useWorkerPages(tabId));
    expect(remounted.result.current.byBot.get("bot")?.get("bot")).toEqual({
      open: true,
      limit: 50,
      extra: null,
    });
  });

  it("shares Collapse all across two rendered lists in the same tab", () => {
    const tabId = "worker-pages-shared-tab";
    const first = renderHook(() => useWorkerPages(tabId));
    const second = renderHook(() => useWorkerPages(tabId));
    act(() => rememberBotPages(tabId, [{ fold: fold("bot", true) }]));
    act(() =>
      setWorkerPage({ tabId, source: "panes" }, "bot", "thread", {
        open: true,
        limit: 100,
        extra: null,
      }),
    );

    act(() => collapseWorkers(tabId));

    expect(first.result.current.open).toBe(0);
    expect(second.result.current).toBe(first.result.current);
    expect(first.result.current.byBot.get("bot")).toEqual(
      new Map([
        ["bot", { open: false, limit: 50, extra: null }],
        ["thread", { open: false, limit: 50, extra: null }],
      ]),
    );
  });

  it("releases a closed tab's pages and keeps the other tab's pages", () => {
    const canvas = useEpicCanvasStore.getState();
    const closedTab = canvas.openEpicTab("worker-pages-closed", "Closed");
    const survivingTab = canvas.openEpicTab(
      "worker-pages-survivor",
      "Survivor",
    );
    const closed = renderHook(() => useWorkerPages(closedTab));
    const surviving = renderHook(() => useWorkerPages(survivingTab));
    act(() => {
      rememberBotPages(closedTab, [{ fold: fold("bot", true) }]);
      rememberBotPages(survivingTab, [{ fold: fold("bot", true) }]);
    });
    expect(closed.result.current.byBot.size).toBeGreaterThan(0);
    expect(surviving.result.current.byBot.size).toBeGreaterThan(0);

    act(() => useEpicCanvasStore.getState().closeTab(closedTab));

    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(closedTab);
    expect(closed.result.current.byBot.size).toBe(0);
    expect(surviving.result.current.byBot.size).toBeGreaterThan(0);
    act(() => useEpicCanvasStore.getState().closeTab(survivingTab));
  });

  it("releases discarded tab state while retaining the other tab's pages", () => {
    const canvas = useEpicCanvasStore.getState();
    const discardedTab = canvas.openEpicTab(
      "worker-pages-discarded",
      "Discarded",
    );
    const survivingTab = canvas.openEpicTab(
      "worker-pages-discard-survivor",
      "Survivor",
    );
    const discarded = renderHook(() => useWorkerPages(discardedTab));
    const surviving = renderHook(() => useWorkerPages(survivingTab));
    act(() => {
      rememberBotPages(discardedTab, [{ fold: fold("bot", true) }]);
      rememberBotPages(survivingTab, [{ fold: fold("bot", true) }]);
    });
    expect(discarded.result.current.byBot.size).toBeGreaterThan(0);

    act(() => {
      useEpicCanvasStore.getState().discardTabState(discardedTab);
    });

    expect(
      useEpicCanvasStore.getState().tabsById[discardedTab],
    ).toBeUndefined();
    expect(discarded.result.current.byBot.size).toBe(0);
    expect(surviving.result.current.byBot.size).toBeGreaterThan(0);
    act(() => useEpicCanvasStore.getState().closeTab(survivingTab));
  });
});
