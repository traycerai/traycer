// The Overview re-provides a scoped STREAM binding beside its unary one (for
// the Data & migration group), and the real hook reads `useAuthService` -
// which this suite deliberately does not stand up. `null` keeps the panel on
// the ambient stream, the arrangement every assertion below already assumed.
vi.mock("@/components/settings/host-scope/use-scoped-stream-binding", () => ({
  useScopedStreamBinding: () => null,
}));

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { HostSettingsPanel } from "@/components/settings/panels/host-settings-panel";
import {
  buildOverviewManagement,
  makeInstalledRecord,
  selectHostOverviewTab,
} from "@/components/settings/panels/__tests__/host-overview-test-support";
import { isConcealed } from "@/components/settings/host-scope/concealment-test-helpers";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";

/**
 * Update policy is an account write (`PATCH /api/v3/hosts/:id`) applied on
 * check-in. The local CLI console can recover a down host. Neither needs a
 * route to the host, unlike snapshots and version listings.
 */

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() },
}));

const scopeMocks: { overrides: Partial<HostScope> } = vi.hoisted(() => ({
  overrides: {},
}));

vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
      defaultsToFirstHost: false,
    },
    useHostScope: () => ({
      ...hostScopeFixture(scopeMocks.overrides),
      accountListsAnswered: true,
    }),
    // The Overview's upgrade card counts the window's computers through the
    // scope for the window's own selection.
    useHostScopeFor: () => hostScopeFixture(scopeMocks.overrides),
  };
});

const REGISTRY_ITEM: HostListItem = {
  hostId: "host-remote",
  displayName: "Studio Linux",
  platform: "linux-x64",
  kind: "personal",
  publicKey: "pk",
  createdAt: "2026-01-01T00:00:00Z",
  updatePolicy: "manual",
  status: {
    connectivity: "connectable",
    viewerReachability: "unknown",
    clientCloud: "ok",
    updateState: "current",
    appVersion: "1.4.2",
    lastSeenAt: "2026-01-01T00:00:00Z",
  },
};

function renderOverview(overrides: Partial<HostScope>): void {
  scopeMocks.overrides = overrides;
  // No `hostManagement` on the mock runner host (it defaults to null), so this
  // is the web/mobile shell branch — the one that never mounted the registry
  // controls at all.
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://example.invalid/signin",
    authnBaseUrl: "https://example.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostSettingsPanel />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
}

