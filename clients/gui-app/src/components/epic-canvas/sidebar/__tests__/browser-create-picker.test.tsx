import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import "../../../../../__tests__/test-browser-apis";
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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { toastFromHostError } from "@/lib/host-error-toast";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import type { BrowserSessionsState } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import type { EpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import {
  DEFAULT_TILE_PLACEMENT_SETTINGS,
  useSettingsStore,
} from "@/stores/settings/settings-store";
import { BrowserCreatePicker } from "../browser-create-picker";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { useAuthStore } from "@/stores/auth/auth-store";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";

const bound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));

interface FakeHost {
  hostId: string;
  name: string;
  connectable: boolean;
  platform: string | null;
  health: { state: string };
  sandbox: { frozen: boolean; summary: null } | null;
  entry: null;
  item: null;
}

const state = vi.hoisted(() => ({
  hosts: [] as FakeHost[],
  pinned: "host-home",
  setSelection: vi.fn(),
  withOwner: vi.fn(),
  openTab: vi.fn(),
  openTile: vi.fn<EpicTileNavigation["openTile"]>(),
  ownerHostIds: [] as string[],
  liveDialableHostIds: [] as string[],
  canDialOwner: vi.fn(),
  scope: "cloud" as "cloud" | "local-only" | "inaccessible",
  creationScope: "cloud" as "cloud" | "local-only" | "inaccessible" | null,
  catalogStatus: "ready" as "loading" | "error" | "ready",
  localHostId: "host-home",
  /** This machine's own host, as `useReactiveLocalHostId` reports it. */
  machineHostId: null as string | null,
  /** The Browsers panel's pin, honoured (its host can serve). */
  browsersPin: null as string | null,
}));

vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => state.machineHostId,
}));

vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () => ({
    hosts: state.hosts,
    readHosts: () => state.hosts,
    isLoading: false,
    listsResolved: true,
    listsFailed: false,
    retryLists: vi.fn(),
  }),
}));
vi.mock("@/components/epic-canvas/renderers/browser-catalog-context", () => ({
  useBrowserCatalogContext: () => ({
    status: state.catalogStatus,
    scope: state.scope,
    readCreationScope: () => state.creationScope,
    records: [],
    refetch: vi.fn(),
  }),
}));
vi.mock("@/components/epic-canvas/renderers/browser-sessions-context", () => ({
  useBrowserSessionsContext: () => ({ hostId: state.localHostId }),
}));
vi.mock("@/hooks/browser/use-browser-catalog-actions", () => ({
  useBrowserCatalogActions: () => ({
    closeTab: vi.fn(),
    withOwner: state.withOwner,
    canDialOwner: state.canDialOwner,
  }),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: state.openTile }),
}));
vi.mock("@/hooks/host/use-surface-host-pin", () => ({
  useTabSurfaceKey: (kind: string, tabId: string) => `${kind}:${tabId}`,
  useSurfaceHostPin: () => ({
    selection: state.browsersPin,
    honoredSelection: state.browsersPin,
    // A simulator pin must not steer the browser suggestion.
    resolvedHostId: state.browsersPin ?? "host-vm",
    followingHostId: state.pinned,
    setSelection: state.setSelection,
  }),
}));
vi.mock("@/lib/host-error-toast", () => ({ toastFromHostError: vi.fn() }));
vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: vi.fn(),
}));

function fakeHost(
  hostId: string,
  name: string,
  health: string,
  overrides: Partial<FakeHost>,
): FakeHost {
  return {
    hostId,
    name,
    connectable: true,
    platform: null,
    health: { state: health },
    sandbox: null,
    entry: null,
    item: null,
    ...overrides,
  };
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

function wrap(children: ReactNode) {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>{children}</TooltipProvider>
    </QueryClientProvider>
  );
}

async function openPicker() {
  const user = userEvent.setup();
  render(
    wrap(
      <BrowserCreatePicker
        epicId="epic-1"
        tabId="tab-1"
        onOpened={null}
        testId="add"
        trigger="icon"
      />,
    ),
  );
  await user.click(screen.getByTestId("add"));
  await screen.findByTestId("browser-create-device-picker");
  return user;
}

