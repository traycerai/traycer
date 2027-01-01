import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CommandPaletteRoot } from "@/providers/command-palette-provider";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import { useCommandPaletteStore } from "@/stores/command-palette/command-palette-store";

function routerFor(
  navigateToEpicList: KeybindingRouter["navigateToEpicList"],
): KeybindingRouter {
  return {
    getPathname: () => "/",
    navigateHome: () => undefined,
    navigateSettings: () => undefined,
    navigateToEpic: () => undefined,
    navigateToEpicTab: () => undefined,
    navigateToEpicList,
    navigateSettingsSection: () => undefined,
    navigateToTabIntent: () => undefined,
    goBack: () => undefined,
    goForward: () => undefined,
    isHistoryNavAvailable: () => false,
    canGoBack: () => false,
    canGoForward: () => false,
  };
}

function resetStore(): void {
  useCommandPaletteStore.setState({
    open: false,
    query: "",
    recentIds: [],
    pinnedIds: [],
  });
}

describe("pinning in palette shell", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetStore();
  });

  afterEach(() => {
    cleanup();
    resetStore();
  });

  it.each(["[Space]", "[Enter]"])(
    "pins with %s and unpins on mouse release without running the command",
    async (key) => {
      const user = userEvent.setup();
      const navigateToEpicList = vi.fn();
      render(
        <CommandPaletteRoot adapter={routerFor(navigateToEpicList)}>
          <div>app</div>
        </CommandPaletteRoot>,
      );
      act(() => {
        useCommandPaletteStore.getState().setOpen(true);
        useCommandPaletteStore.getState().setQuery("Open Tasks");
      });
      const id = "command-palette-pin-nav:epics";
      const pin = await screen.findByTestId(id);
      pin.focus();
      await user.keyboard(key);
      expect(useCommandPaletteStore.getState().pinnedIds).toEqual([
        "nav:epics",
      ]);

      const unpin = screen.getByTestId(id);
      await user.pointer({ target: unpin, keys: "[MouseLeft>]" });
      expect(useCommandPaletteStore.getState().pinnedIds).toEqual([
        "nav:epics",
      ]);
      await user.pointer({ target: unpin, keys: "[/MouseLeft]" });
      expect(useCommandPaletteStore.getState().pinnedIds).toEqual([]);
      expect(useCommandPaletteStore.getState().open).toBe(true);
      expect(navigateToEpicList).not.toHaveBeenCalled();
    },
  );
});
