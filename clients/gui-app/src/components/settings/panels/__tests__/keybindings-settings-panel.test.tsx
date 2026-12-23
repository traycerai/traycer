import { MobileStripFormScope } from "@/components/layout/tabs/mobile-strip-form-scope";
import { setMobileApp, setPhoneLayoutOnly } from "@/lib/mobile-app";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeybindingsSettingsPanel } from "@/components/settings/panels/keybindings-settings-panel";
import { getDefaultBindings } from "@/lib/keybindings/actions";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { GLOBAL_SHORTCUT_DEFAULT_CHORDS } from "@traycer-clients/shared/keybindings/global-shortcuts";
import type {
  DesktopGlobalShortcutsBridge,
  GlobalShortcutIntent,
  GlobalShortcutStatus,
} from "@/lib/windows/types";

// This suite exercises the real `KeybindingsSettingsPanel`, real
// `ChordCaptureCore`/`ChordCaptureInput`, and the real `useKeybindingStore` -
// per this repo's testing philosophy (clients/gui-app/AGENTS.md), only the
// actual external boundary (the desktop bridge, via `useSummonHotkey`) is
// mocked.
const platformMock = vi.hoisted(() => ({ isMac: false }));
vi.mock("@/lib/keybindings/platform", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/keybindings/platform")>();
  return { ...actual, isMac: () => platformMock.isMac };
});

interface SummonHotkeyMockState {
  bridge: DesktopGlobalShortcutsBridge | null;
  status: GlobalShortcutStatus | null;
}

const summonHotkeyMock = vi.hoisted((): { current: SummonHotkeyMockState } => ({
  current: { bridge: null, status: null },
}));

vi.mock("@/hooks/runner/use-summon-hotkey", () => ({
  useSummonHotkey: () => summonHotkeyMock.current,
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

function makeStatus(
  overrides: Partial<GlobalShortcutStatus>,
): GlobalShortcutStatus {
  return {
    id: "summon",
    intent: { enabled: true, chord: null },
    effectiveChord: "mod+shift+space",
    status: "registered",
    ...overrides,
  };
}

function makeBridge(
  set: (
    id: string,
    intent: GlobalShortcutIntent,
  ) => Promise<GlobalShortcutStatus>,
): DesktopGlobalShortcutsBridge {
  return {
    getSnapshot: vi.fn(),
    set: vi.fn(set),
    onChange: vi.fn(() => ({ dispose: () => undefined })),
  };
}

/**
 * A row here is a promise that its chord does something, and it is bindable -
 * so an action whose handler is gated on a setting must not be listed while
 * that setting is off, or the user can assign a chord to nothing. Same rule the
 * command palette applies to the same action.
 */
describe("KeybindingsSettingsPanel - flag-gated actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    platformMock.isMac = false;
    useKeybindingStore.setState({ bindings: getDefaultBindings() });
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
    summonHotkeyMock.current = { bridge: null, status: null };
  });

  afterEach(() => {
    cleanup();
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  });

  it("narrows the list to a search, and Clear search brings it back", () => {
    renderPanel();
    const search = screen.getByRole("searchbox", { name: "Search shortcuts" });

    fireEvent.change(search, { target: { value: "command palette" } });
    expect(screen.queryByText("New task")).toBeNull();

    fireEvent.change(search, { target: { value: "zzz" } });
    expect(screen.getByText("No shortcuts match")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByText("New task")).not.toBeNull();
  });

  it("omits Go to Home while the Home tab is off", () => {
    renderPanel();

    expect(screen.queryByText("Go to Home")).toBeNull();
  });

  it("lists Go to Home once the Home tab is on", () => {
    useLayoutStore.getState().setRegionValues("homeTab", { shown: "shown" });

    renderPanel();

    expect(screen.getByText("Go to Home")).not.toBeNull();
  });

  it("omits Collapse the task list while the tabs are at the top", () => {
    useLayoutStore.setState({
      arrangement: {
        ...useLayoutStore.getState().arrangement,
        tabStripPlacement: "top",
      },
    });
    renderPanel();

    expect(screen.queryByText("Collapse the task list")).toBeNull();
  });

  it.each([{ placement: "left" as const }, { placement: "right" as const }])(
    "lists Collapse the task list once the tabs are at the side ($placement)",
    ({ placement }) => {
      useLayoutStore.setState({
        arrangement: {
          ...useLayoutStore.getState().arrangement,
          tabStripPlacement: placement,
        },
      });

      renderPanel();

      expect(screen.getByText("Collapse the task list")).not.toBeNull();
    },
  );
});

