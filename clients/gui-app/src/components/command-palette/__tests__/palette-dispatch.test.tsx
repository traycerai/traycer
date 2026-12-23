import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { startNewTask } from "@/components/task-bots/new-conversation-actions";
import { CommandPaletteRoot } from "@/providers/command-palette-provider";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { getDefaultBindings } from "@/lib/keybindings/actions";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import { useCommandPaletteStore } from "@/stores/command-palette/command-palette-store";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import { useSettingsStore } from "@/stores/settings/settings-store";

vi.mock(
  "@/components/task-bots/new-conversation-actions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/new-conversation-actions")
    >()),
    startNewTask: vi.fn(),
  }),
);

interface RouterCalls {
  settingsSection: Array<string>;
  epicList: number;
}

function buildRouter(calls: RouterCalls): KeybindingRouter {
  return {
    getPathname: () => "/",
    navigateHome: () => undefined,
    navigateSettings: () => undefined,
    navigateToEpic: () => undefined,
    navigateToEpicTab: () => undefined,
    navigateToEpicList: () => {
      calls.epicList += 1;
    },
    navigateSettingsSection: (sectionId) => {
      calls.settingsSection.push(sectionId);
    },
    navigateToTabIntent: () => undefined,
    goBack: () => undefined,
    goForward: () => undefined,
    isHistoryNavAvailable: () => false,
    canGoBack: () => false,
    canGoForward: () => false,
  };
}

function wrap(router: KeybindingRouter, children: ReactNode): ReactNode {
  return <CommandPaletteRoot adapter={router}>{children}</CommandPaletteRoot>;
}

function resetStores(): void {
  useCommandPaletteStore.setState({
    open: false,
    query: "",
    recentIds: [],
    pinnedIds: [],
  });
  useKeybindingStore.setState({ bindings: getDefaultBindings() });
  useSettingsStore.getState().setTheme("system");
}

describe("CommandPalette dispatch", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetStores();
  });

  afterEach(() => {
    cleanup();
    resetStores();
  });

  it("selecting New task starts a new task as the task list's New task does, with no plain draft opened", async () => {
    vi.mocked(startNewTask).mockClear();
    const navigated: unknown[] = [];
    const router: KeybindingRouter = {
      ...buildRouter({ settingsSection: [], epicList: 0 }),
      navigateToTabIntent: (intent) => {
        navigated.push(intent);
      },
    };
    render(wrap(router, <div>app</div>));
    act(() => {
      useCommandPaletteStore.getState().setOpen(true);
    });

    fireEvent.click(await screen.findByText("New task"));

    await waitFor(() => {
      expect(startNewTask).toHaveBeenCalledTimes(1);
    });
    expect(startNewTask).toHaveBeenCalledWith({
      replace: false,
    });
    expect(navigated).toEqual([]);
  });

  it("selecting a theme sub-page item flips the theme and records the use", async () => {
    const router = buildRouter({ settingsSection: [], epicList: 0 });
    render(wrap(router, <div>app</div>));
    act(() => {
      useCommandPaletteStore.getState().setOpen(true);
    });
    // Theme lives inside a sub-page - click the root entry first.
    fireEvent.click(await screen.findByText("Change theme…"));
    fireEvent.click(await screen.findByText("Dark"));
    await waitFor(() => {
      expect(useCommandPaletteStore.getState().recentIds[0]).toBe("theme:dark");
    });
    expect(useSettingsStore.getState().theme).toBe("dark");
    expect(useCommandPaletteStore.getState().open).toBe(false);
  });

  it("reports opening Settings when a section is chosen from the palette", async () => {
    const track = vi.spyOn(Analytics.getInstance(), "track");
    render(
      wrap(buildRouter({ settingsSection: [], epicList: 0 }), <div>app</div>),
    );
    act(() => {
      useCommandPaletteStore.getState().setOpen(true);
    });
    fireEvent.click(await screen.findByText("Open settings…"));
    fireEvent.click(await screen.findByText("Permissions"));
    expect(track).toHaveBeenCalledExactlyOnceWith(
      AnalyticsEvent.CommandExecuted,
      { command: "open_settings", source: "command_palette" },
    );
    track.mockRestore();
  });

  it("selecting the keybindings help item deep-links to the settings section", async () => {
    const calls: RouterCalls = { settingsSection: [], epicList: 0 };
    const router = buildRouter(calls);
    render(wrap(router, <div>app</div>));
    act(() => {
      useCommandPaletteStore.getState().setOpen(true);
    });
    const row = await screen.findByText("Open keybindings reference");
    fireEvent.click(row);
    await waitFor(() => {
      expect(calls.settingsSection).toEqual(["keybindings"]);
    });
  });

  it("renders the Recent group at the top when a recent id is set and the query is empty", async () => {
    const router = buildRouter({ settingsSection: [], epicList: 0 });
    render(wrap(router, <div>app</div>));
    // Use a root-level id so the recents bucket resolves through
    // the pool; sub-page leaf ids don't appear at the root.
    useCommandPaletteStore.setState({ recentIds: ["action:app.history.open"] });
    act(() => {
      useCommandPaletteStore.getState().setOpen(true);
    });
    // Heading text comes from the "Recent" group label.
    expect(await screen.findByText("Recent")).not.toBeNull();
  });
});
