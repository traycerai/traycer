import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { CommandPaletteRoot } from "@/providers/command-palette-provider";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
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

describe("pinning in palette shell", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetStore();
  });

  afterEach(() => {
    cleanup();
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
    fireEvent.pointerDown(pinButton);
    expect(useCommandPaletteStore.getState().pinnedIds).toContain(
      "action:app.history.open",
    );
  });

  it("clicking pin on an already-pinned item removes it", async () => {
    useCommandPaletteStore.setState({ pinnedIds: ["action:app.history.open"] });
    render(wrap(<div>app</div>));
    act(() => {
      useCommandPaletteStore.getState().setOpen(true);
    });
    const pinButton = await screen.findByTestId(
      "command-palette-pin-action:app.history.open",
    );
    fireEvent.pointerDown(pinButton);
    expect(useCommandPaletteStore.getState().pinnedIds).not.toContain(
      "action:app.history.open",
    );
  });

  it.each([
    ["nav:epics", "Open history", "action:app.history.open"],
    ["action:app.settings.open", "Open settings…", "nav:settings"],
    ["history:back", "Go back", "action:nav.back"],
    ["history:forward", "Go forward", "action:nav.forward"],
  ])(
    "a pin saved as %s shows as one %s row, runs it, and unpins",
    async (savedId, label, rowId) => {
      useCommandPaletteStore.setState({
        open: true,
        pinnedIds: [savedId, "theme:change"],
      });
      const palette = (
        <CommandPaletteRoot
          adapter={{ ...noopRouter(), isHistoryNavAvailable: () => true }}
        >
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

      unmount();
      useCommandPaletteStore.setState({ open: true, recentIds: [] });
      render(palette);
      fireEvent.pointerDown(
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
    fireEvent.pointerDown(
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
    fireEvent.pointerDown(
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
      pinnedIds: ["nav:epics", "x:1", "x:2", "x:3", "x:4"],
    });
    render(wrap(<div>app</div>));
    const settingsPin = await screen.findByTestId(
      "command-palette-pin-nav:settings",
    );
    expect(screen.queryByText("Unpin command")).toBeNull();

    fireEvent.pointerDown(settingsPin);
    const missing = await screen.findByRole("group", {
      name: "Pinned, not available here",
    });
    expect(within(missing).getAllByRole("option")).toHaveLength(4);
    fireEvent.click(within(missing).getAllByText("Unpin command")[1]);
    expect(useCommandPaletteStore.getState().open).toBe(true);
    fireEvent.pointerDown(
      screen.getByTestId("command-palette-pin-nav:settings"),
    );
    expect(useCommandPaletteStore.getState().pinnedIds).toEqual([
      "nav:epics",
      "x:1",
      "x:3",
      "x:4",
      "nav:settings",
    ]);
  });

  it("pin action does not dispatch the underlying command", async () => {
    render(wrap(<div>app</div>));
    act(() => {
      useCommandPaletteStore.getState().setOpen(true);
    });
    const pinButton = await screen.findByTestId(
      "command-palette-pin-action:app.history.open",
    );
    fireEvent.pointerDown(pinButton);
    // Palette stays open - dispatch closes on success. Pin alone
    // must not close.
    expect(useCommandPaletteStore.getState().open).toBe(true);
  });
});