describe("BrowserCreatePicker", () => {
  beforeEach(() => {
    state.hosts = [
      fakeHost("host-work", "Work Mac", "online", {}),
      fakeHost("host-home", "Home Mac", "online", {}),
      fakeHost("host-vm", "Build VM", "unknown", {}),
      fakeHost("host-nas", "NAS", "offline", {}),
    ];
    state.pinned = "host-home";
    state.scope = "cloud";
    state.creationScope = "cloud";
    state.catalogStatus = "ready";
    state.localHostId = "host-home";
    state.machineHostId = null;
    state.browsersPin = null;
    useSelectionAuthorityStore.getState().reset();
    state.setSelection.mockReset();
    state.withOwner.mockReset();
    state.openTab.mockReset();
    state.openTile.mockReset();
    state.ownerHostIds = [];
    state.liveDialableHostIds = ["host-work", "host-home", "host-vm"];
    state.canDialOwner.mockReset();
    state.canDialOwner.mockImplementation((hostId: string) =>
      state.liveDialableHostIds.includes(hostId),
    );
    useSettingsStore.setState({
      tilePlacement: DEFAULT_TILE_PLACEMENT_SETTINGS,
    });
    vi.mocked(toastFromHostError).mockReset();
    vi.mocked(reportableErrorToast).mockReset();
  });
  afterEach(() => {
    cleanup();
    bound.binding = null;
    useAuthStore.getState().setSignedOut();
    vi.unstubAllGlobals();
  });

  it("speaks and reveals the full computer name when the row shows a short name", async () => {
    state.hosts[0].name = "atlas.research.corp";
    const user = await openPicker();
    const option = screen.getByRole("option", {
      name: /atlas\.research\.corp/,
    });
    const short = within(option).getByText("atlas");
    expect(short.getAttribute("aria-hidden")).toBe("true");
    await user.hover(short);
    expect(
      await screen.findByRole("tooltip", { name: "atlas.research.corp" }),
    ).toBeTruthy();
  });

  it("keeps the opening list short and exposes unavailable rows through Browse", async () => {
    const user = await openPicker();
    const items = screen.getAllByRole("option");
    expect(items.length).toBeLessThanOrEqual(4);
    expect(screen.getByRole("option", { name: /Home Mac/ })).toBeTruthy();
    expect(screen.getByRole("option", { name: /Work Mac/ })).toBeTruthy();
    expect(
      screen.getByRole("option", { name: /Home Mac/ }).textContent,
    ).toContain("Suggested");
    await user.click(screen.getByRole("button", { name: "Browse all hosts" }));
    expect(
      screen.getByRole("option", { name: /Build VM/ }).textContent,
    ).toContain("Availability unknown");
    expect(
      screen
        .getByRole("option", { name: /Build VM/ })
        .getAttribute("aria-disabled"),
    ).not.toBe("true");
    expect(
      screen.getByRole("option", { name: /NAS/ }).getAttribute("aria-disabled"),
    ).toBe("true");
    expect(screen.getByRole("option", { name: /NAS/ }).textContent).toContain(
      "offline",
    );
    expect(screen.getByText("New browser on")).toBeTruthy();
  });

  it("offers a refresh button beside the list heading", async () => {
    const signIn = await createRealSignInBinding();
    try {
      bound.binding = signIn.binding;
      await openPicker();
      expect(
        screen.getByRole("button", { name: "Refresh hosts" }),
      ).toBeTruthy();
    } finally {
      signIn.dispose();
    }
  });

  it("suggests this machine's host over the task's", async () => {
    state.machineHostId = "host-work";
    await openPicker();
    expect(
      screen.getByRole("option", { name: /Work Mac/ }).textContent,
    ).toContain("Suggested");
    expect(
      screen.getByRole("option", { name: /Home Mac/ }).textContent,
    ).not.toContain("Suggested");
  });

  it("does not let a honoured browsers pin steer the suggestion", async () => {
    state.browsersPin = "host-work";
    await openPicker();
    expect(
      screen.getByRole("option", { name: /Home Mac/ }).textContent,
    ).toContain("Suggested");
    expect(
      screen.getByRole("option", { name: /Work Mac/ }).textContent,
    ).not.toContain("Suggested");
  });

  it("suggests the task's host when this machine's host is dead", async () => {
    state.machineHostId = "host-work";
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-work",
          kind: "local",
          teamOwned: false,
          route: "relay" as const,
        },
        {
          hostId: "host-home",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      localHostId: "host-work",
      readyComputers: ["host-work", "host-home"],
      pool: "disabled",
    });
    authority.goCold("host-work");
    await waitFor(() =>
      expect(
        authority
          .snapshot()
          .leases.find((lease) => lease.hostId === "host-work")?.status,
      ).toBe("dead"),
    );
    authority.advance(0);
    await openPicker();
    expect(
      screen.getByRole("option", { name: /Home Mac/ }).textContent,
    ).toContain("Suggested");
  });

  it("creates on the chosen device, without redirecting it or changing the task host", async () => {
    state.withOwner.mockResolvedValue(undefined);
    const user = await openPicker();
    await user.click(screen.getByRole("option", { name: /Work Mac/ }));
    await waitFor(() => expect(state.withOwner).toHaveBeenCalledTimes(1));
    expect(state.withOwner.mock.calls[0]?.[0]).toBe("host-work");
    expect(state.setSelection).not.toHaveBeenCalled();
  });

  it("does not create or pin a browser when Enter has no deliberate host choice", async () => {
    await openPicker();
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
    expect(state.withOwner).not.toHaveBeenCalled();
    expect(state.setSelection).not.toHaveBeenCalled();
    expect(screen.getByTestId("browser-create-device-picker")).toBeTruthy();
  });

  it("opens Add on the pool for a dialable device without a ready lease and opens its browser tab on that owner", async () => {
    state.hosts = [
      fakeHost("pool-browser-owner", "Pool Browser Host", "online", {}),
    ];
    state.liveDialableHostIds = ["pool-browser-owner"];
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "pool-browser-owner",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
    });

    useSettingsStore.setState({
      tilePlacement: { ...DEFAULT_TILE_PLACEMENT_SETTINGS, browser: "pip" },
    });
    state.openTab.mockResolvedValue({
      sessionId: "browser-session-1",
      tabId: "browser-tab-1",
      handoffToken: null,
    });
    state.withOwner.mockImplementation(
      async (
        hostId: string,
        action: (sessions: BrowserSessionsState) => Promise<unknown>,
      ) => {
        state.ownerHostIds.push(hostId);
        return action(fakeBrowserSessionsState(hostId));
      },
    );

    const user = await openPicker();
    expect(screen.getByTestId("add").hasAttribute("disabled")).toBe(false);
    await user.click(screen.getByRole("option", { name: /Pool Browser Host/ }));

    await waitFor(() => expect(state.openTab).toHaveBeenCalledTimes(1));
    expect(state.ownerHostIds).toEqual(["pool-browser-owner"]);
    expect(state.openTab).toHaveBeenCalledWith(null, "about:blank");
    expect(state.openTile).toHaveBeenCalledTimes(1);
    expect(state.openTile.mock.calls[0]?.[0].node).toMatchObject({
      hostId: "pool-browser-owner",
      sessionId: "browser-session-1",
      tabId: "browser-tab-1",
    });
  });

  it("opens no tab once the sign-in ended while the owner's stream was going live", async () => {
    const signIn = await createRealSignInBinding();
    try {
      bound.binding = signIn.binding;
      useSettingsStore.setState({
        tilePlacement: { ...DEFAULT_TILE_PLACEMENT_SETTINGS, browser: "pip" },
      });
      state.openTab.mockResolvedValue({
        sessionId: "browser-session-1",
        tabId: "browser-tab-1",
        handoffToken: null,
      });
      const live = Promise.withResolvers<void>();
      state.withOwner.mockImplementation(
        async (
          hostId: string,
          action: (sessions: BrowserSessionsState) => Promise<unknown>,
        ) => {
          await live.promise;
          return action(fakeBrowserSessionsState(hostId));
        },
      );
      const user = await openPicker();
      await user.click(screen.getByRole("option", { name: /Work Mac/ }));
      await waitFor(() => expect(state.withOwner).toHaveBeenCalledTimes(1));

      await signIn.switchTo("user-b");
      live.resolve();
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));

      expect(state.openTab).not.toHaveBeenCalled();
      expect(state.openTile).not.toHaveBeenCalled();
      // The toast is mocked here: the ended press is handed to it with a
      // notice that no longer shows, which is what keeps it silent.
      const [failure] = vi.mocked(toastFromHostError).mock.calls[0] ?? [];
      expect(failure).toBeInstanceOf(SettingsSaveSignInEndedError);
      if (!(failure instanceof SettingsSaveSignInEndedError))
        throw new Error("expected the ended press");
      expect(failure.notice.shows()).toBe(false);
    } finally {
      signIn.dispose();
    }
  });

  it("keeps an owner lookup failure on the ended press", async () => {
    const signIn = await createRealSignInBinding();
    try {
      bound.binding = signIn.binding;
      const lookup = Promise.withResolvers<never>();
      state.withOwner.mockReturnValue(lookup.promise);
      const user = await openPicker();
      await user.click(screen.getByRole("option", { name: /Work Mac/ }));
      await waitFor(() => expect(state.withOwner).toHaveBeenCalledTimes(1));
      await signIn.switchTo("user-b");
      lookup.reject(new Error("owner changed"));
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      const [failure] = vi.mocked(toastFromHostError).mock.calls[0] ?? [];
      expect(failure).toBeInstanceOf(SettingsSaveSignInEndedError);
      if (!(failure instanceof SettingsSaveSignInEndedError))
        throw new Error("expected ended press");
      expect(failure.notice.shows()).toBe(false);
      expect(reportableErrorToast).not.toHaveBeenCalled();
    } finally {
      signIn.dispose();
    }
  });

  it("keeps desktop Add browser inert on a cold pool with no dialable owner", () => {
    state.hosts = [
      fakeHost("offline-browser-owner", "Offline Browser Host", "online", {}),
    ];
    state.liveDialableHostIds = [];
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "offline-browser-owner",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
    });
    authority.goCold("offline-browser-owner");

    render(
      wrap(
        <BrowserCreatePicker
          epicId="epic-1"
          tabId="tab-1"
          onOpened={null}
          testId="add"
          trigger="icon"
        />,
      ),
    );

    expect(state.canDialOwner).toHaveBeenCalledWith("offline-browser-owner");
    const add = screen.getByTestId("add");
    expect(add.hasAttribute("disabled")).toBe(true);
    fireEvent.click(add);
    fireEvent.keyDown(add, { key: "Enter" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(state.withOwner).not.toHaveBeenCalled();
  });

  it("rechecks the live owner route when a device goes away after the chooser opens", async () => {
    state.hosts = [
      fakeHost("route-loss-owner", "Route Loss Host", "online", {}),
    ];
    state.liveDialableHostIds = ["route-loss-owner"];
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "route-loss-owner",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
    });

    useSettingsStore.setState({
      tilePlacement: { ...DEFAULT_TILE_PLACEMENT_SETTINGS, browser: "pip" },
    });
    state.withOwner.mockImplementation(
      async (
        hostId: string,
        action: (sessions: BrowserSessionsState) => Promise<unknown>,
      ) => {
        state.ownerHostIds.push(hostId);
        return action(fakeBrowserSessionsState(hostId));
      },
    );

    const user = await openPicker();
    state.liveDialableHostIds = [];
    state.canDialOwner.mockClear();
    act(() => {
      authority.goCold("route-loss-owner");
    });
    await user.click(screen.getByRole("option", { name: /Route Loss Host/ }));

    expect(state.canDialOwner).toHaveBeenCalledWith("route-loss-owner");
    expect(state.ownerHostIds).toEqual([]);
    expect(state.withOwner).not.toHaveBeenCalled();
    expect(state.openTab).not.toHaveBeenCalled();
    expect(state.openTile).not.toHaveBeenCalled();
  });

  it("reports a failed creation without exposing detail, makes no second attempt elsewhere, and offers the picker again", async () => {
    state.withOwner.mockRejectedValue(
      new Error("Couldn't connect to this device. Try again."),
    );
    const user = await openPicker();
    await user.click(screen.getByRole("option", { name: /Work Mac/ }));
    await waitFor(() =>
      expect(reportableErrorToast).toHaveBeenCalledWith(
        "Couldn't connect to this device. Try again.",
        undefined,
        {
          title: "Couldn't add browser",
          message: null,
          code: null,
          source: "Browsers",
        },
      ),
    );
    expect(toastFromHostError).not.toHaveBeenCalled();
    expect(state.withOwner).toHaveBeenCalledTimes(1);
    expect(state.openTile).not.toHaveBeenCalled();
    expect(state.setSelection).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByTestId("add").hasAttribute("disabled")).toBe(false),
    );
  });

  it("hands a host refusal to the shared host-error toast with the error itself", async () => {
    const refusal = new HostRpcError({
      code: "RPC_ERROR",
      message: "browser.sessions refused",
      requestId: "req-1",
      method: "browser.sessions",
      fatalDetails: null,
    });
    state.withOwner.mockRejectedValue(refusal);
    const user = await openPicker();
    await user.click(screen.getByRole("option", { name: /Work Mac/ }));
    await waitFor(() =>
      expect(toastFromHostError).toHaveBeenCalledWith(
        refusal,
        "Couldn't add browser.",
      ),
    );
    expect(reportableErrorToast).not.toHaveBeenCalled();
    expect(state.withOwner).toHaveBeenCalledTimes(1);
    expect(state.openTile).not.toHaveBeenCalled();
    expect(state.setSelection).not.toHaveBeenCalled();
  });

  it("offers only the owning device for a local-only task", async () => {
    state.scope = "local-only";
    state.creationScope = "local-only";
    state.localHostId = "host-work";
    await openPicker();
    expect(
      screen.getAllByRole("option").map((item) => item.textContent),
    ).toEqual([expect.stringContaining("Work Mac")]);
  });

  it.each(["loading", "error"] as const)(
    "limits browser creation to the task owner while the catalog is %s and has no confirmed scope",
    async (status) => {
      state.catalogStatus = status;
      state.scope = "cloud";
      state.creationScope = null;
      state.localHostId = "host-home";

      await openPicker();

      const options = screen.getAllByRole("option");
      expect(options).toHaveLength(1);
      expect(options[0]?.textContent).toContain("Home Mac");
      expect(screen.queryByRole("option", { name: /Work Mac/ })).toBeNull();
    },
  );

  it("keeps a cached local-only catalog scope owner-only while the current read errors", async () => {
    state.catalogStatus = "error";
    state.scope = "cloud";
    state.creationScope = "local-only";
    state.localHostId = "host-home";

    await openPicker();

    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.getByRole("option", { name: /Home Mac/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /Work Mac/ })).toBeNull();
  });

  it("does not open or send on a selected owner after catalog scope narrows while connecting", async () => {
    state.localHostId = "host-home";
    const route = Promise.withResolvers<void>();
    state.withOwner.mockImplementation(
      async (
        hostId: string,
        action: (sessions: BrowserSessionsState) => Promise<unknown>,
      ) => {
        state.ownerHostIds.push(hostId);
        await route.promise;
        return action(fakeBrowserSessionsState(hostId));
      },
    );
    const user = await openPicker();
    await user.click(screen.getByRole("option", { name: /Work Mac/ }));
    await waitFor(() => expect(state.withOwner).toHaveBeenCalledTimes(1));

    state.creationScope = "local-only";
    state.scope = "local-only";
    state.localHostId = "host-home";
    route.resolve();
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));

    expect(state.ownerHostIds).toEqual(["host-work"]);
    expect(state.openTab).not.toHaveBeenCalled();
    expect(state.openTile).not.toHaveBeenCalled();
  });

  it("is unavailable for a task whose browsers this account cannot reach", () => {
    state.scope = "inaccessible";
    state.creationScope = "inaccessible";
    render(
      wrap(
        <BrowserCreatePicker
          epicId="epic-1"
          tabId="tab-1"
          onOpened={null}
          testId="add"
          trigger="label"
        />,
      ),
    );
    expect(screen.getByTestId("add").hasAttribute("disabled")).toBe(true);
  });

  it("New browser on an accepted remote computer uses openTabOnWindow in PiP mode", async () => {
    useSettingsStore.setState({
      tilePlacement: { ...DEFAULT_TILE_PLACEMENT_SETTINGS, browser: "pip" },
    });
    const openTabOnWindow = vi.fn(() =>
      Promise.resolve({
        ok: true as const,
        placement: "placed" as const,
        sessionId: "remote-sess-1",
        tabId: "remote-tab-1",
        handoffToken: null,
      }),
    );
    state.withOwner.mockImplementation(
      async (
        hostId: string,
        action: (sessions: BrowserSessionsState) => Promise<unknown>,
      ) =>
        action({
          ...fakeBrowserSessionsState(hostId),
          canMaterializeElectron: true,
          remoteDesktopAcceptance: {
            desktopWindowId: "win-1",
            accepted: true,
            refusalReason: null,
          },
          remoteDesktopPlacementPending: false,
          openTabOnWindow,
        }),
    );

    const user = await openPicker();
    await user.click(screen.getByRole("option", { name: /Home Mac/ }));

    await waitFor(() => expect(openTabOnWindow).toHaveBeenCalledTimes(1));
    expect(openTabOnWindow).toHaveBeenCalledWith(
      null,
      null,
      "about:blank",
      "win-1",
    );
    expect(state.openTab).not.toHaveBeenCalled();
    expect(toastFromHostError).not.toHaveBeenCalled();
  });

  it.each([
    [
      "refused",
      {
        desktopWindowId: "win-1",
        accepted: false,
        refusalReason: "host_disallows_remote_runtime" as const,
      },
    ],
    ["older host (null acceptance)", null],
  ])(
    "New browser on a %s remote computer falls back to streamed openTab instead of failing",
    async (_label, acceptance) => {
      useSettingsStore.setState({
        tilePlacement: { ...DEFAULT_TILE_PLACEMENT_SETTINGS, browser: "pip" },
      });
      const openTabOnWindow = vi.fn();
      state.withOwner.mockImplementation(
        async (
          hostId: string,
          action: (sessions: BrowserSessionsState) => Promise<unknown>,
        ) =>
          action({
            ...fakeBrowserSessionsState(hostId),
            canMaterializeElectron: false,
            remoteDesktopAcceptance: acceptance,
            remoteDesktopPlacementPending: false,
            openTabOnWindow,
          }),
      );

      const user = await openPicker();
      await user.click(
        screen.getByRole("button", { name: "Browse all hosts" }),
      );
      await user.click(screen.getByRole("option", { name: /Build VM/ }));

      await waitFor(() => expect(state.openTab).toHaveBeenCalledTimes(1));
      expect(openTabOnWindow).not.toHaveBeenCalled();
      expect(toastFromHostError).not.toHaveBeenCalled();
      expect(reportableErrorToast).not.toHaveBeenCalled();
      expect(state.openTile).toHaveBeenCalledTimes(1);
    },
  );
});

function fakeBrowserSessionsState(hostId: string): BrowserSessionsState {
  return {
    viewports: {},
    setViewport: () => Promise.resolve(),
    reportViewport: () => undefined,
    hostId,
    lifecycle: "live",
    inventoryReady: true,
    canMaterializeElectron: false,
    remoteDesktopAcceptance: null,
    remoteDesktopPlacementPending: false,
    reopenTabHere: null,
    openTabOnWindow: () => Promise.reject(new Error("not used")),
    prepareOpenTabOnWindow: () => {
      throw new Error("not used");
    },
    connectionGeneration: 1,
    items: [],
    errorMessage: null,
    retry: () => undefined,
    openTab: (sessionId, url) => {
      state.openTab(sessionId, url);
      return Promise.resolve({
        sessionId: "browser-session-1",
        tabId: "browser-tab-1",
        handoffToken: null,
      });
    },
    prepareOpenTab: () => {
      throw new Error("The PiP placement does not prepare a canvas tab.");
    },
    closeTab: () => Promise.resolve(),
    attachTab: () => Promise.resolve(),
    moveTab: () => Promise.resolve(),
  };
}
