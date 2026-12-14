import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobileTabSwitcherMount } from "@/components/epic-canvas/mobile/mobile-tab-switcher-mount";
import { useMobileSwitcherStore } from "@/stores/epics/mobile-switcher-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import {
  installShellForm,
  SHELL_WIDTH_COLUMN_256,
  SHELL_WIDTH_MENU,
  type ShellFormHarness,
} from "../../../../../__tests__/mobile-level2-form-harness";

// The sheet pulls the resolved-theme context and every embedded panel body with
// it; this file is about the mount's REGISTRATION and sheet placement, so stub
// it to a marker carrying the open flag it was handed.
vi.mock("@/components/epic-canvas/mobile/tab-switcher-sheet", () => ({
  TabSwitcherSheet: (props: { readonly open: boolean }) => (
    <div data-testid="sheet" data-open={props.open ? "true" : "false"} />
  ),
}));

function mountedFor(tabId: string): boolean {
  return (useMobileSwitcherStore.getState().mountCountByTabId[tabId] ?? 0) > 0;
}

function swipeOpenFor(tabId: string): (() => void) | undefined {
  return useMobileSwitcherStore.getState().swipeOpenByTabId[tabId];
}

describe("<MobileTabSwitcherMount />", () => {
  beforeEach(() => {
    useMobileSwitcherStore.setState({
      openTabId: null,
      mountCountByTabId: {},
      swipeOpenByTabId: {},
    });
    useMobileTaskPanelStore.setState({ openTabId: null });
  });
  afterEach(cleanup);

  it("registers its tab while mounted and unregisters on unmount", () => {
    expect(mountedFor("tab-1")).toBe(false);
    const { unmount } = render(
      <MobileTabSwitcherMount epicId="epic-1" tabId="tab-1" />,
    );
    expect(mountedFor("tab-1")).toBe(true);
    unmount();
    expect(mountedFor("tab-1")).toBe(false);
  });

  it("registers per tab, so one tab's mount says nothing about another's", () => {
    render(<MobileTabSwitcherMount epicId="epic-1" tabId="tab-1" />);
    expect(mountedFor("tab-2")).toBe(false);
  });

  /**
   * The count, not a set: two mounts for the same tab overlap across a canvas
   * branch swap, and the tab has to stay registered until the last one goes.
   */
  it("stays registered while a second mount for the same tab is alive", () => {
    const first = render(
      <MobileTabSwitcherMount epicId="epic-1" tabId="tab-1" />,
    );
    render(<MobileTabSwitcherMount epicId="epic-1" tabId="tab-1" />);
    first.unmount();
    expect(mountedFor("tab-1")).toBe(true);
  });

  it("renders the sheet open when the store opens its tab", () => {
    render(<MobileTabSwitcherMount epicId="epic-1" tabId="tab-1" />);
    expect(screen.getByTestId("sheet").getAttribute("data-open")).toBe("false");
    act(() => useMobileSwitcherStore.getState().setOpen("tab-1", true));
    expect(screen.getByTestId("sheet").getAttribute("data-open")).toBe("true");
  });

  /**
   * Losing the last mount is not the user closing the sheet. Clearing the flag
   * here would shut a sheet that is open across a branch swap; the trigger is
   * kept honest by the registration above instead.
   */
  it("leaves the open flag alone when it unmounts", () => {
    const { unmount } = render(
      <MobileTabSwitcherMount epicId="epic-1" tabId="tab-1" />,
    );
    act(() => useMobileSwitcherStore.getState().setOpen("tab-1", true));
    unmount();
    expect(useMobileSwitcherStore.getState().openTabId).toBe("tab-1");
  });

  describe("by level 2 form", () => {
    let shell: ShellFormHarness;
    beforeEach(() => {
      shell = installShellForm(SHELL_WIDTH_COLUMN_256);
    });
    afterEach(() => shell.dispose());

    it("draws the sheet only at bar", () => {
      render(<MobileTabSwitcherMount epicId="epic-1" tabId="tab-1" />);
      expect(screen.queryByTestId("sheet")).toBeNull();
      shell.set({ width: SHELL_WIDTH_MENU, portrait: false });
      expect(screen.queryByTestId("sheet")).toBeNull();
      shell.set({ width: SHELL_WIDTH_MENU, portrait: true });
      expect(screen.queryByTestId("sheet")).not.toBeNull();
    });

    it("leaves an open request alone in the pane form, where the tile's own sheet answers it, and a flip to bar keeps it open", () => {
      render(<MobileTabSwitcherMount epicId="epic-1" tabId="tab-1" />);
      act(() => useMobileSwitcherStore.getState().setOpen("tab-1", true));
      expect(useMobileSwitcherStore.getState().openTabId).toBe("tab-1");
      shell.set({ width: SHELL_WIDTH_MENU, portrait: true });
      expect(screen.getByTestId("sheet").getAttribute("data-open")).toBe(
        "true",
      );
    });

    it("opens the sheet, not the task's drawer, on the edge swipe at bar", () => {
      shell.set({ width: SHELL_WIDTH_MENU, portrait: true });
      render(<MobileTabSwitcherMount epicId="epic-1" tabId="tab-1" />);

      act(() => swipeOpenFor("tab-1")?.());

      expect(useMobileSwitcherStore.getState().openTabId).toBe("tab-1");
      expect(useMobileTaskPanelStore.getState().openTabId).toBeNull();
    });

    it("answers no edge swipe outside the bar form, where each tile's own header opens its sheet, and answers it again after a flip to bar", () => {
      render(<MobileTabSwitcherMount epicId="epic-1" tabId="tab-1" />);
      expect(swipeOpenFor("tab-1")).toBeUndefined();
      shell.set({ width: SHELL_WIDTH_MENU, portrait: false });
      expect(swipeOpenFor("tab-1")).toBeUndefined();
      shell.set({ width: SHELL_WIDTH_MENU, portrait: true });
      expect(swipeOpenFor("tab-1")).toBeDefined();
    });

    it("stays registered in every form", () => {
      render(<MobileTabSwitcherMount epicId="epic-1" tabId="tab-1" />);
      expect(mountedFor("tab-1")).toBe(true);
      shell.set({ width: SHELL_WIDTH_MENU, portrait: false });
      expect(mountedFor("tab-1")).toBe(true);
      shell.set({ width: SHELL_WIDTH_MENU, portrait: true });
      expect(mountedFor("tab-1")).toBe(true);
    });
  });
});
