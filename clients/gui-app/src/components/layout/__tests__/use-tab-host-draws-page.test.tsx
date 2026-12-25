import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { useTabHostDrawsPage } from "@/components/layout/use-tab-host-draws-page";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";

const TASK: TabRef = { kind: "epic", id: "tab-1" };
const GONE: TabRef = { kind: "epic", id: "tab-gone" };

function draws(hydrated: boolean): boolean {
  return renderHook(() => useTabHostDrawsPage(), {
    wrapper: (props: { readonly children: ReactNode }) => (
      <WindowsBridgeContext value={{ bridge: null, hasHydrated: hydrated }}>
        {props.children}
      </WindowsBridgeContext>
    ),
  }).result.current;
}

function select(ref: TabRef | null): void {
  useTabsStore.setState({
    items: ref === null ? [] : [{ kind: "tab", id: "front", ref }],
    activeItemId: ref === null ? null : "front",
    stripOrder: ref === null ? [] : [ref],
  });
}

function showHome(shown: "shown" | "hidden"): void {
  useLayoutStore.getState().setRegionValues("homeTab", { shown });
}

beforeEach(() => {
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLayoutStore.setState(useLayoutStore.getInitialState(), true);
  showHome("hidden");
  act(() => {
    useEpicCanvasStore.getState().openEpicTabWithId(TASK.id, "epic-1", "Task");
  });
});

afterEach(cleanup);

describe("useTabHostDrawsPage", () => {
  it("answers for the tab in front once the window's tabs are known", () => {
    select(TASK);
    expect(draws(false)).toBe(false);
    expect(draws(true)).toBe(true);
  });

  it("does not count a tab in front whose record is gone", () => {
    select(GONE);
    expect(draws(true)).toBe(false);
  });

  it("counts a split with one side left", () => {
    useTabsStore.setState({
      items: [
        {
          kind: "split",
          id: "pair",
          left: { kind: "tab", ref: GONE },
          right: { kind: "tab", ref: TASK },
          focusedSide: "left",
          routeBackingSide: "left",
          leftRatio: 0.5,
        },
      ],
      activeItemId: "pair",
      stripOrder: [GONE, TASK],
    });
    expect(draws(true)).toBe(true);
  });

  it("counts Home only where this window has it", () => {
    select(null);
    expect(draws(true)).toBe(false);
    showHome("shown");
    expect(draws(true)).toBe(true);
  });
});
