import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { CommandPaletteRoot } from "@/providers/command-palette-provider";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import { LIST_FULL } from "@/lib/persist/device-preference-lists";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import type { PreferenceOperation } from "@traycer-clients/shared/preference-field-edits";
import { useCommandPaletteStore } from "@/stores/command-palette/command-palette-store";

function noopRouter(): KeybindingRouter {
  return {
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
}

function wrap(children: ReactNode): ReactNode {
  return (
    <CommandPaletteRoot adapter={noopRouter()}>{children}</CommandPaletteRoot>
  );
}

function resetStore(): void {
  useCommandPaletteStore.setState({
    open: false,
    query: "",
    recentIds: [],
    pinnedIds: [],
  });
}

const navigation = vi.fn<(where: string) => void>();

/** A router every merged row can run on, reporting what it ran. */
function navigableRouter(): KeybindingRouter {
  return {
    ...noopRouter(),
    navigateToTabIntent: () => navigation("tab"),
    goBack: () => navigation("back"),
    goForward: () => navigation("forward"),
    isHistoryNavAvailable: () => true,
    canGoBack: () => true,
    canGoForward: () => true,
  };
}

describe("pinning in palette shell", () => {
  beforeEach(() => {
    window.localStorage.clear();
    navigation.mockClear();
    resetStore();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    resetStore();
  });

  it("clicking a pin toggle adds the id to the store's pinnedIds", async () => {
    render(wrap(<div>app</div>));
    act(() => {
      useCommandPaletteStore.getState().setOpen(true);
    });
    const pinButton = await screen.findByTestId(
      "command-palette-pin-action:app.history.open",
    );
    fireEvent.click(pinButton);
    expect(useCommandPaletteStore.getState().pinnedIds).toContain(
      "action:app.history.open",
    );
  });

  it.each([[[]], [["help:keybindings"]]])(
    "finds the keybindings row by its aliases run together, with %j pinned",
    async (pinnedIds) => {
      useCommandPaletteStore.setState({ pinnedIds });
      render(wrap(<div>app</div>));
      act(() => {
        useCommandPaletteStore.getState().setOpen(true);
      });
      fireEvent.change(await screen.findByRole("combobox"), {
        target: { value: "kbsc" },
      });
      await waitFor(() => {
        expect(
          screen
            .getAllByRole("option")
            .map((option) => option.getAttribute("data-value")),
        ).toContain("help:keybindings Open keybindings reference");
      });
    },
  );

  it("clicking pin on an already-pinned item removes it", async () => {
    useCommandPaletteStore.setState({ pinnedIds: ["action:app.history.open"] });
    render(wrap(<div>app</div>));
    act(() => {
      useCommandPaletteStore.getState().setOpen(true);
    });
    const pinButton = await screen.findByTestId(
      "command-palette-pin-action:app.history.open",
    );
    fireEvent.click(pinButton);
    expect(useCommandPaletteStore.getState().pinnedIds).not.toContain(
      "action:app.history.open",
    );
  });

  it.each([
    ["nav:epics", "Open history", "action:app.history.open", null],
    ["action:app.settings.open", "Open settings…", "nav:settings", null],
    ["history:back", "Go back", "action:nav.back", "back"],
    ["history:forward", "Go forward", "action:nav.forward", "forward"],
  ])(
    "a pin saved as %s shows as one %s row, runs it, and unpins",
    async (savedId, label, rowId, navigated) => {
      useCommandPaletteStore.setState({
        open: true,
        pinnedIds: [savedId, "theme:change"],
      });
      const palette = (
        <CommandPaletteRoot adapter={navigableRouter()}>
          <div>app</div>
        </CommandPaletteRoot>
      );
      const { unmount } = render(palette);
      const pinned = await screen.findByRole("group", { name: "Pinned" });
      expect(within(pinned).getAllByText(label)).toHaveLength(1);
      expect(screen.getAllByText(label)).toHaveLength(1);

      fireEvent.click(within(pinned).getByText(label));
      await waitFor(() => {
        expect(useCommandPaletteStore.getState().recentIds).toEqual([rowId]);
      });
      if (navigated !== null) {
        expect(navigation).toHaveBeenCalledExactlyOnceWith(navigated);
      }

      unmount();
      useCommandPaletteStore.setState({ open: true, recentIds: [] });
      render(palette);
      fireEvent.click(
        await screen.findByTestId(`command-palette-pin-${rowId}`),
      );
      expect(useCommandPaletteStore.getState().pinnedIds).toEqual([
        "theme:change",
      ]);
    },
  );

  it("shows a row pinned under both its ids once and unpins both", async () => {
    useCommandPaletteStore.setState({
      open: true,
      pinnedIds: ["nav:epics", "x:1", "action:app.history.open"],
    });
    render(wrap(<div>app</div>));
    expect(await screen.findAllByText("Open history")).toHaveLength(1);
    fireEvent.click(
      screen.getByTestId("command-palette-pin-action:app.history.open"),
    );
    expect(useCommandPaletteStore.getState().pinnedIds).toEqual(["x:1"]);
  });

  it("pins again once a row pinned under two ids gives one up", async () => {
    useCommandPaletteStore.setState({
      open: true,
      pinnedIds: ["nav:epics", "action:app.history.open", "x:1", "x:2", "x:3"],
    });
    render(wrap(<div>app</div>));
    fireEvent.click(
      await screen.findByTestId("command-palette-pin-nav:settings"),
    );
    expect(useCommandPaletteStore.getState().pinnedIds).toEqual([
      "nav:epics",
      "x:1",
      "x:2",
      "x:3",
      "nav:settings",
    ]);
  });

  it("offers pins with no row for unpinning once they block a pin", async () => {
    useCommandPaletteStore.setState({
      open: true,
      pinnedIds: [
        "nav:epics",
        "composer:switch-provider",
        "epic:1",
        "bot:task-2:chat",
        "x:4",
      ],
      query: "settings",
    });
    render(wrap(<div>app</div>));
    const settingsPin = await screen.findByTestId(
      "command-palette-pin-nav:settings",
    );
    expect(screen.queryByText(/^Unpin/)).toBeNull();

    fireEvent.click(settingsPin);
    const missing = await screen.findByRole("group", {
      name: "Pinned, not available here",
    });
    // The search that found the row to pin does not hide the way to make room.
    expect(
      within(missing)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      "Unpin Change provider…",
      "Unpin a task",
      "Unpin a bot",
      "Unpin a command",
    ]);
    fireEvent.click(within(missing).getByText("Unpin a task"));
    expect(useCommandPaletteStore.getState().open).toBe(true);
    fireEvent.click(screen.getByTestId("command-palette-pin-nav:settings"));
    expect(useCommandPaletteStore.getState().pinnedIds).toEqual([
      "nav:epics",
      "composer:switch-provider",
      "bot:task-2:chat",
      "x:4",
      "nav:settings",
    ]);
  });

  it("offers them too when another window took the last slot", async () => {
    let refuse: (operation: PreferenceOperation, reason: string) => void = () =>
      undefined;
    vi.spyOn(preferenceStorage, "subscribeRefusals").mockImplementation(
      (_key, listener) => {
        refuse = listener;
        return () => undefined;
      },
    );
    useCommandPaletteStore.setState({
      open: true,
      pinnedIds: ["x:1", "x:2", "x:3", "x:4", "x:5"],
    });
    render(wrap(<div>app</div>));
    await screen.findByTestId("command-palette-pin-nav:settings");

    act(() => {
      refuse(
        { kind: "list-add", list: "palette-pins", item: "nav:settings" },
        LIST_FULL,
      );
    });

    const missing = await screen.findByRole("group", {
      name: "Pinned, not available here",
    });
    expect(within(missing).getAllByRole("option")).toHaveLength(5);
  });

  it("pin action does not dispatch the underlying command", async () => {
    render(wrap(<div>app</div>));
    act(() => {
      useCommandPaletteStore.getState().setOpen(true);
    });
    const pinButton = await screen.findByTestId(
      "command-palette-pin-action:app.history.open",
    );
    fireEvent.click(pinButton);
    // Palette stays open - dispatch closes on success. Pin alone
    // must not close.
    expect(useCommandPaletteStore.getState().open).toBe(true);
  });

  it.each(["{Enter}", " "])(
    "%j on a focused pin pins or unpins its own row, runs nothing, and keeps the focus",
    async (key) => {
      const user = userEvent.setup();
      useCommandPaletteStore.setState({
        open: true,
        pinnedIds: ["action:app.history.open", "nav:settings"],
      });
      render(wrap(<div>app</div>));
      const pinOf = (id: string) =>
        screen.getByTestId(`command-palette-pin-${id}`);
      await screen.findByTestId("command-palette-pin-nav:settings");
      // Another row than the pin's is the selected one.
      const selected = screen.getAllByRole("option", { selected: true });
      expect(selected).toHaveLength(1);
      expect(selected[0].contains(pinOf("nav:settings"))).toBe(false);

      pinOf("nav:settings").focus();
      await user.keyboard(key);

      const state = useCommandPaletteStore.getState();
      expect(state.pinnedIds).toEqual(["action:app.history.open"]);
      expect(state.open).toBe(true);
      expect(state.recentIds).toEqual([]);
      await waitFor(() =>
        expect(document.activeElement).toBe(pinOf("nav:settings")),
      );

      await user.keyboard(key);
      expect(useCommandPaletteStore.getState().pinnedIds).toEqual([
        "action:app.history.open",
        "nav:settings",
      ]);
    },
  );
});