describe("Overview capability split without host management", () => {
  afterEach(() => {
    cleanup();
    scopeMocks.overrides = {};
  });

  it("keeps account-backed update controls for a host it cannot reach", async () => {
    const { hostScopeOptionFixture } =
      await import("@/components/settings/host-scope/host-scope-fixture");
    const host = hostScopeOptionFixture({
      hostId: "host-remote",
      name: "Studio Linux",
      isLocalMachine: false,
      isActive: false,
      connectable: false,
      registered: true,
      item: REGISTRY_ITEM,
    });

    renderOverview({ host, hostId: host.hostId, status: "unreachable" });

    // The Updates tab must expose the account preference during an outage.
    await selectHostOverviewTab("updates");
    screen.getByRole("switch", { name: "Turn on auto-update" });
    // The snapshots row needs host RPC and stays gated. It
    // lives on the Data tab, which keeps it mounted but concealed through the
    // outage (so a pending confirm survives a blip) and says why in one line.
    // Data has to be visited for this to be a real assertion rather than
    // "never mounted, so trivially absent".
    await selectHostOverviewTab("data");
    const clearRow = screen.queryByTestId("settings-clear-file-edit-snapshots");
    expect(clearRow === null || isConcealed(clearRow)).toBe(true);
    screen.getByText(
      "These live on Studio Linux's disk, so they need a connection to it.",
    );
    // Host details keeps what the account knows and drops what the host says.
    await selectHostOverviewTab("overview");
    screen.getByTestId("host-overview-about-host-id");
    expect(
      screen.queryByTestId("host-overview-installation-missing"),
    ).toBeNull();
    expect(screen.queryByTestId("host-overview-service")).toBeNull();
  });

  it("offers no version control at all for a host it cannot reach", async () => {
    const { hostScopeOptionFixture } =
      await import("@/components/settings/host-scope/host-scope-fixture");
    const host = hostScopeOptionFixture({
      hostId: "host-remote",
      isLocalMachine: false,
      connectable: false,
      item: REGISTRY_ITEM,
    });

    renderOverview({ host, hostId: host.hostId, status: "unreachable" });

    // Version choices require `host.update.check` over a live route.
    // `HostVersionRows` freezes every row while an install is in flight.
    //
    // The trade is deliberate and this is the assertion that states its cost:
    // an unreachable host can no longer be pinned to a version at all.
    //
    // Asserted on the Updates tab, so this is a real absence rather than the
    // tab merely being unvisited: everything the tab holds is mounted, and
    // the picker still is not there.
    await selectHostOverviewTab("updates");
    expect(screen.queryByTestId("host-overview-version-picker")).toBeNull();
    expect(screen.queryByTestId("host-overview-updates")).toBeNull();
    // What survives the outage, and the whole reason this card is not gated as
    // a unit: the standing policy is an account write and needs no host.
    screen.getByRole("switch", { name: "Turn on auto-update" });
  });

  it("says nothing at all about a vanished host", async () => {
    const { hostScopeOptionFixture } =
      await import("@/components/settings/host-scope/host-scope-fixture");
    const host = hostScopeOptionFixture({
      hostId: "host-remote",
      item: REGISTRY_ITEM,
    });

    // The counterweight: loosening the gate must not resurrect the original
    // defect, where an unresolved scope still rendered host controls.
    renderOverview({
      host,
      hostId: host.hostId,
      status: "vanished",
      vanishedHostId: "host-remote",
    });

    screen.getByTestId("host-scope-vanished");
    expect(
      screen.queryByRole("switch", { name: "Turn on auto-update" }),
    ).toBeNull();
    expect(screen.queryByTestId("host-overview-menu")).toBeNull();
  });
});

describe("Removing Traycer on an account without computers", () => {
  afterEach(() => {
    cleanup();
    scopeMocks.overrides = {};
  });

  it("keeps what the removal left once nothing is installed, also after coming back", async () => {
    let installed = true;
    scopeMocks.overrides = { host: null, hosts: [] };
    const runnerHost = new MockRunnerHost({
      signInUrl: "https://example.invalid/signin",
      authnBaseUrl: "https://example.invalid",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
      hostManagement: buildOverviewManagement({
        installedRecord: () =>
          Promise.resolve(installed ? makeInstalledRecord("2.0.0") : null),
        getRemovalState: () => Promise.resolve({ removedByUser: !installed }),
        checkTraycerRemoval: () => Promise.resolve({ kind: "stopped" }),
        uninstallTraycer: () => {
          installed = false;
          return Promise.resolve({
            kind: "removed",
            removedHost: true,
            deregisteredService: true,
            removedLoginItem: true,
            serviceRegistrationRetained: null,
            serviceWarning: null,
          });
        },
      }),
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const page = (visit: string) => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <HostSettingsPanel key={visit} />
        </RunnerHostProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(page("first"));
    fireEvent.click(await screen.findByTestId("settings-remove-traycer"));
    const confirm =
      await screen.findByTestId<HTMLButtonElement>("confirm-action");
    await waitFor(() => {
      expect(confirm.disabled).toBe(false);
    });
    fireEvent.click(confirm);
    await screen.findByText("Traycer removal unverified");

    await queryClient.invalidateQueries();
    expect(screen.getByText("Traycer removal unverified")).not.toBeNull();

    rerender(page("second"));
    expect(screen.getByText("Traycer removal unverified")).not.toBeNull();
  });
});
