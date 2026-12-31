import { useState, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  FixedTabContextMenu,
  TabContextMenuContent,
  type TaskListPinOverride,
} from "@/components/layout/tabs/tab-strip-context-menu";
import { installEditFirewall } from "@/components/layout-editor/canvas/edit-firewall";
import type { TabStripPlacement } from "@/lib/layout/layout-arrangement";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { getDefaultBindings } from "@/lib/keybindings/actions";
import { setMobileApp, setWebApp } from "@/lib/mobile-app";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { tabItemId } from "@/stores/tabs/layout";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { HeaderTab } from "@/stores/tabs/types";
import type { TaskPinnedState } from "@/hooks/epic/use-epic-task-pinned-states-query";
import { useAuthStore } from "@/stores/auth/auth-store";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import * as routing from "@traycer-clients/shared/host-client/host-rpc-routing";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import * as appServingDecision from "@/lib/host/app-serving-decision";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

/**
 * `useEpicPinLocalHomeSupported` resolves a host client, which throws outside a
 * `<HostRuntimeProvider>` - this suite renders the menu with none. Mocked at
 * the module boundary rather than standing up a provider: every other test in
 * this file is about the pin GUARD, not the host negotiation, and a hoisted
 * flag lets each case say what the negotiated manifest would have answered
 * without dragging in a messenger/registry harness.
 *
 * The mock RECORDS the host it is asked about, and can answer differently per
 * host. That is deliberate: the hook takes the dispatch host as an argument
 * precisely so the gate and the dispatch agree on a machine, and a mock that
 * ignored the argument would keep answering for every case - including the one
 * where the window's host and the epic's host disagree, which is the whole
 * reason the parameter exists.
 */
const pinSupportState = vi.hoisted(() => ({
  supported: false,
  supportedByHostId: new Map<string | null, boolean>(),
  askedHostIds: [] as Array<string | null>,
}));
vi.mock("@/hooks/epic/use-epic-pin-local-home-support", () => ({
  useEpicPinLocalHomeSupported: (hostId: string | null): boolean => {
    pinSupportState.askedHostIds.push(hostId);
    return (
      pinSupportState.supportedByHostId.get(hostId) ?? pinSupportState.supported
    );
  },
}));

const openEditor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/layout/editor-session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/layout/editor-session")>()),
  openLayoutEditor: openEditor,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

// This suite exercises the tab context menu's pin and keybinding guards. The
// appearance submenu now composes the organization task-context query, but no
// case here supplies an organization host or asserts that submenu's data.
// Keep that unrelated presentation branch inert at its host-query boundary so
// these tests continue to cover the real menu guards without fabricating a
// runtime provider for an unconnected host.
vi.mock("@/hooks/epic/use-epic-get-task-contexts-query", () => {
  const emptyResult = () => ({
    tasksById: new Map(),
    resolutionsById: new Map(),
    pendingTaskIds: new Set(),
    homeAnsweredTaskIds: new Set(),
    localHomedTaskIds: new Set(),
    isFetching: false,
    isPending: false,
    error: null,
    refetch: () => Promise.resolve(),
    refetchBatches: [],
  });
  return {
    useEpicGetTaskContexts: emptyResult,
    useEpicGetTaskContextsForClient: emptyResult,
  };
});

