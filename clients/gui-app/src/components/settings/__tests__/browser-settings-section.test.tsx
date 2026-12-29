import "../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserSettingsSection } from "@/components/settings/browser-settings-section";
import { FakeBrowserViewBridge } from "@/lib/browser-view/__tests__/fake-browser-view-bridge";
import { useBrowserFocusStore } from "@/stores/settings/browser-focus-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { BrowserSaveLoginsController } from "@/lib/browser-view/use-browser-save-logins";
import type {
  BrowserSavedLoginSite,
  BrowserSavedLoginSitesResponse,
} from "@traycer/protocol/host/browser/contracts";

type PreFieldSavedLoginSite = Omit<
  BrowserSavedLoginSite,
  "contributedByHostId"
>;
type SavedLoginSitesAnswer =
  | BrowserSavedLoginSitesResponse
  | {
      readonly kind: "sites";
      readonly sites: readonly (
        | BrowserSavedLoginSite
        | PreFieldSavedLoginSite
      )[];
    };

const saveLogins = vi.hoisted((): { current: BrowserSaveLoginsController } => ({
  current: {
    enabled: true,
    pending: false,
    setEnabled: () => Promise.resolve(null),
  },
}));
const sites = vi.hoisted((): { current: SavedLoginSitesAnswer | null } => ({
  current: null,
}));
const queryState = vi.hoisted(() => ({ isLoading: false, isError: false }));
const refetch = vi.hoisted(() => vi.fn());
const readSites = vi.hoisted(() => vi.fn());
const hostDirectory = vi.hoisted(
  (): {
    selectedHostId: string;
    owners: Record<string, HostOwnerPrincipal | undefined>;
    localHostId: string | null;
    labels: Record<string, string | undefined>;
  } => ({
    selectedHostId: "host-1",
    owners: {},
    localHostId: null,
    labels: {},
  }),
);
const hostBinding = vi.hoisted((): { current: object | null } => ({
  current: null,
}));
const browserView = vi.hoisted(() => ({
  forgetLogins: vi.fn(() => Promise.resolve(true)),
  clearSavedLoginSite: vi.fn((_domain: string) => Promise.resolve(true)),
}));
const browserViewState = vi.hoisted((): { current: object } => ({
  current: {},
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => ({ browserView: browserViewState.current }),
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => hostBinding.current,
}));

vi.mock("@/lib/browser-view/use-browser-save-logins", () => ({
  useBrowserSaveLogins: () => saveLogins.current,
}));

vi.mock("@/hooks/browser/use-browser-saved-login-sites-query", () => ({
  BROWSER_SAVED_LOGIN_SITES_METHOD: "browser.savedLoginSites",
  useBrowserSavedLoginSitesQuery: ({ enabled }: { enabled: boolean }) => {
    if (enabled) readSites(hostDirectory.selectedHostId);
    return {
      data: sites.current,
      isLoading: queryState.isLoading,
      isError: queryState.isError,
      refetch,
    };
  },
}));

vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => hostDirectory.localHostId,
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null) => {
    if (hostId === null) return null;
    const label = hostDirectory.labels[hostId];
    const owner = hostDirectory.owners[hostId];
    return label === undefined && owner === undefined
      ? null
      : { label: label ?? hostId, owner };
  },
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => hostDirectory.selectedHostId,
}));

function controller(
  overrides: Partial<BrowserSaveLoginsController>,
): BrowserSaveLoginsController {
  return {
    enabled: true,
    pending: false,
    setEnabled: vi.fn(() => Promise.resolve(null)),
    ...overrides,
  };
}

function savedSite(
  domain: string,
  contributedByHostId: string | null,
): BrowserSavedLoginSite {
  return { domain, lastSeen: Date.now(), contributedByHostId };
}

function agentOpenedTabsStub(): ReactNode {
  return <div data-testid="agent-opened-tabs-stub">Agent-opened tabs stub</div>;
}

function browserSettingsSection(): ReactNode {
  return <BrowserSettingsSection agentOpenedTabsRow={agentOpenedTabsStub()} />;
}

