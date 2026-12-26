import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  CommandPaletteShell,
  RootView,
  type PaletteRootListProps,
} from "@/components/command-palette/command-palette-shell";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostReadinessControllerContext,
  useHostReadinessController,
} from "@/components/layout/host-readiness-controller-context";
import { MobileStripFormScope } from "@/components/layout/tabs/mobile-strip-form-scope";
import { actionsSource } from "@/lib/commands/sources/actions.source";
import { useLandingNewTabAvailability } from "@/components/home/terminal-panel/landing-new-tab-availability";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import { ACTION_META, getDefaultBindings } from "@/lib/keybindings/actions";
import { registerDynamicActionHandler } from "@/lib/keybindings/dispatch";
import { useCommandPaletteStore } from "@/stores/command-palette/command-palette-store";
import { setMobileApp, setPhoneLayoutOnly } from "@/lib/mobile-app";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";
import { seedActiveEpicTabInTabsStore } from "@/stores/tabs/test-support/tabs-store-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";

function ctx(): CommandContext {
  return {
    pathname: "/",
    router: {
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
    },
    activeTabId: null,
    activeEpicId: null,
    focusedComposerKind: null,
    targetGroupId: null,
  };
}

function captureItems(): ReadonlyArray<CommandItem> {
  let captured: ReadonlyArray<CommandItem> = [];
  function Probe() {
    captured = actionsSource.useItems(ctx());
    return null;
  }
  render(<Probe />);
  return captured;
}

function LandingActionsRoot(props: PaletteRootListProps) {
  const items = actionsSource.useItems(props.ctx);
  return <RootView {...props} items={items} loading={false} />;
}

/** The real scope and width rule, in the installed app, at a `#root` width. */
function captureItemsInInstalledApp(
  contentWidthPx: number,
): ReadonlyArray<CommandItem> {
  const root = document.createElement("div");
  root.id = "root";
  root.getBoundingClientRect = () => new DOMRect(0, 0, contentWidthPx, 402);
  document.body.append(root);
  let captured: ReadonlyArray<CommandItem> = [];
  function Probe() {
    captured = actionsSource.useItems(ctx());
    return null;
  }
  render(
    <MobileStripFormScope>
      <Probe />
    </MobileStripFormScope>,
  );
  root.remove();
  return captured;
}

