import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MobileTabSwitcherMount } from "@/components/epic-canvas/mobile/mobile-tab-switcher-mount";
import { useMobileSwitcherStore } from "@/stores/epics/mobile-switcher-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import {
  installShellForm,
  SHELL_WIDTH_COLUMN_256,
  SHELL_WIDTH_MENU,
  type ShellFormHarness,
} from "../../../../../__tests__/mobile-level2-form-harness";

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
    const { unmount } = render(<MobileTabSwitcherMount tabId="tab-1" />);
    expect(mountedFor("tab-1")).toBe(true);
    unmount();
    expect(mountedFor("tab-1")).toBe(false);
  });

  it("registers per tab, so one tab's mount says nothing about another's", () => {
    render(<MobileTabSwitcherMount tabId="tab-1" />);
    expect(mountedFor("tab-2")).toBe(false);
  });

  /**
   * The count, not a set: two mounts for the same tab overlap across a canvas
   * branch swap, and the tab has to stay registered until the last one goes.
   */
  it("stays registered while a second mount for the same tab is alive", () => {
    const first = render(<MobileTabSwitcherMount tabId="tab-1" />);
    render(<MobileTabSwitcherMount tabId="tab-1" />);
    first.unmount();
    expect(mountedFor("tab-1")).toBe(true);
  });

  /**
   * Losing the last mount is not the person closing the list. Clearing the
   * flag here would shut one that is open across a branch swap; the trigger is
   * kept honest by the registration above instead.
   */
  it("leaves the open flag alone when it unmounts", () => {
    const { unmount } = render(<MobileTabSwitcherMount tabId="tab-1" />);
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

    it("opens the task's drawer, not the sheet, on the edge swipe at bar", () => {
      shell.set({ width: SHELL_WIDTH_MENU, portrait: true });
      render(<MobileTabSwitcherMount tabId="tab-1" />);

      act(() => swipeOpenFor("tab-1")?.());

      expect(useMobileTaskPanelStore.getState().openTabId).toBe("tab-1");
      expect(useMobileSwitcherStore.getState().openTabId).toBeNull();
    });

    it("registers the edge swipe in every form and opens the task drawer", () => {
      render(<MobileTabSwitcherMount tabId="tab-1" />);
      expect(mountedFor("tab-1")).toBe(true);

      act(() => swipeOpenFor("tab-1")?.());

      expect(useMobileTaskPanelStore.getState().openTabId).toBe("tab-1");
      expect(useMobileSwitcherStore.getState().openTabId).toBeNull();

      act(() => useMobileTaskPanelStore.getState().setOpen("tab-1", false));
      shell.set({ width: SHELL_WIDTH_MENU, portrait: false });
      expect(mountedFor("tab-1")).toBe(true);

      act(() => swipeOpenFor("tab-1")?.());

      expect(useMobileTaskPanelStore.getState().openTabId).toBe("tab-1");
      expect(useMobileSwitcherStore.getState().openTabId).toBeNull();

      act(() => useMobileTaskPanelStore.getState().setOpen("tab-1", false));
      shell.set({ width: SHELL_WIDTH_MENU, portrait: true });
      expect(mountedFor("tab-1")).toBe(true);

      act(() => swipeOpenFor("tab-1")?.());

      expect(useMobileTaskPanelStore.getState().openTabId).toBe("tab-1");
      expect(useMobileSwitcherStore.getState().openTabId).toBeNull();
    });
  });
});