describe("KeybindingsSettingsPanel - Global shortcuts (T2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    platformMock.isMac = false;
    useKeybindingStore.setState({ bindings: getDefaultBindings() });
    summonHotkeyMock.current = { bridge: null, status: null };
  });

  afterEach(() => {
    cleanup();
  });

  it("does not render the Global shortcuts section when the desktop bridge is absent", () => {
    renderPanel();

    expect(screen.queryByText("Global shortcuts")).toBeNull();
  });

  it("renders the Global shortcuts section when the desktop bridge is present", () => {
    summonHotkeyMock.current = {
      bridge: makeBridge(() => Promise.resolve(makeStatus({}))),
      status: makeStatus({}),
    };

    renderPanel();

    expect(screen.getByText("Global shortcuts")).toBeTruthy();
    expect(screen.getByText("Summon Traycer")).toBeTruthy();
  });

  // A disabled/dormant summon chord doesn't reserve itself in the
  // renderer conflict map, so a renderer action can claim the same chord
  // while summon is off. Re-enabling must not silently let the OS chord
  // swallow that renderer binding.
  it("blocks enabling summon when a renderer action already holds the same chord, and never calls bridge.set", () => {
    useKeybindingStore.setState({
      bindings: { ...getDefaultBindings(), "epic.new": "mod+shift+space" },
    });
    const set = vi.fn(() => Promise.resolve(makeStatus({})));
    summonHotkeyMock.current = {
      bridge: makeBridge(set),
      status: makeStatus({
        intent: { enabled: false, chord: null },
        status: "disabled",
        effectiveChord: "mod+shift+space",
      }),
    };

    renderPanel();
    fireEvent.click(
      screen.getByRole("switch", { name: "Enable summon shortcut" }),
    );

    expect(set).not.toHaveBeenCalled();
    expect(
      screen.getByText("Already used by “New task”. Press different keys."),
    ).toBeTruthy();
  });

  // Only the switch used to be gated on `mutation.isPending`; the
  // capture control must be gated too, or a user could fire an overlapping
  // rebind while a set-invoke is already in flight.
  it("disables every mutation trigger while a summon mutation is pending", async () => {
    const pendingSet: {
      release: ((status: GlobalShortcutStatus) => void) | null;
    } = { release: null };
    const set = vi.fn(
      () =>
        new Promise<GlobalShortcutStatus>((resolve) => {
          pendingSet.release = resolve;
        }),
    );
    summonHotkeyMock.current = {
      bridge: makeBridge(set),
      status: makeStatus({}),
    };

    renderPanel();
    fireEvent.click(
      screen.getByRole("switch", { name: "Enable summon shortcut" }),
    );

    await waitFor(() => {
      expect(set).toHaveBeenCalledTimes(1);
    });
    expect(
      screen.getByRole<HTMLButtonElement>("switch", {
        name: "Enable summon shortcut",
      }).disabled,
    ).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>("button", {
        name: "Change the summon shortcut",
      }).disabled,
    ).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>("button", {
        name: "Reset all to defaults…",
      }).disabled,
    ).toBe(true);
    expect(screen.getByTestId("summon-hotkey-pending-indicator")).toBeTruthy();
    expect(
      screen.getByTestId("reset-keybindings-pending-indicator"),
    ).toBeTruthy();

    pendingSet.release?.(
      makeStatus({
        intent: { enabled: false, chord: null },
        status: "disabled",
      }),
    );
    await waitFor(() => {
      expect(
        screen.getByRole<HTMLButtonElement>("switch", {
          name: "Enable summon shortcut",
        }).disabled,
      ).toBe(false);
      expect(
        screen.getByRole<HTMLButtonElement>("button", {
          name: "Reset all to defaults…",
        }).disabled,
      ).toBe(false);
    });
  });

  // The summon mutation is lifted so "Reset all to defaults…" can share
  // it - a disabled/customized summon chord must reset alongside the
  // renderer bindings the button visually sits below.
  it("resets the summon shortcut to defaults alongside renderer bindings on 'Reset all to defaults'", async () => {
    useKeybindingStore.setState({
      bindings: { ...getDefaultBindings(), "epic.new": "mod+alt+z" },
    });
    const set = vi.fn(() => Promise.resolve(makeStatus({})));
    summonHotkeyMock.current = {
      bridge: makeBridge(set),
      status: makeStatus({
        intent: { enabled: false, chord: "mod+alt+q" },
        status: "disabled",
        effectiveChord: "mod+alt+q",
      }),
    };

    renderPanel();
    fireEvent.click(
      screen.getByRole("button", { name: "Reset all to defaults…" }),
    );

    expect(useKeybindingStore.getState().bindings["epic.new"]).toBe(
      "mod+alt+z",
    );
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Cancel" }),
    );
    expect(
      screen.getByText(
        "Your custom shortcuts will be lost. Traycer will try to turn on Summon Traycer with its default shortcut.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reset shortcuts" }));
    expect(useKeybindingStore.getState().bindings["epic.new"]).toBe(
      getDefaultBindings()["epic.new"],
    );
    await waitFor(() => {
      expect(set).toHaveBeenCalledWith("summon", {
        enabled: true,
        chord: null,
      });
    });
  });

  // A bare-key global registration would swallow ordinary typing
  // system-wide, so the global row rejects modifierless captures - but that
  // restriction is scoped to the global row only; a regular renderer action
  // must still accept a bare-key binding exactly as before.
  it("rejects a modifierless capture on the global row but still allows one on a regular renderer action", () => {
    const set = vi.fn(() => Promise.resolve(makeStatus({})));
    summonHotkeyMock.current = {
      bridge: makeBridge(set),
      status: makeStatus({}),
    };

    renderPanel();

    fireEvent.click(
      screen.getByRole("button", { name: "Change the summon shortcut" }),
    );
    fireEvent.keyDown(window, { code: "KeyA", key: "a" });

    expect(set).not.toHaveBeenCalled();
    expect(
      screen.getByText(
        "Global shortcuts need at least one modifier key, such as Ctrl or Shift.",
      ),
    ).toBeTruthy();

    // Close the global row's still-open capture session before opening a
    // second one, so only one keydown listener is live for the next press.
    fireEvent.click(
      screen.getByRole("button", {
        name: "Recording a new shortcut for the summon shortcut",
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Change New task" }));
    fireEvent.keyDown(window, { code: "KeyB", key: "b" });

    expect(useKeybindingStore.getState().bindings["epic.new"]).toBe("b");
  });

  // Capturing a GLOBAL chord checks against every renderer
  // binding - a global shortcut swallows its chord system-wide before any
  // renderer listener sees it, so any overlap is a real conflict. This never
  // exercised the actual `externalReserved`/`checkConflict` wiring on the
  // global row's capture control before - only the enable-path and reset
  // did. Must fail if that wiring is removed.
  it("blocks the global row's capture when a renderer action already holds the candidate chord, and never calls bridge.set", () => {
    useKeybindingStore.setState({
      bindings: { ...getDefaultBindings(), "epic.new": "mod+alt+g" },
    });
    const set = vi.fn(() => Promise.resolve(makeStatus({})));
    summonHotkeyMock.current = {
      bridge: makeBridge(set),
      status: makeStatus({}),
    };

    renderPanel();
    fireEvent.click(
      screen.getByRole("button", { name: "Change the summon shortcut" }),
    );
    fireEvent.keyDown(window, {
      code: "KeyG",
      key: "g",
      ctrlKey: true,
      altKey: true,
    });

    expect(set).not.toHaveBeenCalled();
    expect(
      screen.getByText("Already used by “New task”. Press different keys."),
    ).toBeTruthy();
  });

  // The global chord is reserved by persisted INTENT,
  // not live OS status - a chord the user intends enabled stays reserved even
  // while the OS currently rejects it (it will register on a later launch).
  // This is the specific regression check for the fix in
  // `chord-capture-input.tsx`: it must fail if the reservation goes back to
  // being gated on `status === "registered"` instead of `intent.enabled`.
  it("blocks a renderer capture against the global chord while intent is enabled even when the OS status is rejected (not registered)", () => {
    summonHotkeyMock.current = {
      bridge: makeBridge(() => Promise.resolve(makeStatus({}))),
      status: makeStatus({
        intent: { enabled: true, chord: "mod+alt+h" },
        effectiveChord: "mod+alt+h",
        status: "rejected",
      }),
    };

    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Change New task" }));
    fireEvent.keyDown(window, {
      code: "KeyH",
      key: "h",
      ctrlKey: true,
      altKey: true,
    });

    expect(useKeybindingStore.getState().bindings["epic.new"]).toBe(
      getDefaultBindings()["epic.new"],
    );
    expect(
      screen.getByText(
        "Already used by Summon Traycer (global shortcut). Press different keys.",
      ),
    ).toBeTruthy();
  });

  // `ChordCaptureCore` handles Backspace by calling `onClear()` directly
  // without checking what "clear" resolves to. The global row's clear
  // persists `chord: null`, which means the enabled DEFAULT chord becomes
  // live - so Backspace must run the same duplicate check against that
  // default chord (`clearResolvesTo`) before committing. Must fail if that
  // wiring is removed.
  it("blocks Backspace-to-default on the global row when a renderer action holds the default chord, then succeeds once that binding is gone", async () => {
    useKeybindingStore.setState({
      bindings: {
        ...getDefaultBindings(),
        "epic.new": GLOBAL_SHORTCUT_DEFAULT_CHORDS.summon,
      },
    });
    const set = vi.fn(() => Promise.resolve(makeStatus({})));
    summonHotkeyMock.current = {
      bridge: makeBridge(set),
      status: makeStatus({
        intent: { enabled: true, chord: "ctrl+alt+q" },
        effectiveChord: "ctrl+alt+q",
        status: "registered",
      }),
    };

    renderPanel();
    fireEvent.click(
      screen.getByRole("button", { name: "Change the summon shortcut" }),
    );
    fireEvent.keyDown(window, { key: "Backspace" });

    expect(set).not.toHaveBeenCalled();
    expect(
      screen.getByText("Already used by “New task”. Press different keys."),
    ).toBeTruthy();

    // Close the still-open (blocked) capture session, remove the colliding
    // renderer binding, then re-arm and retry - this time nothing reserves
    // the default chord, so clearing to it should succeed.
    fireEvent.click(
      screen.getByRole("button", {
        name: "Recording a new shortcut for the summon shortcut",
      }),
    );
    act(() => {
      useKeybindingStore.setState({
        bindings: { ...getDefaultBindings(), "epic.new": null },
      });
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Change the summon shortcut" }),
    );
    fireEvent.keyDown(window, { key: "Backspace" });

    await waitFor(() => {
      expect(set).toHaveBeenCalledWith("summon", {
        enabled: true,
        chord: null,
      });
    });
  });
});

describe("the collapse row in the installed app", () => {
  afterEach(() => {
    document.getElementById("root")?.remove();
    setMobileApp(false);
    setPhoneLayoutOnly(false);
  });

  it("shows only where the expanded strip fits, read from the window's scope", () => {
    setMobileApp(true);
    setPhoneLayoutOnly(true);
    const rowAt = (width: number): HTMLElement | null => {
      document.getElementById("root")?.remove();
      const root = document.createElement("div");
      root.id = "root";
      root.getBoundingClientRect = () => new DOMRect(0, 0, width, 402);
      document.body.append(root);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      const view = render(
        <MobileStripFormScope>
          <QueryClientProvider client={queryClient}>
            <KeybindingsSettingsPanel />
          </QueryClientProvider>
        </MobileStripFormScope>,
      );
      const row = screen.queryByText("Collapse the task list");
      view.unmount();
      return row;
    };

    expect(rowAt(750)).toBeNull();
    expect(rowAt(1210)).not.toBeNull();
  });
});

describe("KeybindingsSettingsPanel - browser-reserved chords", () => {
  const BROWSER_KEPT_NOTE =
    "The browser uses this key in a tab; choose another to use it here.";

  beforeEach(() => {
    vi.clearAllMocks();
    platformMock.isMac = false;
    useKeybindingStore.setState({ bindings: getDefaultBindings() });
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
    summonHotkeyMock.current = { bridge: null, status: null };
  });

  afterEach(() => {
    cleanup();
    delete (window as { runnerHost?: unknown }).runnerHost;
    useKeybindingStore.setState({ bindings: getDefaultBindings() });
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  });

  it("keeps the reserved chord on New task with the browser note, omits the note on non-reserved rows, and clears the note after rebinding", () => {
    renderPanel();

    const newTaskRow = screen.getByText("New task").closest("li");
    if (newTaskRow === null) throw new Error("expected New task row");
    expect(
      within(newTaskRow).getByText(formatChordForDisplay("mod+n")),
    ).not.toBeNull();
    expect(within(newTaskRow).getByText(BROWSER_KEPT_NOTE)).not.toBeNull();
    const newTaskRebindButton = screen.getByRole("button", {
      name: "Change New task",
    });
    const noteId = newTaskRebindButton.getAttribute("aria-describedby");
    expect(noteId).not.toBeNull();
    expect(
      noteId === null ? null : document.getElementById(noteId)?.textContent,
    ).toBe(BROWSER_KEPT_NOTE);

    const historyRow = screen.getByText("Open history").closest("li");
    if (historyRow === null) throw new Error("expected Open history row");
    expect(within(historyRow).queryByText(BROWSER_KEPT_NOTE)).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Change Open history" })
        .getAttribute("aria-describedby"),
    ).toBeNull();

    act(() => {
      useKeybindingStore.getState().setBinding("epic.new", "mod+shift+e");
    });

    expect(within(newTaskRow).queryByText(BROWSER_KEPT_NOTE)).toBeNull();
    expect(newTaskRebindButton.getAttribute("aria-describedby")).toBeNull();
  });

  it("shows no browser-reserved note anywhere on desktop", () => {
    (window as { runnerHost?: unknown }).runnerHost = {};

    renderPanel();

    expect(screen.queryByText(BROWSER_KEPT_NOTE)).toBeNull();
  });
});

function renderPanel(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <KeybindingsSettingsPanel />
    </QueryClientProvider>,
  );
}

describe("KeybindingsSettingsPanel - an unbound row", () => {
  beforeEach(() => {
    platformMock.isMac = false;
    useKeybindingStore.setState({ bindings: getDefaultBindings() });
    summonHotkeyMock.current = { bridge: null, status: null };
  });

  afterEach(() => cleanup());

  it("offers to add a shortcut, and records from the keyboard", async () => {
    const user = userEvent.setup();
    renderPanel();

    screen
      .getByRole("button", { name: "Add shortcut for Go to next unread" })
      .focus();
    await user.keyboard("{Enter}");

    expect(
      screen.getByRole("button", {
        name: "Recording a new shortcut for Go to next unread",
      }),
    ).toBeTruthy();
  });
});