describe("actionsSource", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useKeybindingStore.setState({ bindings: getDefaultBindings() });
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
    useLayoutStore.getState().setRegionValues("homeTab", { shown: "hidden" });
    useSelectionAuthorityStore.getState().reset();
    useLandingNewTabAvailability.setState(null);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
  });

  afterEach(() => {
    cleanup();
    useCommandPaletteStore.setState({
      open: false,
      query: "",
      pinnedIds: [],
      recentIds: [],
    });
    setMobileApp(false);
    setPhoneLayoutOnly(false);
    useKeybindingStore.setState({ bindings: getDefaultBindings() });
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
    useLayoutStore.getState().setRegionValues("homeTab", { shown: "hidden" });
    useSelectionAuthorityStore.getState().reset();
    useLandingNewTabAvailability.setState(null);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
  });

  it.each([
    { id: "app.terminal.new", label: "New terminal" },
    { id: "app.browser.new", label: "New browser tab" },
  ] as const)(
    "ignores click and Enter on the rendered landing $label action with zero ready leases",
    ({ id, label }) => {
      const dispatched = vi.fn();
      onTestFinished(registerDynamicActionHandler(id, dispatched));
      mountTestSelectionAuthority({ hosts: [] });
      useLandingNewTabAvailability.setState({
        terminalDisabled: true,
        browserDisabled: true,
      });
      useCommandPaletteStore.setState({
        open: true,
        query: label,
        pinnedIds: [],
        recentIds: [],
      });
      render(
        <TooltipProvider>
          <CommandPaletteShell ctx={ctx()} RootList={LandingActionsRoot} />
        </TooltipProvider>,
      );

      const option = screen.getByRole("option", { name: new RegExp(label) });
      expect(option.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(option);
      fireEvent.keyDown(
        screen.getByRole("combobox", { name: "Search commands" }),
        {
          key: "Enter",
          code: "Enter",
        },
      );
      expect(dispatched).not.toHaveBeenCalled();
      expect(useCommandPaletteStore.getState().recentIds).toEqual([]);
      expect(useCommandPaletteStore.getState().open).toBe(true);
    },
  );

  it("updates the open palette's terminal action as a staged terminal becomes unavailable", () => {
    mountTestSelectionAuthority({ hosts: [] });
    useLandingNewTabAvailability.setState({
      terminalDisabled: false,
      browserDisabled: true,
    });
    let captured: ReadonlyArray<CommandItem> = [];
    function PaletteItems() {
      captured = actionsSource.useItems(ctx());
      return null;
    }
    render(<PaletteItems />);

    const terminalAction = () =>
      captured.find((item) => item.actionId === "app.terminal.new");
    expect(terminalAction()?.disabled).toBeUndefined();

    act(() => {
      useLandingNewTabAvailability.setState({
        terminalDisabled: true,
        browserDisabled: true,
      });
    });

    expect(terminalAction()?.disabled).toBe(true);
  });

  it("disables app.terminal.new and app.browser.new (including readDisabled) only on the Start page while startPageAwaitingHost is true", () => {
    mountTestSelectionAuthority({
      hosts: [
        { hostId: "h1", kind: "local", teamOwned: false, route: "relay" },
      ],
      localHostId: "h1",
      readyComputers: ["h1"],
    });
    useLandingNewTabAvailability.setState({
      terminalDisabled: false,
      browserDisabled: false,
    });
    let captured: ReadonlyArray<CommandItem> = [];

    function ActionsHostLatches(props: {
      readonly startPageAwaitingHost: boolean;
      readonly children: ReactNode;
    }): ReactNode {
      const base = useHostReadinessController();
      return (
        <HostReadinessControllerContext.Provider
          value={{
            ...base,
            startPageAwaitingHost: props.startPageAwaitingHost,
            hasBeenDefaultHostReady: !props.startPageAwaitingHost,
          }}
        >
          {props.children}
        </HostReadinessControllerContext.Provider>
      );
    }

    function PaletteItems(): ReactNode {
      captured = actionsSource.useItems(ctx());
      return null;
    }

    const view = render(
      <ActionsHostLatches startPageAwaitingHost>
        <PaletteItems />
      </ActionsHostLatches>,
    );

    const terminalItem = () =>
      captured.find((item) => item.id === "action:app.terminal.new");
    const browserItem = () =>
      captured.find((item) => item.id === "action:app.browser.new");
    const newTabStates = () =>
      [terminalItem(), browserItem()].map((item) => ({
        disabled: item?.disabled,
        read: item?.readDisabled?.(),
      }));
    const blocked = { disabled: true, read: true };
    const offered = { disabled: undefined, read: false };

    expect(newTabStates()).toStrictEqual([blocked, blocked]);

    const epicTab = { kind: "epic", id: "epic-tab-1" } as const;
    act(() => {
      useTabsStore.getState().ensurePresent(epicTab);
      useTabsStore.getState().focusRef(epicTab);
    });

    expect(newTabStates()).toStrictEqual([offered, offered]);

    const draftTab = { kind: "draft", id: "draft-tab-1" } as const;
    act(() => {
      useTabsStore.getState().ensurePresent(draftTab);
      useTabsStore.getState().focusRef(draftTab);
    });

    expect(newTabStates()).toStrictEqual([blocked, blocked]);

    view.rerender(
      <ActionsHostLatches startPageAwaitingHost={false}>
        <PaletteItems />
      </ActionsHostLatches>,
    );

    expect(newTabStates()).toStrictEqual([offered, offered]);
  });

  it("emits one item per chord-kind action and skips digit-kind ones", () => {
    const items = captureItems();
    for (const item of items) {
      expect(item.actionId).not.toBeNull();
      if (item.actionId !== null) {
        expect(ACTION_META[item.actionId].kind).toBe("chord");
      }
    }
    const ids = items.map((item) => item.id);
    expect(ids).not.toContain("action:epic.switch.byDigit");
    expect(ids).not.toContain("action:tab.switch.byDigit");
    expect(ids).not.toContain("action:app.settings.section.byDigit");
  });

  it("skips the app.palette.open action (loop prevention)", () => {
    const ids = captureItems().map((item) => item.id);
    expect(ids).not.toContain("action:app.palette.open");
  });

  it("skips composer.drafts (owned by the context-gated composer source)", () => {
    const ids = captureItems().map((item) => item.id);
    expect(ids).not.toContain("action:composer.drafts");
  });

  it("lists the desktop-only status-bar toggle on desktop", () => {
    const ids = captureItems().map((item) => item.id);
    expect(ids).toContain("action:app.status-bar.toggle");
  });

  it("omits desktop-only actions in the installed mobile app", () => {
    setMobileApp(true);
    // Home ON, so the row this test cares most about is actually in the list:
    // the suite's default is off, and under it `app.home.open` never reached
    // the `desktopOnly` loop below - the one row whose surface most obviously
    // invites a `desktopOnly` that would take Home off the phone.
    useLayoutStore.getState().setRegionValues("homeTab", { shown: "shown" });

    const items = captureItems();
    const ids = items.map((item) => item.id);

    // The footer the toggle moves the usage controls into is never drawn on
    // the phone, and `AppShell` registers no handler there - so the row would
    // offer a command that cannot run.
    expect(ids).not.toContain("action:app.status-bar.toggle");
    for (const item of items) {
      if (item.actionId === null) continue;
      expect(ACTION_META[item.actionId].desktopOnly).toBe(false);
    }
    // The flag drops the desktop-only rows, not the source: everything else
    // still lists.
    expect(ids).toContain("action:app.settings.open");
    // Home named explicitly rather than left to the loop above. Home has a
    // SECOND gate (the layout store's `homeTab.shown`), so if it ever fell
    // out of the list the loop would go quiet about it instead of failing -
    // and `desktopOnly` is exactly the flag that would take the phone's Home
    // command away.
    expect(ids).toContain("action:app.home.open");
    expect(ACTION_META["app.home.open"].desktopOnly).toBe(false);
  });

  it("reads the live shortcut from the keybinding store", () => {
    useKeybindingStore.getState().setBinding("app.settings.open", "mod+alt+s");
    const item = captureItems().find(
      (row) => row.id === "action:app.settings.open",
    );
    expect(item).toBeDefined();
    expect(item?.shortcut).toBe("mod+alt+s");
  });

  it("reflects an unbound action with a null shortcut", () => {
    useKeybindingStore.getState().clearBinding("app.settings.open");
    const item = captureItems().find(
      (row) => row.id === "action:app.settings.open",
    );
    expect(item?.shortcut).toBeNull();
  });

  it("hides browser-reserved shortcuts in a browser tab while keeping non-reserved chords", () => {
    const items = captureItems();
    const byId = (id: string): CommandItem | undefined =>
      items.find((row) => row.id === id);

    expect(byId("action:epic.new")?.shortcut).toBeNull();
    expect(byId("action:tab.new")?.shortcut).toBeNull();
    expect(byId("action:app.history.open")?.shortcut).toBe("mod+y");
  });

  it("keeps browser-reserved shortcuts on desktop", () => {
    (window as { runnerHost?: unknown }).runnerHost = {};
    try {
      const item = captureItems().find((row) => row.id === "action:epic.new");
      expect(item?.shortcut).toBe("mod+n");
    } finally {
      delete (window as { runnerHost?: unknown }).runnerHost;
    }
  });

  // The strip's drawer was renamed from "Inbox" to "Notifications"; "inbox"
  // stays a findable synonym so a person who still thinks of it that way
  // isn't stranded by the rename.
  it("keeps 'inbox' as a findable synonym for the notifications action", () => {
    const item = captureItems().find(
      (row) => row.id === "action:app.notifications.open",
    );
    expect(item).toBeDefined();
    expect(item?.keywords).toContain("inbox");
  });

  // These act on panes and their tabs, which the assistant's screen has none of.
  it("omits the pane rows on the assistant's tab and keeps them elsewhere", () => {
    onTestFinished(() => useAuthStore.getState().setSignedOut());
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "Person", email: "p@example.test" },
        { userId: "user-1", username: "Person" },
        [],
      );
    const rows = [
      "action:tab.new",
      "action:tab.close",
      "action:group.split.horizontal",
      "action:group.split.vertical",
    ];
    const paneRowsOn = (epicId: string): ReadonlyArray<string> => {
      const tabId = useEpicCanvasStore.getState().openEpicTab(epicId, "Task");
      seedActiveEpicTabInTabsStore(tabId);
      const ids = captureItems().map((item) => item.id);
      cleanup();
      return rows.filter((row) => ids.includes(row));
    };

    expect(paneRowsOn("epic-ordinary")).toEqual(rows);
    expect(paneRowsOn(assistantTaskIdFor("user-1"))).toEqual([]);
  });

  // `isPaletteEligible` (actions.source.ts) special-cases app.home.open: its
  // dispatch handler no-ops while the Home tab is off, so a palette row that
  // does nothing would be worse than no row. Locks down both sides of that
  // gate so the row can't reappear stale while the setting is off, or stay
  // missing once it's on.
  describe("app.home.open row (gated on the layout store's homeTab.shown value)", () => {
    it("omits the row while the Home tab is off", () => {
      useLayoutStore.getState().setRegionValues("homeTab", { shown: "hidden" });
      const ids = captureItems().map((item) => item.id);
      expect(ids).not.toContain("action:app.home.open");
    });

    it("includes the row, with its live shortcut, once the Home tab is on", () => {
      useLayoutStore.getState().setRegionValues("homeTab", { shown: "shown" });
      const item = captureItems().find(
        (row) => row.id === "action:app.home.open",
      );
      expect(item).toBeDefined();
      expect(item?.label).toBe("Go to Home");
      expect(item?.shortcut).toBe("mod+shift+h");
    });
  });

  // Only the vertical strip registers `app.tabs.vertical.collapse`'s handler
  // (`side-tab-strip.tsx`), so the row must not offer a command that cannot
  // run while this window's tabs are at the top.
  describe("app.tabs.vertical.collapse row (gated on the tab strip placement)", () => {
    it("omits the row while the tabs are at the top", () => {
      useLayoutStore.setState({
        arrangement: {
          ...useLayoutStore.getState().arrangement,
          tabStripPlacement: "top",
        },
      });
      const ids = captureItems().map((item) => item.id);
      expect(ids).not.toContain("action:app.tabs.vertical.collapse");
    });

    it.each([{ placement: "left" as const }, { placement: "right" as const }])(
      "includes the row once the tabs are at the side ($placement)",
      ({ placement }) => {
        useLayoutStore.setState({
          arrangement: {
            ...useLayoutStore.getState().arrangement,
            tabStripPlacement: placement,
          },
        });
        const item = captureItems().find(
          (row) => row.id === "action:app.tabs.vertical.collapse",
        );
        expect(item).toBeDefined();
        expect(item?.label).toBe("Collapse the task list");
      },
    );

    it("offers the row in the installed app only where the expanded strip fits", () => {
      setMobileApp(true);
      setPhoneLayoutOnly(true);
      const idsAt = (width: number): ReadonlyArray<string> =>
        captureItemsInInstalledApp(width).map((item) => item.id);

      expect(idsAt(750)).not.toContain("action:app.tabs.vertical.collapse");
      expect(idsAt(1210)).toContain("action:app.tabs.vertical.collapse");
    });

    it("omits the row in the installed app while a second tile leaves the sidebar no room", () => {
      setMobileApp(true);
      setPhoneLayoutOnly(true);
      const tile = (id: string): EpicCanvasTileRef => ({
        id,
        instanceId: id,
        type: "spec",
        name: id,
        hostId: "host",
      });
      const store = useEpicCanvasStore.getState();
      const tabId = store.openEpicTab("epic-two-tiles", "Task");
      const ref: TabRef = { kind: "epic", id: tabId };
      useTabsStore.setState({
        items: [{ kind: "tab", id: tabItemId(ref), ref }],
        activeItemId: tabItemId(ref),
        stripOrder: [ref],
      });
      store.openTileInTab(tabId, tile("first"));
      store.openTileInTab(tabId, tile("second"));
      const row = "action:app.tabs.vertical.collapse";
      const idsAt = (width: number): ReadonlyArray<string> =>
        captureItemsInInstalledApp(width).map((item) => item.id);

      expect(idsAt(1000)).toContain(row);
      store.setMobileSecondaryTile(tabId, {
        instanceId: "first",
        transient: false,
      });
      expect(idsAt(1000)).not.toContain(row);
      expect(idsAt(1210)).toContain(row);
    });
  });
});
