// A remote computer the HOSTS list shows offline, with no `ready` lease, reads
// away on every per-computer surface, not only the Environment pages. These
// cases run the REAL scope hooks, status derivation, host-list projection and
// selection-authority engine; only the host lists' inputs and the host
// clients are stood in (`local-pick-computer-away-mocks`).

vi.mock("@/lib/analytics", async () =>
  (
    await import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks")
  ).analyticsModule(),
);
vi.mock(
  "@traycer-clients/shared/host-client/minimum-host-version",
  async (importOriginal) =>
    (
      await import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks")
    ).minimumHostVersionModule(
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/minimum-host-version")
      >(),
    ),
);
vi.mock("@/components/settings/host-scope/use-host-options", async () =>
  (
    await import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks")
  ).hostOptionsModule(),
);
vi.mock("@/hooks/host/use-host-client-for", async () =>
  (
    await import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks")
  ).hostClientForModule(),
);
vi.mock("@/lib/host", async (importOriginal) =>
  (
    await import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks")
  ).libHostModule(await importOriginal<typeof import("@/lib/host")>()),
);

import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useHostScopeFor } from "@/components/settings/host-scope/use-host-scope";
import { useWatchHostScope } from "@/hooks/host-scope/use-watch-host-scope";
import { useWatchHostStore } from "@/stores/host-scope/watch-host-store";
import { SessionImportDialog } from "@/components/session-import/session-import-dialog";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import {
  AWAY_HOST_ID,
  DEVELOPMENT_MANIFEST,
  RELAY_BASE_URL,
  SECONDS,
  WINDOW_HOST_ID,
  listItem,
  mountWindowHost,
  personalStatusHandler,
  resetAwayFixture,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import {
  teamPageSignedIn,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";

afterEach(() => {
  cleanup();
  resetAwayFixture();
  useWatchHostStore.setState({ scopedHostId: null, scopedHostName: null });
});

/** M is inside the relay fuse's 4-hour grace: its entry stays dialable. */
function listAway(connectivity: HostListItem["status"]["connectivity"]): void {
  const base = listItem(AWAY_HOST_ID, connectivity);
  const away: HostListItem = {
    ...base,
    status: {
      ...base.status,
      lastSeenAt: new Date(Date.now() - 30 * 60 * SECONDS).toISOString(),
    },
  };
  world.registry = [listItem(WINDOW_HOST_ID, "connectable"), away];
  world.directory = [
    mockLocalHostEntry,
    hostListItemToDirectoryEntry(away, RELAY_BASE_URL),
  ];
  world.leases = [];
  world.activeHostId = WINDOW_HOST_ID;
  world.options = null;
  recordNegotiatedHostManifest(WINDOW_HOST_ID, DEVELOPMENT_MANIFEST);
  recordNegotiatedHostManifest(AWAY_HOST_ID, DEVELOPMENT_MANIFEST);
}

/** M's own client, recording every frame sent to it. */
function recordingAway() {
  const away = buildEnvironmentClient({
    hostId: AWAY_HOST_ID,
    handlers: personalStatusHandler("moved"),
  });
  world.clients.set(AWAY_HOST_ID, away.client);
  return away;
}

async function mountReadyWindowHost(
  handlers: Parameters<typeof mountWindowHost>[0],
): Promise<TeamPageHarness> {
  const harness = mountWindowHost(handlers);
  await teamPageSignedIn();
  return harness;
}

function withHarness(harness: TeamPageHarness) {
  return ({ children }: { readonly children: ReactNode }) => (
    <harness.Wrapper>
      <RunnerHostProvider runnerHost={harness.runnerHost}>
        {children}
      </RunnerHostProvider>
    </harness.Wrapper>
  );
}

/**
 * The authority holds a live session to M and to the window's computer, which
 * serves: the scope picks M without following it.
 */
function holdLeaseOnAway(): void {
  mountTestSelectionAuthority({
    hosts: [
      {
        hostId: WINDOW_HOST_ID,
        kind: "local",
        teamOwned: false,
        route: "relay",
      },
      {
        hostId: AWAY_HOST_ID,
        kind: "remote",
        teamOwned: false,
        route: "relay",
      },
    ],
    localHostId: WINDOW_HOST_ID,
    savedPick: WINDOW_HOST_ID,
    readyComputers: [WINDOW_HOST_ID, AWAY_HOST_ID],
    pool: "disabled",
  });
}

/** The window's computer serves; M has no lease until a test connects it. */
function mountAuthorityWithoutLeaseOnAway() {
  return mountTestSelectionAuthority({
    hosts: [
      {
        hostId: WINDOW_HOST_ID,
        kind: "local",
        teamOwned: false,
        route: "relay",
      },
      {
        hostId: AWAY_HOST_ID,
        kind: "remote",
        teamOwned: false,
        route: "relay",
      },
    ],
    localHostId: WINDOW_HOST_ID,
    savedPick: WINDOW_HOST_ID,
    readyComputers: [WINDOW_HOST_ID],
    pool: "disabled",
  });
}

function pickAway() {
  return {
    scopedHostId: AWAY_HOST_ID,
    setScopedHostId: () => undefined,
    defaultsToFirstHost: true,
  };
}

describe("A remote computer listed offline, with no lease, on a surface other than the Environment pages", () => {
  it("the watch scope reads it unreachable and sends it no request", async () => {
    listAway("offline");
    const away = recordingAway();
    const harness = await mountReadyWindowHost(personalStatusHandler("moved"));
    useWatchHostStore.setState({
      scopedHostId: AWAY_HOST_ID,
      scopedHostName: "M",
    });

    const { result } = renderHook(() => useWatchHostScope(), {
      wrapper: withHarness(harness),
    });

    expect(result.current.scope.hostId).toBe(AWAY_HOST_ID);
    expect(result.current.scope.host?.health.state).toBe("offline");
    expect(result.current.scope.status).toBe("unreachable");
    expect(result.current.scope.client).toBeNull();
    expect(away.messenger.calls).toEqual([]);
  });

  it("the session import dialog says it can't reach the computer and sends it nothing", async () => {
    listAway("offline");
    const away = recordingAway();
    const harness = await mountReadyWindowHost(personalStatusHandler("moved"));
    const Wrapper = withHarness(harness);

    render(
      <Wrapper>
        <SessionImportDialog
          onClose={() => undefined}
          initialHostId={AWAY_HOST_ID}
        />
      </Wrapper>,
    );

    expect(
      (await screen.findByTestId("session-import-host-unavailable"))
        .textContent,
    ).toContain("Can't reach");
    expect(away.messenger.calls).toEqual([]);
  });

  it("a tour that defaults to the first listed computer reads it unreachable and sends it nothing", async () => {
    listAway("offline");
    const away = recordingAway();
    const harness = await mountReadyWindowHost(personalStatusHandler("moved"));
    // M is the only listed computer, so the tour's first-host default picks it.
    world.registry = world.registry.filter(
      (item) => item.hostId === AWAY_HOST_ID,
    );
    world.directory = world.directory.filter(
      (entry) => entry.hostId === AWAY_HOST_ID,
    );
    world.localHostId = null;
    world.activeHostId = WINDOW_HOST_ID;
    world.options = null;

    const { result } = renderHook(
      () =>
        useHostScopeFor({
          scopedHostId: null,
          setScopedHostId: () => undefined,
          defaultsToFirstHost: true,
        }),
      { wrapper: withHarness(harness) },
    );

    expect(result.current.hostId).toBe(AWAY_HOST_ID);
    expect(result.current.status).toBe("unreachable");
    expect(result.current.client).toBeNull();
    expect(away.messenger.calls).toEqual([]);
  });
});

describe("Guards: the rule leaves a connected or listed-online computer alone", () => {
  it("a computer listed offline on a stale row, with a ready lease, still reads ready and gets a client", async () => {
    listAway("offline");
    holdLeaseOnAway();
    recordingAway();
    const harness = await mountReadyWindowHost(personalStatusHandler("moved"));

    const { result } = renderHook(() => useHostScopeFor(pickAway()), {
      wrapper: withHarness(harness),
    });

    expect(result.current.host?.health.state).toBe("offline");
    expect(result.current.status).toBe("ready");
    expect(result.current.client).not.toBeNull();
  });

  it("a computer that reads away turns ready in place when its lease becomes ready, and is sent a frame", async () => {
    listAway("offline");
    const away = recordingAway();
    const authority = mountAuthorityWithoutLeaseOnAway();
    const harness = await mountReadyWindowHost(personalStatusHandler("moved"));

    const { result } = renderHook(() => useHostScopeFor(pickAway()), {
      wrapper: withHarness(harness),
    });
    expect(result.current.status).toBe("unreachable");
    expect(result.current.client).toBeNull();

    act(() => {
      authority.connectComputer(AWAY_HOST_ID);
    });

    expect(result.current.status).toBe("ready");
    const { client } = result.current;
    expect(client).not.toBeNull();
    await act(async () => {
      await client?.request("environment.status", {});
    });
    expect(away.messenger.calls.map((call) => call.method)).toEqual([
      "environment.status",
    ]);
  });

  it("a computer listed online reads ready and gets a client", async () => {
    listAway("connectable");
    recordingAway();
    const harness = await mountReadyWindowHost(personalStatusHandler("moved"));

    const { result } = renderHook(() => useHostScopeFor(pickAway()), {
      wrapper: withHarness(harness),
    });

    expect(result.current.status).toBe("ready");
    expect(result.current.client).not.toBeNull();
  });
});
