import { Profiler, type ReactNode } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveElapsed } from "@/components/chat/segments/segment-elapsed";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";

const START_MS = 1_774_000_000_000;

function advanceClock(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START_MS);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a live elapsed counter in a tile body", () => {
  it.each([
    {
      concealedBy: "a hidden keep-alive pane",
      body: (shown: boolean, counter: ReactNode) => (
        <PaneVisibilityContext.Provider value={shown}>
          {counter}
        </PaneVisibilityContext.Provider>
      ),
    },
    {
      concealedBy: "an unselected tab",
      body: (shown: boolean, counter: ReactNode) => (
        <TabBodySelectedContext.Provider value={shown}>
          {counter}
        </TabBodySelectedContext.Provider>
      ),
    },
  ])(
    "counts every second while shown, is left alone in $concealedBy, and shows the right count in the first commit after it returns",
    ({ body }) => {
      // What the DOM read at each commit of the counter.
      const commits: string[] = [];
      const host = document.createElement("div");
      document.body.append(host);
      const tree = (shown: boolean) =>
        body(
          shown,
          <Profiler
            id="elapsed"
            onRender={() => {
              commits.push(host.textContent);
            }}
          >
            <LiveElapsed startedAt={START_MS} />
          </Profiler>,
        );
      const { rerender } = render(tree(true), { container: host });
      advanceClock(1_000);
      expect(host.textContent).toBe("1s");
      advanceClock(1_000);
      expect(host.textContent).toBe("2s");

      rerender(tree(false));
      expect(vi.getTimerCount()).toBe(0);
      commits.length = 0;
      const observer = new MutationObserver(() => undefined);
      observer.observe(host, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
      advanceClock(13_000);
      expect(observer.takeRecords()).toEqual([]);
      observer.disconnect();
      expect(commits).toEqual([]);

      rerender(tree(true));
      expect(commits[0]).toBe("15s");
      expect(host.textContent).toBe("15s");
      advanceClock(1_000);
      expect(host.textContent).toBe("16s");
    },
  );

  it("ticks on time when it is shown again within a second of the last tick", () => {
    const tree = (shown: boolean) => (
      <TabBodySelectedContext.Provider value={shown}>
        <LiveElapsed startedAt={START_MS} />
      </TabBodySelectedContext.Provider>
    );
    const { rerender, container } = render(tree(true));
    advanceClock(1_000);
    expect(container.textContent).toBe("1s");

    advanceClock(500);
    rerender(tree(false));
    advanceClock(400);
    rerender(tree(true));
    expect(container.textContent).toBe("1s");

    advanceClock(100);
    expect(container.textContent).toBe("2s");
    advanceClock(1_000);
    expect(container.textContent).toBe("3s");
  });
});
