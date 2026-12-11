import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { TabStripKeybindingBridge } from "@/components/layout/tabs/tab-strip-keybinding-bridge";
import {
  dispatchAction,
  type KeybindingRouter,
} from "@/lib/keybindings/dispatch";
import type { TabStripPlacement } from "@/lib/layout/layout-arrangement";
import { setMobileApp } from "@/lib/mobile-app";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";

// Dynamic-handler dispatch never touches the router, so every field is a no-op.
const NOOP_ROUTER: KeybindingRouter = {
  getPathname: () => "/",
  navigateHome: () => undefined,
  navigateSettings: () => undefined,
  navigateToEpic: () => undefined,
  navigateToEpicTab: () => undefined,
  navigateToEpicList: () => undefined,
  navigateSettingsSection: () => undefined,
  navigateToTabIntent: () => undefined,
  goBack: () => undefined,
  goForward: () => undefined,
  isHistoryNavAvailable: () => false,
  canGoBack: () => false,
  canGoForward: () => false,
};

function placement(): TabStripPlacement {
  return useLayoutStore.getState().arrangement.tabStripPlacement;
}

function setPlacement(next: TabStripPlacement): void {
  useLayoutStore.getState().setArrangement({
    ...useLayoutStore.getState().arrangement,
    tabStripPlacement: next,
  });
}

function toggle(): boolean {
  let fired = false;
  act(() => {
    fired = dispatchAction("app.tabs.vertical.toggle", NOOP_ROUTER);
  });
  return fired;
}

function resetStores(): void {
  window.localStorage.clear();
  useLayoutStore.setState({
    ...DEFAULT_LAYOUT_SNAPSHOT,
    arrangement: {
      ...DEFAULT_LAYOUT_SNAPSHOT.arrangement,
      tabStripPlacement: "top",
    },
  });
  useSideTabStripStore.setState({ collapsed: false });
  useLayoutEditorStore.getState().endSession();
}

beforeEach(resetStores);
afterEach(() => {
  cleanup();
  setMobileApp(false);
  resetStores();
});

describe("<TabStripKeybindingBridge />", () => {
  // The show/hide round trip through the mounted shell is
  // app-shell-lifecycle-bridges' "shows and hides the task list". This file
  // owns the rest of the chord: what it reads, and that the arrangement stays.
  it("hides the list and shows it again, leaving a side placement where it was", () => {
    setPlacement("right");
    render(<TabStripKeybindingBridge />);

    expect(toggle()).toBe(true);
    expect(useSideTabStripStore.getState().collapsed).toBe(true);
    expect(placement()).toBe("right");

    expect(toggle()).toBe(true);
    expect(useSideTabStripStore.getState().collapsed).toBe(false);
    expect(placement()).toBe("right");
  });

  it("reads collapsed at invocation, not at registration", () => {
    render(<TabStripKeybindingBridge />);
    act(() => {
      useSideTabStripStore.setState({ collapsed: true });
    });

    toggle();
    expect(useSideTabStripStore.getState().collapsed).toBe(false);
    expect(placement()).toBe("top");
  });

  it("is not a layout-editor undo step", () => {
    useLayoutEditorStore.getState().beginSession({
      entry: "keyboard",
      source: "direct_ui",
      startedAt: 0,
      origin: { kind: "tab" },
    });
    render(<TabStripKeybindingBridge />);

    toggle();
    expect(useLayoutEditorStore.getState().history.past).toHaveLength(0);
    expect(placement()).toBe("top");
    expect(useSideTabStripStore.getState().collapsed).toBe(true);
  });

  // Collapsed lives on the strip store, outside the arrangement, so a press
  // must not write a field the placement bar or the dock owns.
  it("does not change the arrangement", () => {
    useLayoutStore.getState().setArrangement({
      ...useLayoutStore.getState().arrangement,
      taskTabLayout: "shrink",
    });
    const before = useLayoutStore.getState().arrangement;
    render(<TabStripKeybindingBridge />);

    toggle();

    expect(useLayoutStore.getState().arrangement).toEqual(before);
    expect(useSideTabStripStore.getState().collapsed).toBe(true);
  });

  it("registers nothing in the installed mobile app", () => {
    setMobileApp(true);
    render(<TabStripKeybindingBridge />);

    expect(toggle()).toBe(false);
    expect(placement()).toBe("top");
  });

  it("no-ops the action once the bridge unmounts", () => {
    const { unmount } = render(<TabStripKeybindingBridge />);
    unmount();

    expect(toggle()).toBe(false);
    expect(placement()).toBe("top");
  });
});
