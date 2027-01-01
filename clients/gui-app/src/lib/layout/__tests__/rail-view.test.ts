import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setSidebarSide } from "@/lib/layout/rail-view";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";

// The rail, placement bar and dock all use writeArrangementField so that
// each sidebar move records one undo step during editing.

beforeEach(() => {
  window.localStorage.clear();
  useLayoutStore.setState({
    ...DEFAULT_LAYOUT_SNAPSHOT,
  });
  useLayoutEditorStore.getState().endSession();
});

afterEach(() => {
  useLayoutEditorStore.getState().endSession();
});

describe("setSidebarSide", () => {
  it("is one recorded gesture inside a layout editor session, and undo restores it", () => {
    useLayoutEditorStore.getState().beginSession({
      entry: "pointer",
      source: "direct_ui",
      startedAt: 0,
      origin: { kind: "tab" },
    });

    setSidebarSide("left");

    expect(useLayoutEditorStore.getState().history.past).toHaveLength(1);
    expect(useLayoutStore.getState().arrangement.sidebarSide).toBe("left");

    useLayoutEditorStore.getState().undo();
    expect(useLayoutStore.getState().arrangement.sidebarSide).toBe("right");
  });

  it("writes against the arrangement as it is NOW, not a snapshot taken earlier", () => {
    useLayoutStore.setState({
      arrangement: {
        ...useLayoutStore.getState().arrangement,
        usageHost: "header",
      },
    });
    const before = useLayoutStore.getState().arrangement;

    setSidebarSide("left");

    expect(useLayoutStore.getState().arrangement).toEqual({
      ...before,
      sidebarSide: "left",
    });
  });
});