// The appearance submenu reads the query client to look for task contexts the
// tab strip already cached, so the menu needs the provider the app always has.
// A fresh client per mount keeps one case's cache out of the next.
function QueryClientWrapper(props: { readonly children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

function renderWithQueryClient(ui: ReactElement) {
  return render(ui, { wrapper: QueryClientWrapper });
}

/** The web app's address the shell gives, for the "Copy link" case. */
const copyLink = vi.hoisted(() => ({ webAppBaseUrl: null as string | null }));
vi.mock("@/providers/use-runner-host", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/providers/use-runner-host")>();
  return {
    ...original,
    useRunnerHostOrNull: () => {
      const real = original.useRunnerHostOrNull();
      return copyLink.webAppBaseUrl === null
        ? real
        : { webAppBaseUrl: copyLink.webAppBaseUrl };
    },
  };
});

const EPIC_TAB: Extract<HeaderTab, { kind: "epic" }> = {
  kind: "epic",
  id: "epic-orphan",
  epicId: "epic-orphan",
  hostId: null,
  route: "/epics/epic-orphan",
  name: "Preserved orphan",
  icon: null,
  canClose: true,
  canDuplicate: false,
  canOpenInNewWindow: false,
  appearance: null,
};

const DUPLICATABLE_TAB: Extract<HeaderTab, { kind: "epic" }> = {
  ...EPIC_TAB,
  id: "epic-duplicate",
  epicId: "epic-duplicate",
  canDuplicate: true,
};

function createPausedEpicHandle(epicId: string, retained: boolean) {
  const handle = openStoreForTest({
    epicId,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  handle.store.setState(
    retained
      ? {
          retainedDurabilityPauseReason:
            "orphaned-local-edits-after-cloud-delete",
        }
      : {
          durabilityPauseReason: "orphaned-local-edits-after-cloud-delete",
        },
  );
  return handle;
}

/**
 * The resolved default every caller used to get implicitly. Named rather than
 * defaulted: the repo bans defaulted parameters in tests too, and a default
 * here hid WHICH pin state five cases were exercising - the state is the
 * subject of three of them.
 */
const CLOUD_UNPINNED_KNOWN: TaskPinnedState = {
  pinned: false,
  home: undefined,
  hostId: null,
  pinnedKnown: true,
};

function renderPinMenu(
  onSetTaskPinned: (pinned: boolean) => void,
  taskPinnedState: TaskPinnedState | null,
): void {
  renderWithQueryClient(
    <ContextMenu open>
      <ContextMenuTrigger>Open menu</ContextMenuTrigger>
      <TabContextMenuContent
        tab={EPIC_TAB}
        canClose
        canCloseOtherTabs
        canOpenInNewWindow={false}
        canEditTitle={false}
        taskPinnedState={taskPinnedState}
        isTaskPinPending={false}
        onClose={() => undefined}
        onCloseOtherTabs={() => undefined}
        onDuplicateTab={() => undefined}
        onOpenInNewWindow={() => undefined}
        onSplitCommand={() => undefined}
        onEditTitle={() => undefined}
        onSetTaskPinned={onSetTaskPinned}
      />
    </ContextMenu>,
  );
}

describe("TabContextMenuContent preserved-orphan pin guard", () => {
  afterEach(() => {
    cleanup();
    setMobileApp(false);
    useKeybindingStore.setState({ bindings: getDefaultBindings() });
    __getOpenEpicRegistryForTests().disposeAll();
    vi.restoreAllMocks();
    pinSupportState.supportedByHostId.clear();
    pinSupportState.askedHostIds.length = 0;
    useAuthStore.getState().setSignedOut();
  });

  it("disables Pin from the live session pause state even when task context says cloud and unpinned", async () => {
    const handle = createPausedEpicHandle(EPIC_TAB.epicId, false);
    __getOpenEpicRegistryForTests().acquire(EPIC_TAB.epicId, () => handle);
    const onSetTaskPinned = vi.fn<(pinned: boolean) => void>();

    renderPinMenu(onSetTaskPinned, CLOUD_UNPINNED_KNOWN);

    const item = await screen.findByTestId(`tab-pin-history-${EPIC_TAB.id}`);
    expect(item.getAttribute("data-preserved-orphan-pin-unavailable")).toBe(
      "true",
    );
    // Permanently unavailable: `aria-disabled`, NOT `disabled`, so the label
    // explaining the restriction stays reachable by keyboard.
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.getAttribute("data-disabled")).toBeNull();
    // Lane 9 item 5 split the collapsed "row" reason into `local-home` and
    // `preserved-orphan`, and this row is the latter (a cloud-deleted epic
    // with locally-preserved edits) - "needs a newer host" is the
    // `local-home` sentence, and pinning it here was pinning the
    // pre-split conflation. Updated to the surviving preserved-orphan
    // sentence, "task deleted".
    expect(item.textContent).toContain("Pin — task deleted");
    expect(item.textContent).not.toMatch(/cloud|device/i);
    fireEvent.click(item);
    expect(onSetTaskPinned).not.toHaveBeenCalled();
  });

  it("also disables Pin from a retained session pause state", async () => {
    const handle = createPausedEpicHandle(EPIC_TAB.epicId, true);
    __getOpenEpicRegistryForTests().acquire(EPIC_TAB.epicId, () => handle);
    const onSetTaskPinned = vi.fn<(pinned: boolean) => void>();

    renderPinMenu(onSetTaskPinned, CLOUD_UNPINNED_KNOWN);

    const item = await screen.findByTestId(`tab-pin-history-${EPIC_TAB.id}`);
    expect(item.getAttribute("data-preserved-orphan-pin-unavailable")).toBe(
      "true",
    );
    expect(item.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(item);
    expect(onSetTaskPinned).not.toHaveBeenCalled();
  });

  it("renders live non-Mac binding labels for reopen and duplicate actions on desktop", () => {
    (window as { runnerHost?: unknown }).runnerHost = {};
    try {
      setMobileApp(false);
      renderWithQueryClient(
        <ContextMenu open>
          <ContextMenuTrigger>Open menu</ContextMenuTrigger>
          <TabContextMenuContent
            tab={DUPLICATABLE_TAB}
            canClose
            canCloseOtherTabs
            canOpenInNewWindow={false}
            canEditTitle={false}
            taskPinnedState={null}
            isTaskPinPending={false}
            onClose={() => undefined}
            onCloseOtherTabs={() => undefined}
            onDuplicateTab={() => undefined}
            onOpenInNewWindow={() => undefined}
            onSplitCommand={() => undefined}
            onEditTitle={() => undefined}
            onSetTaskPinned={() => undefined}
          />
        </ContextMenu>,
      );

      expect(
        screen.getByText(formatChordForDisplay("mod+shift+t")),
      ).not.toBeNull();
      expect(
        screen.getByText(formatChordForDisplay("mod+shift+k")),
      ).not.toBeNull();
      expect(screen.getByText("Reopen Closed Tab")).not.toBeNull();
      expect(screen.getByText("Duplicate Tab")).not.toBeNull();
    } finally {
      delete (window as { runnerHost?: unknown }).runnerHost;
    }
  });

  it("hides browser-reserved Close Tab and Reopen Closed Tab chords in a browser tab", async () => {
    setMobileApp(false);
    renderWithQueryClient(
      <ContextMenu open>
        <ContextMenuTrigger>Open menu</ContextMenuTrigger>
        <TabContextMenuContent
          tab={DUPLICATABLE_TAB}
          canClose
          canCloseOtherTabs
          canOpenInNewWindow={false}
          canEditTitle={false}
          taskPinnedState={null}
          isTaskPinPending={false}
          onClose={() => undefined}
          onCloseOtherTabs={() => undefined}
          onDuplicateTab={() => undefined}
          onOpenInNewWindow={() => undefined}
          onSplitCommand={() => undefined}
          onEditTitle={() => undefined}
          onSetTaskPinned={() => undefined}
        />
      </ContextMenu>,
    );

    const close = await screen.findByRole("menuitem", {
      name: /^Close Tab(?!s)/,
    });
    const reopen = screen.getByRole("menuitem", {
      name: /^Reopen Closed Tab/,
    });
    expect(close.textContent).toBe("Close Tab");
    expect(reopen.textContent).toBe("Reopen Closed Tab");
    expect(
      screen.getByText(formatChordForDisplay("mod+shift+k")),
    ).not.toBeNull();
  });

  it("hides Duplicate Tab's chord in a browser tab when rebound to a browser-reserved chord", async () => {
    setMobileApp(false);
    useKeybindingStore
      .getState()
      .setBinding("epic.duplicate-tab", "mod+shift+n");
    renderWithQueryClient(
      <ContextMenu open>
        <ContextMenuTrigger>Open menu</ContextMenuTrigger>
        <TabContextMenuContent
          tab={DUPLICATABLE_TAB}
          canClose
          canCloseOtherTabs
          canOpenInNewWindow={false}
          canEditTitle={false}
          taskPinnedState={null}
          isTaskPinPending={false}
          onClose={() => undefined}
          onCloseOtherTabs={() => undefined}
          onDuplicateTab={() => undefined}
          onOpenInNewWindow={() => undefined}
          onSplitCommand={() => undefined}
          onEditTitle={() => undefined}
          onSetTaskPinned={() => undefined}
        />
      </ContextMenu>,
    );

    const duplicate = await screen.findByRole("menuitem", {
      name: /^Duplicate Tab/,
    });
    expect(duplicate.textContent).toBe("Duplicate Tab");
  });

  it("updates a duplicate hint when rebound, then hides it when cleared while keeping the action", () => {
    const onDuplicateTab = vi.fn<(tab: HeaderTab) => void>();
    const view = renderWithQueryClient(
      <ContextMenu open>
        <ContextMenuTrigger>Open menu</ContextMenuTrigger>
        <TabContextMenuContent
          tab={DUPLICATABLE_TAB}
          canClose
          canCloseOtherTabs
          canOpenInNewWindow={false}
          canEditTitle={false}
          taskPinnedState={null}
          isTaskPinPending={false}
          onClose={() => undefined}
          onCloseOtherTabs={() => undefined}
          onDuplicateTab={onDuplicateTab}
          onOpenInNewWindow={() => undefined}
          onSplitCommand={() => undefined}
          onEditTitle={() => undefined}
          onSetTaskPinned={() => undefined}
        />
      </ContextMenu>,
    );

    act(() => {
      useKeybindingStore
        .getState()
        .setBinding("epic.duplicate-tab", "mod+alt+k");
    });
    expect(screen.getByText(formatChordForDisplay("mod+alt+k"))).not.toBeNull();
    expect(screen.queryByText(formatChordForDisplay("mod+shift+k"))).toBeNull();

    act(() => {
      useKeybindingStore.getState().clearBinding("epic.duplicate-tab");
    });
    expect(screen.queryByText(formatChordForDisplay("mod+alt+k"))).toBeNull();
    const item = screen.getByTestId(
      `tab-duplicate-epic-${DUPLICATABLE_TAB.id}`,
    );
    expect(item.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(item);
    expect(onDuplicateTab).toHaveBeenCalledWith(DUPLICATABLE_TAB);

    act(() => {
      useKeybindingStore.getState().setBinding("tab.reopen", "mod+alt+r");
    });
    expect(screen.getByText(formatChordForDisplay("mod+alt+r"))).not.toBeNull();
    act(() => {
      useKeybindingStore.getState().clearBinding("tab.reopen");
    });
    expect(screen.queryByText(formatChordForDisplay("mod+alt+r"))).toBeNull();
    expect(screen.getByTestId("tab-reopen-closed")).not.toBeNull();
    view.unmount();
  });

  it("offers Duplicate Tab on an ordinary task's tab but not on the assistant task's", async () => {
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "user-1", userName: "U", email: "u@example.com" },
        { userId: "user-1", username: "U" },
        [],
      );
    const openMenu = (tab: HeaderTab) =>
      renderWithQueryClient(
        <ContextMenu open>
          <ContextMenuTrigger>Open menu</ContextMenuTrigger>
          <TabContextMenuContent
            tab={tab}
            canClose
            canCloseOtherTabs
            canOpenInNewWindow={false}
            canEditTitle={false}
            taskPinnedState={null}
            isTaskPinPending={false}
            onClose={() => undefined}
            onCloseOtherTabs={() => undefined}
            onDuplicateTab={() => undefined}
            onOpenInNewWindow={() => undefined}
            onSplitCommand={() => undefined}
            onEditTitle={() => undefined}
            onSetTaskPinned={() => undefined}
          />
        </ContextMenu>,
      );
    const assistant = openMenu({
      ...DUPLICATABLE_TAB,
      epicId: assistantTaskIdFor("user-1"),
    });
    await screen.findByRole("menuitem", { name: /^Close Tab(?!s)/ });
    expect(screen.queryByText("Duplicate Tab")).toBeNull();
    assistant.unmount();

    openMenu(DUPLICATABLE_TAB);
    expect(await screen.findByText("Duplicate Tab")).not.toBeNull();
  });
});

/**
 * Lane 9 item 5: `epic.setPinned@1.1` lets a `@1.1` host pin a local-homed
 * epic, so `local-home` stops being permanent. The gate is a CONJUNCTION -
 * `localHomePinSupported && pinReadingKnown` - and `pinnedKnown: false` is
 * the regression item 5 introduced (a local-homed epic only a live session
 * knows about, which the app-wide host never resolved) and fixed in the same
 * commit; it is pinned here so a future edit that drops the conjunct is
 * caught rather than silently offering "Pin" for an unresolved reading.
 */
describe("TabContextMenuContent local-home pin gate (lane 9 item 5)", () => {
  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    pinSupportState.supported = false;
    vi.restoreAllMocks();
  });

  it("stays unavailable on a host that does not negotiate the local arm", async () => {
    pinSupportState.supported = false;
    const onSetTaskPinned = vi.fn<(pinned: boolean) => void>();

    renderPinMenu(onSetTaskPinned, {
      pinned: false,
      home: "local",
      hostId: null,
      pinnedKnown: true,
    });

    const item = await screen.findByTestId(`tab-pin-history-${EPIC_TAB.id}`);
    expect(item.getAttribute("data-local-home-pin-unavailable")).toBe("true");
    expect(
      item.getAttribute("data-preserved-orphan-pin-unavailable"),
    ).toBeNull();
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain("Pin — needs a newer host");
    expect(item.textContent).not.toMatch(/cloud|device/i);
    fireEvent.click(item);
    expect(onSetTaskPinned).not.toHaveBeenCalled();
  });

  it("becomes available on a @1.1 host with a resolved (pinnedKnown) reading", async () => {
    pinSupportState.supported = true;
    const onSetTaskPinned = vi.fn<(pinned: boolean) => void>();

    renderPinMenu(onSetTaskPinned, {
      pinned: false,
      home: "local",
      hostId: null,
      pinnedKnown: true,
    });

    const item = await screen.findByTestId(`tab-pin-history-${EPIC_TAB.id}`);
    // Neither unavailability attribute keys an ENABLED item.
    expect(item.getAttribute("data-local-home-pin-unavailable")).toBeNull();
    expect(
      item.getAttribute("data-preserved-orphan-pin-unavailable"),
    ).toBeNull();
    expect(item.getAttribute("aria-disabled")).toBeNull();
    expect(item.textContent).toContain("Pin");
    expect(item.textContent).not.toContain("needs a newer host");
    fireEvent.click(item);
    expect(onSetTaskPinned).toHaveBeenCalledWith(true);
  });

  it("stays unavailable on a @1.1 host when the reading is a filler (pinnedKnown false), reading pin state unknown rather than needs a newer host", async () => {
    // For RED: reverting the `pinReadingKnown` check ahead of the
    // host-capability arm in `tabPinUnavailableReason` would make this fall
    // through to `local-home` and say "needs a newer host" instead - the
    // wrong remedy, since this host DOES speak `@1.1` and a newer host would
    // change nothing.
    pinSupportState.supported = true;
    const onSetTaskPinned = vi.fn<(pinned: boolean) => void>();

    renderPinMenu(onSetTaskPinned, {
      pinned: false,
      home: "local",
      hostId: null,
      pinnedKnown: false,
    });

    const item = await screen.findByTestId(`tab-pin-history-${EPIC_TAB.id}`);
    expect(item.getAttribute("data-local-home-pin-unavailable")).toBeNull();
    expect(
      item.getAttribute("data-preserved-orphan-pin-unavailable"),
    ).toBeNull();
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain("Pin — pin state unknown");
    expect(item.textContent).not.toMatch(/newer host/i);
    expect(item.textContent).not.toMatch(/cloud|device/i);
    fireEvent.click(item);
    expect(onSetTaskPinned).not.toHaveBeenCalled();
  });

  /**
   * The gate asks the host the pin would be DISPATCHED to - the epic's own, from
   * the row's reading - and not the window's.
   *
   * This is the pairing the hook's docstring claims, and it stopped holding the
   * moment `useEpicSetPinned` began resolving a per-dispatch host: the gate kept
   * asking the window. The result was not a type error and neither half's own
   * tests could see it - the menu offered the item (the window negotiated
   * `@1.1`) and the dispatch refused the click in silence (the epic's host had
   * not). An item that looks available and does nothing is worse than one that
   * says why it is not, which is what this now renders.
   */
  it("asks the EPIC's host, not the window's, and stays unavailable when only the window negotiated", async () => {
    // The window's host would say yes; the epic's host says no.
    pinSupportState.supported = true;
    pinSupportState.supportedByHostId.set("host-owning-epic", false);
    // Cleared HERE, not in an `afterEach`: the assertion below is about what
    // THIS render asked, and earlier cases in this describe ask about `null`.
    pinSupportState.askedHostIds.length = 0;
    const onSetTaskPinned = vi.fn<(pinned: boolean) => void>();

    renderPinMenu(onSetTaskPinned, {
      pinned: false,
      home: "local",
      hostId: "host-owning-epic",
      pinnedKnown: true,
    });

    const item = await screen.findByTestId(`tab-pin-history-${EPIC_TAB.id}`);
    expect(pinSupportState.askedHostIds).toContain("host-owning-epic");
    expect(pinSupportState.askedHostIds).not.toContain(null);
    expect(item.getAttribute("data-local-home-pin-unavailable")).toBe("true");
    expect(item.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(item);
    expect(onSetTaskPinned).not.toHaveBeenCalled();
  });

  it("offers the item when the EPIC's host negotiated, though the window's did not", async () => {
    // The mirror image, so the row above cannot pass by the gate simply
    // answering `false` for everything.
    pinSupportState.supported = false;
    pinSupportState.supportedByHostId.set("host-owning-epic", true);
    const onSetTaskPinned = vi.fn<(pinned: boolean) => void>();

    renderPinMenu(onSetTaskPinned, {
      pinned: false,
      home: "local",
      hostId: "host-owning-epic",
      pinnedKnown: true,
    });

    const item = await screen.findByTestId(`tab-pin-history-${EPIC_TAB.id}`);
    expect(item.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(item);
    expect(onSetTaskPinned).toHaveBeenCalledWith(true);
  });

  it("reads pin state unknown, not needs a newer host, on the EPIC's own @1.1 host when its reading is a filler (pinnedKnown false)", async () => {
    // Even the epic's OWN host negotiating `@1.1` must not paper over a
    // filler reading: `pinReadingKnown` is checked before the
    // host-capability arm, so this stays "pin-unknown" rather than falling
    // through to a "needs a newer host" remedy that would be wrong here -
    // the epic's own host already speaks `@1.1`.
    pinSupportState.supported = false;
    pinSupportState.supportedByHostId.set("host-owning-epic", true);
    const onSetTaskPinned = vi.fn<(pinned: boolean) => void>();

    renderPinMenu(onSetTaskPinned, {
      pinned: false,
      home: "local",
      hostId: "host-owning-epic",
      pinnedKnown: false,
    });

    const item = await screen.findByTestId(`tab-pin-history-${EPIC_TAB.id}`);
    expect(item.getAttribute("data-local-home-pin-unavailable")).toBeNull();
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.textContent).toContain("Pin — pin state unknown");
    expect(item.textContent).not.toMatch(/newer host/i);
    fireEvent.click(item);
    expect(onSetTaskPinned).not.toHaveBeenCalled();
  });
});

describe("the Close Tab item", () => {
  afterEach(() => {
    cleanup();
    useKeybindingStore.setState({ bindings: getDefaultBindings() });
  });

  function renderCloseMenu(
    canClose: boolean,
    onClose: (tab: HeaderTab) => void,
  ): void {
    renderWithQueryClient(
      <ContextMenu open>
        <ContextMenuTrigger>Open menu</ContextMenuTrigger>
        <TabContextMenuContent
          tab={EPIC_TAB}
          canClose={canClose}
          canCloseOtherTabs
          canOpenInNewWindow={false}
          canEditTitle={false}
          taskPinnedState={CLOUD_UNPINNED_KNOWN}
          isTaskPinPending={false}
          onClose={onClose}
          onCloseOtherTabs={() => undefined}
          onDuplicateTab={() => undefined}
          onOpenInNewWindow={() => undefined}
          onSplitCommand={() => undefined}
          onEditTitle={() => undefined}
          onSetTaskPinned={() => undefined}
        />
      </ContextMenu>,
    );
  }

  it("sits right before Close Tab, shows the strip tab's chord on desktop, and closes the menu's tab", async () => {
    (window as { runnerHost?: unknown }).runnerHost = {};
    try {
      const onClose = vi.fn<(tab: HeaderTab) => void>();
      renderCloseMenu(true, onClose);

      const close = await screen.findByRole("menuitem", {
        name: /^Close Tab(?!s)/,
      });
      const closeOthers = screen.getByRole("menuitem", {
        name: "Close Other Tabs",
      });
      expect(close.nextElementSibling).toBe(closeOthers);
      // The chord is `epic.close`, the strip tab's own. `tab.close` (⌘W) closes
      // the active tile inside the task, which is not what this item does.
      expect(close.textContent).toContain(formatChordForDisplay("mod+shift+w"));
      expect(close.textContent).not.toContain(formatChordForDisplay("mod+w"));

      fireEvent.click(close);

      expect(onClose).toHaveBeenCalledWith(EPIC_TAB);
    } finally {
      delete (window as { runnerHost?: unknown }).runnerHost;
    }
  });

  it("is disabled for a tab the strip cannot close", async () => {
    const onClose = vi.fn<(tab: HeaderTab) => void>();
    renderCloseMenu(false, onClose);

    const close = await screen.findByRole("menuitem", {
      name: /^Close Tab(?!s)/,
    });
    expect(close.getAttribute("data-disabled")).not.toBeNull();
    fireEvent.click(close);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("the Copy link item", () => {
  afterEach(() => {
    cleanup();
    copyLink.webAppBaseUrl = null;
    setWebApp(false);
    vi.unstubAllEnvs();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    vi.unstubAllGlobals();
  });

  it.each([
    ["desktop RC", false, "2.0.0-rc.1", "?release=rc"],
    ["web RC", true, "2.0.0-rc.2", "?release=rc"],
    ["stable", false, "2.0.0", ""],
    ["staging", true, "2.0.1-staging.42.gabcdef0", ""],
    ["unknown version", false, undefined, ""],
  ] as const)(
    "copies just the task and its release choice on %s",
    async (_build, web, version, suffix) => {
      setWebApp(web);
      vi.stubEnv("VITE_APP_VERSION", version);
      copyLink.webAppBaseUrl = "https://app.test/other?ignore=me#section";
      const writeText = vi.fn(() => Promise.resolve());
      vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
      renderPinMenu(() => undefined, CLOUD_UNPINNED_KNOWN);

      fireEvent.click(
        await screen.findByRole("menuitem", { name: "Copy link" }),
      );

      expect(writeText).toHaveBeenCalledExactlyOnceWith(
        `https://app.test/task/${EPIC_TAB.epicId}${suffix}`,
      );
    },
  );

  it("is absent when the shell gives no web address", async () => {
    renderPinMenu(() => undefined, CLOUD_UNPINNED_KNOWN);

    await screen.findByTestId(`tab-pin-history-${EPIC_TAB.id}`);
    expect(screen.queryByRole("menuitem", { name: "Copy link" })).toBeNull();
  });

  it("is absent while the tab is converting an old phase", async () => {
    copyLink.webAppBaseUrl = "https://app.test";
    useEpicCanvasStore.setState({
      tabsById: {
        [EPIC_TAB.id]: {
          tabId: EPIC_TAB.id,
          epicId: EPIC_TAB.epicId,
          name: EPIC_TAB.name,
          surfaceMode: { kind: "phase-migration", phaseId: EPIC_TAB.epicId },
        },
      },
    });
    renderPinMenu(() => undefined, CLOUD_UNPINNED_KNOWN);

    await screen.findByTestId(`tab-pin-history-${EPIC_TAB.id}`);
    expect(screen.queryByRole("menuitem", { name: "Copy link" })).toBeNull();
  });
});

describe("the Close Tabs After item", () => {
  afterEach(() => {
    cleanup();
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
  });

  // Two open task tabs; the menu is opened on the first or the last.
  function renderMenuOnStripTab(which: "first" | "last"): void {
    const first = useEpicCanvasStore.getState().openEpicTab("epic-a", "Alpha");
    const last = useEpicCanvasStore.getState().openEpicTab("epic-b", "Beta");
    const refs = [first, last].map((id) => ({ kind: "epic" as const, id }));
    useTabsStore.setState({
      version: 2,
      items: refs.map((ref) => ({ kind: "tab", id: tabItemId(ref), ref })),
      activeItemId: tabItemId(refs[0]),
      stripOrder: refs,
      systemTabs: { history: null, settings: null },
    });
    const id = which === "first" ? first : last;
    renderWithQueryClient(
      <ContextMenu open>
        <ContextMenuTrigger>Open menu</ContextMenuTrigger>
        <TabContextMenuContent
          tab={{ ...EPIC_TAB, id }}
          canClose
          canCloseOtherTabs
          canOpenInNewWindow={false}
          canEditTitle={false}
          taskPinnedState={CLOUD_UNPINNED_KNOWN}
          isTaskPinPending={false}
          onClose={() => undefined}
          onCloseOtherTabs={() => undefined}
          onDuplicateTab={() => undefined}
          onOpenInNewWindow={() => undefined}
          onSplitCommand={() => undefined}
          onEditTitle={() => undefined}
          onSetTaskPinned={() => undefined}
        />
      </ContextMenu>,
    );
  }

  function placeStripAt(tabStripPlacement: TabStripPlacement): void {
    useLayoutStore.setState({
      ...DEFAULT_LAYOUT_SNAPSHOT,
      arrangement: {
        ...DEFAULT_LAYOUT_SNAPSHOT.arrangement,
        tabStripPlacement,
      },
    });
  }

  it("reads Close Tabs to the Right on a top strip and Close Tabs Below on a side strip", async () => {
    placeStripAt("top");
    renderMenuOnStripTab("first");
    expect(
      await screen.findByRole("menuitem", { name: "Close Tabs to the Right" }),
    ).not.toBeNull();
    cleanup();

    placeStripAt("left");
    renderMenuOnStripTab("first");
    expect(
      await screen.findByRole("menuitem", { name: "Close Tabs Below" }),
    ).not.toBeNull();
  });

  it("is enabled when a tab is drawn after the menu's tab and disabled on the last one", async () => {
    renderMenuOnStripTab("first");
    const onFirst = await screen.findByRole("menuitem", {
      name: /^Close Tabs/,
    });
    expect(onFirst.getAttribute("data-disabled")).toBeNull();
    cleanup();

    renderMenuOnStripTab("last");
    const onLast = await screen.findByRole("menuitem", {
      name: /^Close Tabs/,
    });
    expect(onLast.getAttribute("data-disabled")).not.toBeNull();
  });
});

describe("the Tabs Placement submenu", () => {
  afterEach(() => {
    cleanup();
    useLayoutEditorStore.getState().endSession();
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  });

  function placement(): TabStripPlacement {
    return useLayoutStore.getState().arrangement.tabStripPlacement;
  }

  function renderTabMenu(): void {
    renderPinMenu(() => undefined, CLOUD_UNPINNED_KNOWN);
  }

  it("sits after the split commands and before Close Tab, checked on the stored placement", async () => {
    useLayoutStore.setState({
      ...DEFAULT_LAYOUT_SNAPSHOT,
      arrangement: {
        ...DEFAULT_LAYOUT_SNAPSHOT.arrangement,
        tabStripPlacement: "top",
      },
    });
    renderTabMenu();

    const trigger = await screen.findByRole("menuitem", {
      name: "Tabs Placement",
    });
    const customize = screen.getByRole("menuitem", {
      name: "Customize Layout",
    });
    const pair = screen.getByTestId(
      `tab-pair-current-${EPIC_TAB.kind}-${EPIC_TAB.id}`,
    );
    const close = screen.getByTestId(
      `tab-close-${EPIC_TAB.kind}-${EPIC_TAB.id}-menu`,
    );
    expect(
      pair.compareDocumentPosition(trigger) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      trigger.compareDocumentPosition(customize) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      customize.compareDocumentPosition(close) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByRole("menuitemradio")).toBeNull();
    fireEvent.keyDown(trigger, { key: "ArrowRight" });
    const top = await screen.findByRole("menuitemradio", { name: "Top" });
    expect(top.getAttribute("aria-checked")).toBe("true");
    expect(
      screen
        .getByTestId("tab-strip-placement-left")
        .getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("opens the layout editor without selecting an individual region", async () => {
    renderTabMenu();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Customize Layout" }),
    );
    expect(openEditor).toHaveBeenCalledWith(
      expect.objectContaining({ target: null, origin: { kind: "tab" } }),
    );
  });

  it.each<[TabStripPlacement, TabStripPlacement]>([
    ["top", "left"],
    ["left", "right"],
    ["right", "top"],
  ])("writes %s -> %s at rest, with no history", async (from, to) => {
    const seeded = {
      ...DEFAULT_LAYOUT_SNAPSHOT.arrangement,
      tabStripPlacement: from,
    };
    useLayoutStore.setState({
      ...DEFAULT_LAYOUT_SNAPSHOT,
      arrangement: seeded,
    });
    renderTabMenu();

    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Tabs Placement" }),
    );
    fireEvent.click(await screen.findByTestId(`tab-strip-placement-${to}`));

    expect(placement()).toBe(to);
    // The same writer every placement call site now shares
    // (`writeArrangementField`) - every other field stays exactly as seeded.
    expect(useLayoutStore.getState().arrangement).toEqual({
      ...seeded,
      tabStripPlacement: to,
    });
    expect(useLayoutEditorStore.getState().history.past).toHaveLength(0);
  });

  it("in a session, the firewall swallows the task tab's menu and Tracy's menu writes one undo step", async () => {
    useLayoutStore.setState({
      ...DEFAULT_LAYOUT_SNAPSHOT,
      arrangement: {
        ...DEFAULT_LAYOUT_SNAPSHOT.arrangement,
        tabStripPlacement: "top",
      },
    });
    useLayoutEditorStore.getState().beginSession({
      entry: "keyboard",
      source: "direct_ui",
      startedAt: 0,
      origin: { kind: "tab" },
    });
    renderWithQueryClient(
      <div data-testid="app-column">
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <button type="button">Task tab</button>
          </ContextMenuTrigger>
          <TabContextMenuContent
            tab={EPIC_TAB}
            canClose
            canCloseOtherTabs
            canOpenInNewWindow={false}
            canEditTitle={false}
            taskPinnedState={CLOUD_UNPINNED_KNOWN}
            isTaskPinPending={false}
            onClose={() => undefined}
            onCloseOtherTabs={() => undefined}
            onDuplicateTab={() => undefined}
            onOpenInNewWindow={() => undefined}
            onSplitCommand={() => undefined}
            onEditTitle={() => undefined}
            onSetTaskPinned={() => undefined}
          />
        </ContextMenu>
        <FixedTabContextMenu regionId="tracyTab">
          <button type="button" data-layout-region="tracyTab">
            Tracy
          </button>
        </FixedTabContextMenu>
      </div>,
    );
    const uninstall = installEditFirewall({
      column: screen.getByTestId("app-column"),
      focusTarget: () => null,
    });

    try {
      // A task tab is not a region, so its menu is the app acting and stays
      // shut for the whole session.
      fireEvent.contextMenu(screen.getByText("Task tab"));
      expect(
        screen.queryByRole("menuitem", { name: "Tabs Placement" }),
      ).toBeNull();

      // Tracy is a region with a trigger, so its menu opens and its write is a
      // recorded gesture that Discard takes back.
      fireEvent.contextMenu(screen.getByText("Tracy"));
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "Tabs Placement" }),
      );
      fireEvent.click(await screen.findByTestId("tab-strip-placement-left"));

      expect(placement()).toBe("left");
      expect(useLayoutEditorStore.getState().history.past).toHaveLength(1);
      act(() => {
        useLayoutEditorStore.getState().discard();
      });
      expect(placement()).toBe("top");
    } finally {
      uninstall();
    }
  });

  it("is on Tracy's menu between its layout verbs and Customize layout", async () => {
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
    renderWithQueryClient(
      <FixedTabContextMenu regionId="tracyTab">
        <button type="button">Tracy</button>
      </FixedTabContextMenu>,
    );

    fireEvent.contextMenu(screen.getByRole("button", { name: "Tracy" }));

    const trigger = await screen.findByRole("menuitem", {
      name: "Tabs Placement",
    });
    const verb = document.querySelector(
      '[data-testid^="layout-quick-verb-tracyTab-"]',
    );
    if (verb === null) throw new Error("Tracy's menu has no layout verb");
    const customize = screen.getByTestId("customize-layout-menu-item");
    expect(
      verb.compareDocumentPosition(trigger) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      trigger.compareDocumentPosition(customize) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByTestId("tab-strip-placement-left"));
    expect(placement()).toBe("left");
  });
});

/**
 * `epic.getTaskContexts` can now settle a chunk without resolving a
 * cloud-homed epic (a cloud leg past its deadline, a 5xx, an errored chunk),
 * which reports as an UNANSWERED reading (`pinnedKnown: false`) rather than
 * absence. Before `tabPinUnavailableReason` checked `pinReadingUnanswered`
 * for a cloud-homed row too, that row had NO entry at all under the old
 * behavior and the item spun forever; here it renders a real reading object,
 * so this is the settled-miss case in isolation.
 */
describe("TabContextMenuContent cloud-homed pin reading unanswered (settled miss)", () => {
  const PROFILE = { userId: "user-1", userName: "U", email: "u@example.com" };
  const CONTEXT = { userId: "user-1", username: "U" };

  afterEach(() => {
    cleanup();
    useAuthStore.getState().setSignedOut();
  });

  it("renders pin state unknown, with no spinner, and selecting it does nothing", async () => {
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    const onSetTaskPinned = vi.fn<(pinned: boolean) => void>();

    renderPinMenu(onSetTaskPinned, {
      pinned: false,
      home: undefined,
      hostId: null,
      pinnedKnown: false,
    });

    const item = await screen.findByTestId(`tab-pin-history-${EPIC_TAB.id}`);
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.getAttribute("data-disabled")).toBeNull();
    expect(item.textContent).toContain("Pin — pin state unknown");
    expect(
      screen.queryByTestId(`tab-pin-history-spinner-${EPIC_TAB.id}`),
    ).toBeNull();

    fireEvent.click(item);
    expect(onSetTaskPinned).not.toHaveBeenCalled();
  });

  it("still shows the spinner for a null (genuinely in-flight) reading", async () => {
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    const onSetTaskPinned = vi.fn<(pinned: boolean) => void>();

    renderPinMenu(onSetTaskPinned, null);

    expect(
      await screen.findByTestId(`tab-pin-history-spinner-${EPIC_TAB.id}`),
    ).not.toBeNull();
  });

  it("renders Unpin for a resolved, pinned cloud reading", async () => {
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    const onSetTaskPinned = vi.fn<(pinned: boolean) => void>();

    renderPinMenu(onSetTaskPinned, {
      pinned: true,
      home: undefined,
      hostId: null,
      pinnedKnown: true,
    });

    const item = await screen.findByTestId(`tab-pin-history-${EPIC_TAB.id}`);
    expect(item.textContent).toContain("Unpin");
    expect(item.getAttribute("aria-disabled")).toBeNull();
  });
});

describe("TabContextMenuContent taskListPin override", () => {
  const PROFILE = { userId: "user-1", userName: "U", email: "u@example.com" };
  const CONTEXT = { userId: "user-1", username: "U" };

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useAuthStore.getState().setSignedOut();
    pinSupportState.supported = false;
    pinSupportState.supportedByHostId.clear();
    pinSupportState.askedHostIds.length = 0;
  });

  function renderWithOverride(input: {
    readonly taskPinnedState: TaskPinnedState | null;
    readonly taskListPin: TaskListPinOverride | null;
    readonly onSetTaskPinned: (pinned: boolean) => void;
    readonly onSetAddressedTaskPinned: (
      pinned: boolean,
      reading: TaskPinnedState,
    ) => void;
  }): void {
    renderWithQueryClient(
      <ContextMenu open>
        <ContextMenuTrigger>Open menu</ContextMenuTrigger>
        <TabContextMenuContent
          tab={EPIC_TAB}
          canClose
          canCloseOtherTabs
          canOpenInNewWindow={false}
          canEditTitle={false}
          taskPinnedState={input.taskPinnedState}
          taskListPin={input.taskListPin}
          isTaskPinPending={false}
          onClose={() => undefined}
          onCloseOtherTabs={() => undefined}
          onDuplicateTab={() => undefined}
          onOpenInNewWindow={() => undefined}
          onSplitCommand={() => undefined}
          onEditTitle={() => undefined}
          onSetTaskPinned={input.onSetTaskPinned}
          onSetAddressedTaskPinned={input.onSetAddressedTaskPinned}
        />
      </ContextMenu>,
    );
  }

  it("offers Unpin and dispatches pinned: false with the row's home when a Pinned row's taskPinnedState has not answered", async () => {
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    const onSetTaskPinned = vi.fn<(pinned: boolean) => void>();
    const onSetAddressedTaskPinned =
      vi.fn<(pinned: boolean, reading: TaskPinnedState) => void>();

    renderWithOverride({
      taskPinnedState: null,
      taskListPin: {
        pinned: true,
        pinnedRow: { home: "cloud", hostId: "host-a" },
      },
      onSetTaskPinned,
      onSetAddressedTaskPinned,
    });

    const item = await screen.findByTestId(`tab-pin-history-${EPIC_TAB.id}`);
    expect(item.textContent).toBe("Unpin");
    expect(item.getAttribute("aria-disabled")).toBeNull();
    expect(item.getAttribute("data-disabled")).toBeNull();

    fireEvent.click(item);
    expect(onSetAddressedTaskPinned).toHaveBeenCalledWith(false, {
      pinned: true,
      pinnedKnown: true,
      home: undefined,
      hostId: "host-a",
    });
    expect(onSetTaskPinned).not.toHaveBeenCalled();
  });

  it("uses the Pinned row's local home when taskPinnedState settled unanswered", async () => {
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    pinSupportState.supportedByHostId.set("host-local", true);
    const onSetTaskPinned = vi.fn<(pinned: boolean) => void>();
    const onSetAddressedTaskPinned =
      vi.fn<(pinned: boolean, reading: TaskPinnedState) => void>();

    renderWithOverride({
      taskPinnedState: {
        pinned: false,
        home: undefined,
        hostId: null,
        pinnedKnown: false,
      },
      taskListPin: {
        pinned: true,
        pinnedRow: { home: "local", hostId: "host-local" },
      },
      onSetTaskPinned,
      onSetAddressedTaskPinned,
    });

    const item = await screen.findByTestId(`tab-pin-history-${EPIC_TAB.id}`);
    expect(item.textContent).toBe("Unpin");
    expect(item.textContent).not.toContain("pin state unknown");
    expect(item.getAttribute("aria-disabled")).toBeNull();

    fireEvent.click(item);
    expect(onSetAddressedTaskPinned).toHaveBeenCalledWith(false, {
      pinned: true,
      pinnedKnown: true,
      home: "local",
      hostId: "host-local",
    });
  });

  it("aligns word and action when taskListPin overrides a stale taskPinnedState", async () => {
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    const onSetTaskPinned = vi.fn<(pinned: boolean) => void>();
    const onSetAddressedTaskPinned =
      vi.fn<(pinned: boolean, reading: TaskPinnedState) => void>();

    renderWithOverride({
      taskPinnedState: {
        pinned: true,
        home: undefined,
        hostId: null,
        pinnedKnown: true,
      },
      taskListPin: {
        pinned: false,
        pinnedRow: null,
      },
      onSetTaskPinned,
      onSetAddressedTaskPinned,
    });

    const item = await screen.findByTestId(`tab-pin-history-${EPIC_TAB.id}`);
    expect(item.textContent).toBe("Pin");
    fireEvent.click(item);
    expect(onSetAddressedTaskPinned).toHaveBeenCalledWith(true, {
      pinned: false,
      home: undefined,
      hostId: null,
      pinnedKnown: true,
    });
  });

  it("dispatches Unpin for a restored pinned open tab with no live session in a pool build only when pinnedRow.hostId matches the epic.listPinned serving tier", async () => {
    useAuthStore.getState().setSignedIn(PROFILE, CONTEXT, []);
    vi.spyOn(routing, "readProcessHostRpcTierPlan").mockReturnValue(
      routing.createHostRpcTierPlan(poolEntry),
    );
    const servingTierSpy = vi
      .spyOn(appServingDecision, "readServingTierHostId")
      .mockReturnValue(POOL_HOST_ID);
    const onSetTaskPinned = vi.fn<(pinned: boolean) => void>();
    const onSetAddressedTaskPinned =
      vi.fn<(pinned: boolean, reading: TaskPinnedState) => void>();

    renderWithOverride({
      taskPinnedState: null,
      taskListPin: {
        pinned: true,
        pinnedRow: { home: "cloud", hostId: POOL_HOST_ID },
      },
      onSetTaskPinned,
      onSetAddressedTaskPinned,
    });

    const item = await screen.findByTestId(`tab-pin-history-${EPIC_TAB.id}`);
    expect(item.textContent).toBe("Unpin");
    expect(item.getAttribute("aria-disabled")).toBeNull();

    // Matching serving tier dispatches Unpin through the pinned peer.
    fireEvent.click(item);
    expect(onSetAddressedTaskPinned).toHaveBeenCalledTimes(1);
    expect(onSetAddressedTaskPinned).toHaveBeenCalledWith(false, {
      pinned: true,
      pinnedKnown: true,
      home: undefined,
      hostId: POOL_HOST_ID,
    });

    // When the serving tier disagrees, Unpin is refused and not dispatched.
    onSetAddressedTaskPinned.mockClear();
    servingTierSpy.mockReturnValue("host-other");
    fireEvent.click(item);
    expect(onSetAddressedTaskPinned).not.toHaveBeenCalled();
  });
});
