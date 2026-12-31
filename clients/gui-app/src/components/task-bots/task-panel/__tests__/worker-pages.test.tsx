import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  collapseWorkers,
  rememberBotPages,
  setWorkerPage,
  useWorkerPages,
} from "../worker-pages";
import type { WorkerFold } from "../worker-outline";

const fold = (id: string, initial: boolean): WorkerFold => ({
  botId: "bot",
  id,
  held: false,
  open: initial,
  first: "worker-1",
  initial,
});

afterEach(cleanup);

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
      setWorkerPage(tabId, "bot", "thread", {
        open: true,
        limit: 100,
        extra: null,
      }),
    );
    act(() =>
      setWorkerPage(tabId, "bot", "bot", {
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
      setWorkerPage(tabId, "bot", "bot", {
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

  it("shares Collapse all across two rendered lists in the same tab", () => {
    const tabId = "worker-pages-shared-tab";
    const first = renderHook(() => useWorkerPages(tabId));
    const second = renderHook(() => useWorkerPages(tabId));
    act(() => rememberBotPages(tabId, [{ fold: fold("bot", true) }]));
    act(() =>
      setWorkerPage(tabId, "bot", "thread", {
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
});