function renderSection(
  current: BrowserSaveLoginsController,
  data: SavedLoginSitesAnswer | null,
) {
  saveLogins.current = current;
  sites.current = data;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(browserSettingsSection(), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

function toggle(): HTMLElement {
  return screen.getByRole("switch", {
    name: "Save website sessions on this computer",
  });
}

function openManager(): HTMLElement {
  fireEvent.click(
    screen.getByRole("button", { name: /^(View all|Manage all)/ }),
  );
  return screen.getByRole("dialog", { name: "Saved website sessions" });
}

describe("<BrowserSettingsSection /> website sessions", () => {
  beforeEach(() => {
    refetch.mockImplementation(() =>
      Promise.resolve({ isSuccess: true, data: sites.current }),
    );
    browserViewState.current = browserView;
    hostBinding.current = {};
  });

  afterEach(() => {
    cleanup();
    browserView.forgetLogins.mockClear();
    browserView.clearSavedLoginSite.mockClear();
    refetch.mockClear();
    sites.current = null;
    queryState.isLoading = false;
    queryState.isError = false;
    readSites.mockClear();
    hostDirectory.selectedHostId = "host-1";
    hostDirectory.owners = {};
    hostDirectory.localHostId = null;
    hostDirectory.labels = {};
    hostBinding.current = {};
    useBrowserFocusStore.setState({ openImportLogins: false });
    useSettingsStore.setState({ browserDevOrigins: [] });
  });

  it("reflects the computer's saving decision", () => {
    renderSection(controller({ enabled: true }), null);

    expect(toggle().getAttribute("data-state")).toBe("checked");
  });

  it("renders nothing until the browser bridge has answered", () => {
    renderSection(controller({ enabled: null }), null);

    expect(screen.queryByText("Website sessions")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("turns saving on immediately", () => {
    const current = controller({ enabled: false });
    renderSection(current, null);

    fireEvent.click(toggle());

    expect(current.setEnabled).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("turns saving off only after confirmation", () => {
    const current = controller({ enabled: true });
    renderSection(current, null);

    fireEvent.click(toggle());
    expect(current.setEnabled).not.toHaveBeenCalled();
    expect(screen.getByText("Stop saving website sessions?")).not.toBeNull();
    expect(
      screen.getByText(
        "Tabs on this desktop may reload signed out. Existing sessions stay saved.",
      ),
    ).not.toBeNull();

    fireEvent.click(screen.getByTestId("confirm-action"));

    expect(current.setEnabled).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("does not turn saving off when confirmation is cancelled", () => {
    const current = controller({ enabled: true });
    renderSection(current, null);

    fireEvent.click(toggle());
    fireEvent.click(screen.getByTestId("confirm-cancel"));

    expect(current.setEnabled).not.toHaveBeenCalled();
  });

  it("renders no website-session group without a host runtime", () => {
    hostBinding.current = null;
    useSettingsStore.setState({ browserDevOrigins: ["http://localhost:5173"] });
    renderSection(controller({ enabled: true }), {
      kind: "sites",
      sites: [savedSite("example.com", null)],
    });

    expect(screen.queryByText("Website sessions")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getByText("Detected dev origins")).not.toBeNull();
  });

  it("shows three alphabetical previews and discloses the exact remainder", () => {
    renderSection(controller({}), {
      kind: "sites",
      sites: [
        savedSite("zulu.example", null),
        savedSite("beta.example", null),
        savedSite("alpha.example", null),
        savedSite("echo.example", null),
        savedSite("delta.example", null),
      ],
    });

    const preview = screen.getByRole("list", {
      name: "First three saved sites",
    });
    expect(
      within(preview)
        .getAllByRole("listitem")
        .map((row) => row.textContent),
    ).toEqual(["alpha.example", "beta.example", "delta.example"]);
    expect(screen.queryByText("echo.example")).toBeNull();
    expect(
      screen.getByRole("button", { name: "View all 2 more sites" }),
    ).not.toBeNull();
    expect(screen.queryByText("Just now")).toBeNull();

    const manager = openManager();
    expect(
      within(manager)
        .getAllByRole("listitem")
        .map((row) => row.textContent.replace("Remove", "")),
    ).toEqual([
      "alpha.example",
      "beta.example",
      "delta.example",
      "echo.example",
      "zulu.example",
    ]);
  });

  it("searches the side sheet and distinguishes an empty search", () => {
    renderSection(controller({}), {
      kind: "sites",
      sites: [
        savedSite("alpha.example", null),
        savedSite("beta.example", null),
      ],
    });
    const manager = openManager();
    const search = within(manager).getByLabelText("Search saved sites");

    fireEvent.change(search, { target: { value: "missing" } });

    expect(within(manager).getByText("0 of 2 sites")).not.toBeNull();
    expect(within(manager).getByText("No matching sites")).not.toBeNull();
    expect(
      within(manager).queryByRole("button", { name: "Choose source…" }),
    ).toBeNull();

    fireEvent.click(
      within(manager).getByRole("button", { name: "Clear search" }),
    );
    expect(within(manager).getByText("2 sites")).not.toBeNull();
  });

  it.each<{ readonly state: string; readonly data: SavedLoginSitesAnswer }>([
    {
      state: "listed",
      data: { kind: "sites", sites: [savedSite("example.com", null)] },
    },
    { state: "locked", data: { kind: "sealed" } },
  ])(
    "says that saved sessions are shared with personal computers and sandboxes while $state",
    ({ data }) => {
      renderSection(controller({}), data);

      expect(
        screen.getByText(
          "Shared with your personal computers and sandboxes. Removing a site may sign you out there.",
        ),
      ).not.toBeNull();
    },
  );

  it("keeps the desktop controls but skips the saved sites on a team computer", () => {
    hostDirectory.owners["host-1"] = {
      kind: "team",
      id: "studio",
      name: "Studio",
    };
    renderSection(controller({}), { kind: "sealed" });

    expect(readSites).not.toHaveBeenCalled();
    expect(screen.queryByText("Saved website sessions")).toBeNull();
    expect(screen.queryByText("Locked")).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove all…" })).toBeNull();
    expect(toggle()).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Choose source…" }),
    ).not.toBeNull();
  });

  it("follows the selected computer as ownership becomes known and the selection changes", () => {
    hostDirectory.labels["host-1"] = "Studio";
    hostDirectory.owners.personal = { kind: "user", id: "alex" };
    const view = renderSection(controller({}), { kind: "sealed" });
    expect(readSites).toHaveBeenCalledWith("host-1");
    expect(screen.getByText("Locked")).not.toBeNull();

    readSites.mockClear();
    hostDirectory.owners["host-1"] = {
      kind: "team",
      id: "studio",
      name: "Studio",
    };
    view.rerender(browserSettingsSection());
    expect(screen.queryByText("Saved website sessions")).toBeNull();
    expect(readSites).not.toHaveBeenCalled();

    hostDirectory.selectedHostId = "personal";
    view.rerender(browserSettingsSection());
    expect(readSites).toHaveBeenCalledWith("personal");
    expect(screen.getByRole("button", { name: "Remove all…" })).not.toBeNull();

    hostDirectory.selectedHostId = "host-1";
    view.rerender(browserSettingsSection());
    expect(screen.queryByRole("button", { name: "Remove all…" })).toBeNull();
    expect(readSites).not.toHaveBeenCalledWith("host-1");
  });

  it("keeps remove-all available when a personal computer's collection is sealed", async () => {
    hostDirectory.owners["host-1"] = { kind: "user", id: "alex" };
    renderSection(controller({}), { kind: "sealed" });

    expect(screen.getByText("Locked")).not.toBeNull();
    expect(
      screen.getByText(/Connect this desktop to unlock saved website sessions/),
    ).not.toBeNull();
    expect(screen.queryByText("0 sites")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Remove all…" }));
    await waitFor(() => {
      expect(browserView.forgetLogins).toHaveBeenCalledTimes(1);
      expect(refetch).toHaveBeenCalledTimes(1);
    });
    expect(
      screen.queryByText("Not removed on every computer. Try again."),
    ).toBeNull();
  });

  it.each([
    { action: "first removal", cached: null, prior: "finished" },
    {
      action: "retry",
      cached: { state: "incomplete", attemptId: "cached" },
      prior: "incomplete",
    },
  ] as const)(
    "waits past a prior result that arrived during the $action dialog",
    async ({ cached, prior }) => {
      vi.useFakeTimers();
      try {
        const dialog = Promise.withResolvers<boolean>();
        browserView.forgetLogins.mockReturnValueOnce(dialog.promise);
        const view = renderSection(controller({}), {
          kind: "sealed",
          removal: cached,
        });
        fireEvent.click(screen.getByRole("button", { name: "Remove all…" }));
        await act(() => vi.advanceTimersByTimeAsync(0));
        expect(browserView.forgetLogins).toHaveBeenCalledTimes(1);
        sites.current = {
          kind: "sealed",
          removal: { state: prior, attemptId: "previous" },
        };
        view.rerender(browserSettingsSection());
        expect(refetch).toHaveBeenCalledTimes(1);
        await act(async () => {
          dialog.resolve(true);
          await dialog.promise;
        });
        expect(refetch).toHaveBeenCalledTimes(2);
        view.rerender(browserSettingsSection());
        await act(() => vi.advanceTimersByTimeAsync(1000));
        expect(refetch.mock.calls.length).toBeGreaterThan(2);
        if (cached)
          expect(
            screen.getByText(/Some saved login data couldn’t/),
          ).not.toBeNull();
        await act(() => vi.advanceTimersByTimeAsync(60_000));
        expect(screen.getByText(/Couldn’t confirm removal/)).not.toBeNull();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("keeps an incomplete removal visible across stale and working replies until retry finishes", async () => {
    const warning =
      "Some saved login data couldn’t be removed on this computer. Try Remove all again.";
    const failed: BrowserSavedLoginSitesResponse = {
      kind: "sealed",
      removal: { state: "incomplete", attemptId: "first" },
    };
    const view = renderSection(controller({}), failed);
    expect(screen.getByText(warning)).not.toBeNull();
    expect(screen.queryByText("Locked")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove all…" }));
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(2));
    for (const removal of [
      { state: "finished", attemptId: "first" },
      { state: "working", attemptId: "retry" },
    ] as const) {
      sites.current = { kind: "sealed", removal };
      view.rerender(browserSettingsSection());
      expect(screen.getByText(warning)).not.toBeNull();
    }
    sites.current = {
      kind: "sealed",
      removal: { state: "finished", attemptId: "retry" },
    };
    view.rerender(browserSettingsSection());
    expect(screen.queryByText(warning)).toBeNull();
    expect(screen.getByText("Locked")).not.toBeNull();
  });

  it("checks beyond an early read, gives failure priority over stale sites and scopes retry to the selected computer", async () => {
    vi.useFakeTimers();
    try {
      const view = renderSection(controller({}), {
        kind: "sealed",
        removal: null,
      });
      fireEvent.click(screen.getByRole("button", { name: "Remove all…" }));
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(refetch).toHaveBeenCalledTimes(2);
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(refetch.mock.calls.length).toBeGreaterThan(2);
      sites.current = {
        kind: "sites",
        sites: [savedSite("example.org", null)],
        removal: { state: "incomplete", attemptId: "first" },
      };
      view.rerender(browserSettingsSection());
      expect(screen.getByText(/Some saved login data couldn’t/)).not.toBeNull();
      expect(screen.queryByText("example.org")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Remove all…" }));
      await act(() => vi.advanceTimersByTimeAsync(0));
      hostDirectory.selectedHostId = "second";
      sites.current = { kind: "sealed", removal: null };
      view.rerender(browserSettingsSection());
      const calls = refetch.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(refetch).toHaveBeenCalledTimes(calls);
      expect(screen.getByText("Locked")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds checks for a removal already working on open and offers a refresh", async () => {
    vi.useFakeTimers();
    try {
      renderSection(controller({}), {
        kind: "sealed",
        removal: { state: "working", attemptId: "first" },
      });
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(screen.getByText(/Couldn’t confirm removal/)).not.toBeNull();
      const calls = refetch.mock.calls.length;
      expect(calls).toBeGreaterThan(0);
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(refetch).toHaveBeenCalledTimes(calls);
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(refetch).toHaveBeenCalledTimes(calls + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows an unsent Remove all while locked and clears the warning on a successful retry", async () => {
    browserView.forgetLogins.mockRejectedValueOnce(
      new Error("Connection lost during confirmation"),
    );
    renderSection(controller({}), { kind: "sealed" });
    const remove = screen.getByRole("button", { name: "Remove all…" });
    fireEvent.click(remove);
    const warning = await screen.findByText(
      "Not removed on every computer. Try again.",
    );
    expect(refetch).not.toHaveBeenCalled();
    fireEvent.click(remove);
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
    expect(warning.isConnected).toBe(false);
  });

  it("keeps rows after a failed Remove all and stays quiet on native cancellation", async () => {
    browserView.forgetLogins
      .mockRejectedValueOnce(new Error("One send failed"))
      .mockResolvedValueOnce(false);
    renderSection(controller({}), {
      kind: "sites",
      sites: [savedSite("example.com", null)],
    });
    const manager = within(openManager());
    const remove = manager.getByRole("button", { name: "Remove all…" });
    fireEvent.click(remove);
    const message = "Not removed on every computer. Try again.";
    expect(await manager.findByText(message)).not.toBeNull();
    expect(manager.getByText("example.com")).not.toBeNull();
    fireEvent.click(remove);
    await waitFor(() => expect(manager.queryByText(message)).toBeNull());
    expect(
      manager.queryByText(
        "Removal requested. This computer can’t confirm removal.",
      ),
    ).toBeNull();
    expect(manager.getByText("example.com")).not.toBeNull();
    expect(refetch).not.toHaveBeenCalled();
  });

  it("keeps remote-host attribution in both previews and manager rows", () => {
    hostDirectory.localHostId = "host-here";
    hostDirectory.labels = {
      "host-here": "This Mac",
      "host-there": "Studio Mac",
    };
    const preFieldSite: PreFieldSavedLoginSite = {
      domain: "legacy.example",
      lastSeen: Date.now(),
    };
    renderSection(controller({}), {
      kind: "sites",
      sites: [
        savedSite("remote.example", "host-there"),
        savedSite("local.example", "host-here"),
        preFieldSite,
      ],
    });

    const preview = screen.getByRole("list", {
      name: "First three saved sites",
    });
    expect(
      within(preview).getByText("Includes a sign-in from Studio Mac"),
    ).not.toBeNull();
    expect(within(preview).queryByText(/This Mac/)).toBeNull();

    const manager = openManager();
    expect(
      within(manager).getByText("Includes a sign-in from Studio Mac"),
    ).not.toBeNull();
    expect(
      within(manager).queryByText("Includes a sign-in from This Mac"),
    ).toBeNull();
    expect(within(manager).queryByText("Includes a sign-in from")).toBeNull();
  });

  it("shows loading and recoverable failure states", () => {
    queryState.isLoading = true;
    const view = renderSection(controller({}), null);
    expect(screen.getByText("Loading…")).not.toBeNull();

    queryState.isLoading = false;
    queryState.isError = true;
    view.rerender(browserSettingsSection());
    expect(screen.getByText("Unavailable")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("shows a genuine empty collection without an unnecessary disclosure", () => {
    renderSection(controller({}), { kind: "sites", sites: [] });

    expect(screen.getByText("0 sites")).not.toBeNull();
    expect(
      screen.queryByRole("list", { name: "First three saved sites" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^(View all|Manage all)/ }),
    ).toBeNull();
  });

  it("removes one site only after main confirms", async () => {
    renderSection(controller({}), {
      kind: "sites",
      sites: [savedSite("example.com", null), savedSite("example.org", null)],
    });
    const manager = openManager();

    fireEvent.click(
      within(manager).getByRole("button", {
        name: "Remove saved website session for example.com",
      }),
    );

    expect(browserView.clearSavedLoginSite).toHaveBeenCalledWith("example.com");
    await waitFor(() => {
      expect(refetch).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByText("example.com")).toBeNull();
    expect(screen.getAllByText("example.org").length).toBeGreaterThan(0);
  });

  it("holds an optimistic removal through a stale reply, then releases it", async () => {
    const bothSites: BrowserSavedLoginSitesResponse = {
      kind: "sites",
      sites: [savedSite("example.com", null), savedSite("example.org", null)],
    };
    saveLogins.current = controller({});
    sites.current = bothSites;
    const view = render(browserSettingsSection());
    const manager = openManager();

    fireEvent.click(
      within(manager).getByRole("button", {
        name: "Remove saved website session for example.com",
      }),
    );
    await waitFor(() => {
      expect(screen.queryByText("example.com")).toBeNull();
    });

    view.rerender(browserSettingsSection());
    expect(screen.queryByText("example.com")).toBeNull();

    sites.current = {
      kind: "sites",
      sites: [savedSite("example.org", null)],
    };
    view.rerender(browserSettingsSection());
    sites.current = bothSites;
    view.rerender(browserSettingsSection());

    expect(screen.getAllByText("example.com").length).toBeGreaterThan(0);
  });

  it("leaves a site in place when main declines or rejects", async () => {
    browserView.clearSavedLoginSite
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error("the main process went away"));
    renderSection(controller({}), {
      kind: "sites",
      sites: [savedSite("example.com", null)],
    });
    const manager = openManager();
    const remove = () =>
      within(manager).getByRole("button", {
        name: "Remove saved website session for example.com",
      });

    fireEvent.click(remove());
    await waitFor(() => {
      expect(browserView.clearSavedLoginSite).toHaveBeenCalledTimes(1);
    });
    expect(remove()).not.toBeNull();

    fireEvent.click(remove());
    await waitFor(() => {
      expect(browserView.clearSavedLoginSite).toHaveBeenCalledTimes(2);
    });
    expect(remove()).not.toBeNull();
    expect(refetch).not.toHaveBeenCalled();
  });

  it("shows a read error in the open sheet without sending Remove all", async () => {
    renderSection(controller({}), {
      kind: "sites",
      sites: [savedSite("example.com", null)],
      removal: null,
    });
    const sheet = within(openManager());
    refetch.mockResolvedValueOnce({ isSuccess: false });
    fireEvent.click(sheet.getByRole("button", { name: "Remove all…" }));
    expect(
      await sheet.findByText(/Couldn’t read saved website sessions/),
    ).not.toBeNull();
    expect(browserView.forgetLogins).not.toHaveBeenCalled();
    expect(sheet.getByText("example.com")).not.toBeNull();
  });

  it("keeps the sheet open on remove all and reveals the import next step", async () => {
    const bridge = new FakeBrowserViewBridge({});
    const forgetLogins = vi.spyOn(bridge, "forgetLogins");
    browserViewState.current = bridge;
    renderSection(controller({}), {
      kind: "sites",
      sites: [savedSite("example.com", null), savedSite("example.org", null)],
    });
    const manager = openManager();

    fireEvent.click(
      within(manager).getByRole("button", { name: "Remove all…" }),
    );

    expect(forgetLogins).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("confirm-action")).toBeNull();
    await waitFor(() => {
      expect(
        within(manager).getByText("No saved website sessions"),
      ).not.toBeNull();
    });
    expect(
      within(manager).getByText(
        "Removal requested. This computer can’t confirm removal.",
      ),
    ).not.toBeNull();
    expect(
      within(manager).queryByText("Not removed on every computer. Try again."),
    ).toBeNull();
    expect(
      within(manager).getByRole("button", { name: "Choose source…" }),
    ).not.toBeNull();
    expect(
      within(manager).getByRole("button", { name: "Done" }),
    ).not.toBeNull();

    fireEvent.click(
      within(manager).getByRole("button", { name: "Choose source…" }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("import-logins-dialog")).not.toBeNull();
    });
    expect(
      screen.queryByRole("dialog", { name: "Saved website sessions" }),
    ).toBeNull();
  });

  it("keeps previews manageable while saving is paused and disables import with a reason", () => {
    renderSection(controller({ enabled: false }), {
      kind: "sites",
      sites: [savedSite("example.com", null), savedSite("example.org", null)],
    });

    expect(screen.getByText("example.com")).not.toBeNull();
    expect(
      screen.getByText(
        "Saving is paused on this computer. Existing sessions stay available to manage.",
      ),
    ).not.toBeNull();
    const importButton = screen.getByRole("button", { name: "Choose source…" });
    expect(importButton.hasAttribute("disabled")).toBe(true);
    expect(
      screen.getByText("Turn on Save website sessions first."),
    ).not.toBeNull();
  });

  it("opens the existing import flow from the outcome-led row", async () => {
    browserViewState.current = new FakeBrowserViewBridge({});
    renderSection(controller({ enabled: true }), null);

    fireEvent.click(screen.getByRole("button", { name: "Choose source…" }));

    await waitFor(() => {
      expect(screen.getByTestId("import-logins-dialog")).not.toBeNull();
    });
    expect(
      screen.getByRole("heading", {
        name: "Import logins from another browser",
      }),
    ).not.toBeNull();
  });

  describe("the import intent", () => {
    it("opens the import flow on mount without a click", async () => {
      browserViewState.current = new FakeBrowserViewBridge({});
      useBrowserFocusStore.getState().requestImportLogins();

      renderSection(controller({ enabled: true }), null);

      await waitFor(() => {
        expect(screen.getByTestId("import-logins-dialog")).not.toBeNull();
      });
    });

    it("consumes the intent when the dialog closes", async () => {
      browserViewState.current = new FakeBrowserViewBridge({});
      useBrowserFocusStore.getState().requestImportLogins();
      renderSection(controller({ enabled: true }), null);
      await waitFor(() => {
        expect(screen.getByTestId("import-logins-dialog")).not.toBeNull();
      });

      fireEvent.keyDown(document, { key: "Escape" });

      await waitFor(() => {
        expect(screen.queryByTestId("import-logins-dialog")).toBeNull();
      });
      expect(useBrowserFocusStore.getState().openImportLogins).toBe(false);
    });

    it("drops an intent while session saving is off", async () => {
      browserViewState.current = new FakeBrowserViewBridge({
        saveLogins: false,
      });
      useBrowserFocusStore.getState().requestImportLogins();

      renderSection(controller({ enabled: false }), null);

      await waitFor(() => {
        expect(useBrowserFocusStore.getState().openImportLogins).toBe(false);
      });
      expect(screen.queryByTestId("import-logins-dialog")).toBeNull();
    });
  });
});

describe("<BrowserSettingsSection /> Agents group", () => {
  afterEach(() => {
    cleanup();
    hostBinding.current = {};
    useSettingsStore.setState({ browserDevOrigins: [] });
  });

  it("renders the Agents group with only the passed row when no origins exist", () => {
    hostBinding.current = {};
    useSettingsStore.setState({ browserDevOrigins: [] });
    renderSection(controller({ enabled: true }), null);

    const group = screen.getByTestId("settings-browser-agents");
    expect(group.contains(screen.getByTestId("agent-opened-tabs-stub"))).toBe(
      true,
    );
    // The agent-access switch moved to Personal > Browser agent access; the
    // Browser page never draws it, whatever the host advertises.
    expect(
      screen.queryByRole("switch", {
        name: "Let agents use the in-app browser",
      }),
    ).toBeNull();
    expect(screen.queryByText("Detected dev origins")).toBeNull();
  });

  it("renders the passed row and the detected origins, and still no access switch", () => {
    hostBinding.current = {};
    useSettingsStore.setState({ browserDevOrigins: ["http://localhost:3000"] });
    renderSection(controller({ enabled: true }), null);

    const group = screen.getByTestId("settings-browser-agents");
    expect(group.contains(screen.getByTestId("agent-opened-tabs-stub"))).toBe(
      true,
    );
    expect(group.contains(screen.getByText("Detected dev origins"))).toBe(true);
    expect(
      screen.queryByRole("switch", {
        name: "Let agents use the in-app browser",
      }),
    ).toBeNull();
  });
});
