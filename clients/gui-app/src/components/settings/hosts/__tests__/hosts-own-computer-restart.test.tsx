import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAC_NAME,
  findSettingsElement,
  machine,
  mountShell,
  showsMac,
} from "./hosts-moved-computer-fixture";
import {
  FAILOVER_CANDIDATE_STABILITY_MS,
  RETURN_TO_TARGET_STABILITY_MS,
} from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useHostScopeFor } from "@/components/settings/host-scope/use-host-scope";
import { buildHostScopeOptions } from "@/components/settings/host-scope/host-scope-model";
import {
  hostSwitcherChoices,
  liveSwitcherHost,
} from "@/components/settings/host-scope/host-switcher-choices";
import { teamHostBoundary } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import type { TeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  AWAY_HOST_ID,
  DEVELOPMENT_MANIFEST,
  OTHER_HOST_ID,
  RELAY_BASE_URL,
  listItem,
  personalStatusHandler,
  recordRegionManifests,
  setAccountComputers,
  WINDOW_HOST_ID,
  mountWindowHost,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import {
  servingComputerHostIdOf,
  useSelectionAuthorityStore,
} from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

const OTHER_COMPUTER_IDS = [AWAY_HOST_ID, OTHER_HOST_ID] as const;
const NO_LOCAL_HOST_ID = "__no-local-host__";
const FOREIGN_HOST_ID = "host-foreign";
const remoteStatusAnswers = new Map<string, number>();
type HostListEvent = "session" | "directory" | "registry";
type HostListEventOrder = readonly [
  HostListEvent,
  HostListEvent,
  HostListEvent,
];

const HOST_LIST_EVENT_ORDERS = [
  { order: ["session", "directory", "registry"] },
  { order: ["session", "registry", "directory"] },
  { order: ["directory", "session", "registry"] },
  { order: ["directory", "registry", "session"] },
  { order: ["registry", "session", "directory"] },
  { order: ["registry", "directory", "session"] },
] as const satisfies readonly { readonly order: HostListEventOrder }[];

function installThreeComputerAuthority() {
  return mountTestSelectionAuthority({
    hosts: [WINDOW_HOST_ID, ...OTHER_COMPUTER_IDS].map((hostId) => ({
      hostId,
      kind:
        hostId === WINDOW_HOST_ID ? ("local" as const) : ("remote" as const),
      teamOwned: false,
      route: "relay" as const,
    })),
    localHostId: WINDOW_HOST_ID,
    readyComputers: [WINDOW_HOST_ID, AWAY_HOST_ID, OTHER_HOST_ID],
    pool: "ready",
  });
}

function installThreeAccountComputers(): void {
  setAccountComputers({ awayListed: true, awayConnectivity: "connectable" });
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: {
      userId: "restart-test-user",
      username: "Restart Test",
    },
    profile: {
      userId: "restart-test-user",
      userName: "Restart Test",
      email: "restart-test@example.test",
    },
  });
  const own = ownAccountItem("connectable");
  const others = OTHER_COMPUTER_IDS.map((hostId) => {
    const item = listItem(hostId, "connectable");
    return {
      ...item,
      displayName: MAC_NAME,
      status: { ...item.status, appVersion: "99.0.0" },
    };
  });
  world.registry = [own, ...others];
  world.directory = [
    ...world.directory.filter((entry) => entry.hostId === WINDOW_HOST_ID),
    ...others.map((item) => hostListItemToDirectoryEntry(item, RELAY_BASE_URL)),
  ];
  world.activeHostId = WINDOW_HOST_ID;
  world.localHostId = WINDOW_HOST_ID;
  world.options = null;
}

function ownAccountItem(connectivity: "connectable" | "offline") {
  const item = listItem(WINDOW_HOST_ID, connectivity);
  return {
    ...item,
    displayName: MAC_NAME,
    status: { ...item.status, appVersion: "99.0.0" },
  };
}

function installRemoteEnvironmentClients(): void {
  recordRegionManifests();
  remoteStatusAnswers.clear();
  for (const hostId of OTHER_COMPUTER_IDS) {
    recordNegotiatedHostManifest(hostId, DEVELOPMENT_MANIFEST);
    const localHandlers = personalStatusHandler("local");
    const statusHandler = localHandlers["environment.status"];
    if (statusHandler === undefined)
      throw new Error("The remote local status handler is missing");
    const { client } = buildEnvironmentClient({
      hostId,
      handlers: {
        ...localHandlers,
        "environment.status": (params) => {
          remoteStatusAnswers.set(
            hostId,
            (remoteStatusAnswers.get(hostId) ?? 0) + 1,
          );
          return statusHandler(params);
        },
      },
    });
    world.clients.set(hostId, client);
  }
  const hostClient = teamHostBoundary.binding?.hostClient;
  if (hostClient === undefined)
    throw new Error("The Settings host client is not mounted");
  const createRequesterForHostId =
    hostClient.createRequesterForHostId.bind(hostClient);
  vi.spyOn(hostClient, "createRequesterForHostId").mockImplementation(
    (hostId) => {
      if (hostId !== null) {
        const client = world.clients.get(hostId);
        if (client !== undefined) return client;
      }
      return createRequesterForHostId(hostId);
    },
  );
}

function remoteStatusAnswerCount(hostId: string): number {
  return remoteStatusAnswers.get(hostId) ?? 0;
}

async function waitForRemoteStatusAnswer(hostId: string): Promise<void> {
  await waitFor(() =>
    expect(remoteStatusAnswerCount(hostId)).toBeGreaterThan(0),
  );
}

function syncAuthorityOptions(authority: SelectionAuthorityFixture): void {
  const snapshot = authority.snapshot();
  world.leases = [...snapshot.leases];
  world.activeHostId = snapshot.effectiveHostId;
  world.localHostId = world.directory.some(
    (entry) => entry.hostId === WINDOW_HOST_ID && entry.kind === "local",
  )
    ? WINDOW_HOST_ID
    : NO_LOCAL_HOST_ID;
  world.options = null;
}

function setRegistryOffline(hostId: string): void {
  world.registry = world.registry.map((item) =>
    item.hostId === hostId
      ? { ...item, status: { ...item.status, connectivity: "offline" } }
      : item,
  );
  world.options = null;
}

function expectOwnUpdatesOnly(): void {
  expect(
    screen.getByTestId(`host-auto-update-${WINDOW_HOST_ID}`),
  ).not.toBeNull();
  for (const hostId of OTHER_COMPUTER_IDS) {
    expect(screen.queryByTestId(`host-auto-update-${hostId}`)).toBeNull();
  }
  expect(screen.queryByTestId("host-overview-version-picker")).toBeNull();
  expect(screen.queryByText("Install a different version")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Remove from account" }),
  ).toBeNull();
}

function expectNoRemoteHostControls(): void {
  for (const hostId of OTHER_COMPUTER_IDS) {
    expect(screen.queryByTestId(`host-auto-update-${hostId}`)).toBeNull();
  }
  expect(screen.queryByTestId("host-overview-version-picker")).toBeNull();
  expect(screen.queryByText("Install a different version")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Remove from account" }),
  ).toBeNull();
}

function expectUnresolvedOwnDefault(): void {
  const state = useSettingsEnvironmentPickStore.getState();
  expect(state.defaultHostId).toBe(WINDOW_HOST_ID);
  expect(state.defaultHostIsOwn).toBe(true);
  expect(state.defaultPick.kind).toBe("unresolved");
  expect(state.pick).toBeNull();
}

function expectOwnDefaultRetained(): void {
  expect(useSettingsEnvironmentPickStore.getState().defaultHostId).toBe(
    WINDOW_HOST_ID,
  );
  expect(useSettingsEnvironmentPickStore.getState().defaultHostIsOwn).toBe(
    true,
  );
}

async function openOwnLocalUpdates() {
  machine.place = { kind: "local" };
  const shell = mountShell(undefined);
  installThreeAccountComputers();
  installRemoteEnvironmentClients();
  const authority = installThreeComputerAuthority();
  useSettingsEnvironmentPickStore.setState({ pick: null });
  useHostsPageStore.setState({ tab: "updates" });
  render(shell.tree());
  await showsMac("own Local environment has opened");
  await findSettingsElement("host-overview-tab-updates");
  await waitFor(() =>
    expect(useSelectionAuthorityStore.getState().registeredTargetHostId).toBe(
      WINDOW_HOST_ID,
    ),
  );
  return authority;
}

function withHostScopeHarness(harness: TeamPageHarness) {
  return ({ children }: { readonly children: ReactNode }) => (
    <harness.Wrapper>
      <RunnerHostProvider runnerHost={harness.runnerHost}>
        {children}
      </RunnerHostProvider>
    </harness.Wrapper>
  );
}

describe("Settings keeps the window's own computer through host restart", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    remoteStatusAnswers.clear();
    world.listsFailed = false;
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    vi.useRealTimers();
  });

  it("holds the own Local Updates page during an expected restart and recovery", async () => {
    const authority = await openOwnLocalUpdates();
    expectOwnUpdatesOnly();

    await act(() => {
      authority.expectRestart(WINDOW_HOST_ID);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    expectOwnUpdatesOnly();
    expect(screen.getByTestId("host-identity-card").textContent).toContain(
      "Restarting",
    );
    await act(() => {
      authority.connectComputer(AWAY_HOST_ID);
      authority.advance(FAILOVER_CANDIDATE_STABILITY_MS);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    expectOwnUpdatesOnly();

    await act(() => {
      authority.connectComputer(OTHER_HOST_ID);
      authority.advance(FAILOVER_CANDIDATE_STABILITY_MS);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    expectOwnUpdatesOnly();

    await act(() => {
      authority.connectComputer(WINDOW_HOST_ID);
      authority.advance(RETURN_TO_TARGET_STABILITY_MS);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    expectOwnUpdatesOnly();
  });

  it("holds the own target when its directory row drops before the registry row", async () => {
    const authority = await openOwnLocalUpdates();
    expectOwnUpdatesOnly();

    await act(() => {
      authority.expectRestart(WINDOW_HOST_ID);
      setRegistryOffline(WINDOW_HOST_ID);
      world.directory = world.directory.filter(
        (entry) => entry.hostId !== WINDOW_HOST_ID,
      );
      authority.connectComputer(OTHER_HOST_ID);
      authority.advance(FAILOVER_CANDIDATE_STABILITY_MS);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    await waitForRemoteStatusAnswer(OTHER_HOST_ID);
    expect(world.localHostId).toBe(NO_LOCAL_HOST_ID);
    expectOwnUpdatesOnly();
    expectNoRemoteHostControls();
    expect(screen.getByTestId("host-identity-card").textContent).toContain(
      "Restarting",
    );

    await act(() => {
      world.registry = world.registry.filter(
        (item) => item.hostId !== WINDOW_HOST_ID,
      );
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    expectNoRemoteHostControls();
    expect(useSettingsEnvironmentPickStore.getState().defaultHostId).toBe(
      WINDOW_HOST_ID,
    );
    expect(useSettingsEnvironmentPickStore.getState().defaultHostIsOwn).toBe(
      true,
    );

    await act(() => {
      world.registry = [ownAccountItem("offline"), ...world.registry];
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    expect(world.localHostId).toBe(NO_LOCAL_HOST_ID);
    expectOwnUpdatesOnly();
    expectNoRemoteHostControls();

    await act(() => {
      world.directory = [mockLocalHostEntry, ...world.directory];
      authority.connectComputer(WINDOW_HOST_ID);
      authority.advance(RETURN_TO_TARGET_STABILITY_MS);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    expectOwnUpdatesOnly();
  });

  it("holds the own target when its registry row drops before the directory row", async () => {
    const authority = await openOwnLocalUpdates();
    expectOwnUpdatesOnly();

    await act(() => {
      authority.expectRestart(WINDOW_HOST_ID);
      setRegistryOffline(WINDOW_HOST_ID);
      world.registry = world.registry.filter(
        (item) => item.hostId !== WINDOW_HOST_ID,
      );
      authority.connectComputer(OTHER_HOST_ID);
      authority.advance(FAILOVER_CANDIDATE_STABILITY_MS);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    await waitForRemoteStatusAnswer(OTHER_HOST_ID);
    expect(world.localHostId).toBe(WINDOW_HOST_ID);
    expect(screen.getByTestId("host-identity-card").textContent).toContain(
      MAC_NAME,
    );
    expect(useSettingsEnvironmentPickStore.getState().defaultHostId).toBe(
      WINDOW_HOST_ID,
    );
    expect(useSettingsEnvironmentPickStore.getState().defaultHostIsOwn).toBe(
      true,
    );
    expectNoRemoteHostControls();
    expect(screen.queryByTestId("host-scope-vanished")).toBeNull();

    await act(() => {
      world.directory = world.directory.filter(
        (entry) => entry.hostId !== WINDOW_HOST_ID,
      );
      authority.advance(FAILOVER_CANDIDATE_STABILITY_MS);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    expect(world.localHostId).toBe(NO_LOCAL_HOST_ID);
    expectNoRemoteHostControls();
    expect(useSettingsEnvironmentPickStore.getState().defaultHostId).toBe(
      WINDOW_HOST_ID,
    );
    expect(useSettingsEnvironmentPickStore.getState().defaultHostIsOwn).toBe(
      true,
    );

    await act(() => {
      world.directory = [mockLocalHostEntry, ...world.directory];
      authority.advance(1);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    expect(world.localHostId).toBe(WINDOW_HOST_ID);
    await waitFor(() =>
      expect(screen.getByTestId("host-identity-card").textContent).toContain(
        MAC_NAME,
      ),
    );
    expect(useSettingsEnvironmentPickStore.getState().defaultHostId).toBe(
      WINDOW_HOST_ID,
    );
    expect(useSettingsEnvironmentPickStore.getState().defaultHostIsOwn).toBe(
      true,
    );
    expectNoRemoteHostControls();
    expect(screen.queryByTestId("host-scope-vanished")).toBeNull();

    await act(() => {
      world.registry = [ownAccountItem("offline"), ...world.registry];
      authority.connectComputer(WINDOW_HOST_ID);
      authority.advance(RETURN_TO_TARGET_STABILITY_MS);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    expectOwnUpdatesOnly();
  });

  it("keeps the own target when its lease recovers before either host list", async () => {
    const authority = await openOwnLocalUpdates();
    expectOwnUpdatesOnly();

    await act(() => {
      authority.expectRestart(WINDOW_HOST_ID);
      authority.loseSession(WINDOW_HOST_ID);
      world.registry = world.registry.filter(
        (item) => item.hostId !== WINDOW_HOST_ID,
      );
      world.directory = world.directory.filter(
        (entry) => entry.hostId !== WINDOW_HOST_ID,
      );
      authority.advance(FAILOVER_CANDIDATE_STABILITY_MS);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    await waitForRemoteStatusAnswer(OTHER_HOST_ID);
    expectNoRemoteHostControls();
    expect(useSettingsEnvironmentPickStore.getState().defaultHostId).toBe(
      WINDOW_HOST_ID,
    );
    expect(useSettingsEnvironmentPickStore.getState().defaultHostIsOwn).toBe(
      true,
    );

    await act(() => {
      authority.connectComputer(WINDOW_HOST_ID);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    expectNoRemoteHostControls();
    expect(
      screen.queryByTestId(`host-auto-update-${OTHER_HOST_ID}`),
    ).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().defaultHostId).toBe(
      WINDOW_HOST_ID,
    );
    expect(useSettingsEnvironmentPickStore.getState().defaultHostIsOwn).toBe(
      true,
    );

    await act(() => {
      world.registry = [ownAccountItem("connectable"), ...world.registry];
      world.directory = [mockLocalHostEntry, ...world.directory];
      authority.advance(RETURN_TO_TARGET_STABILITY_MS);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    await waitFor(() => expectOwnUpdatesOnly());
  });

  it.each(HOST_LIST_EVENT_ORDERS)(
    "keeps the own target through list and session loss/recovery order %j",
    async ({ order: lossOrder }) => {
      expect(Array.isArray(lossOrder)).toBe(true);
      expect(lossOrder).toHaveLength(3);
      const authority = await openOwnLocalUpdates();
      expectOwnUpdatesOnly();

      for (const event of lossOrder) {
        await act(() => {
          if (event === "session") {
            authority.expectRestart(WINDOW_HOST_ID);
            authority.loseSession(WINDOW_HOST_ID);
            authority.connectComputer(OTHER_HOST_ID);
            authority.advance(FAILOVER_CANDIDATE_STABILITY_MS);
          } else if (event === "directory") {
            world.directory = world.directory.filter(
              (entry) => entry.hostId !== WINDOW_HOST_ID,
            );
            authority.advance(1);
          } else {
            world.registry = world.registry.filter(
              (item) => item.hostId !== WINDOW_HOST_ID,
            );
            authority.advance(1);
          }
          syncAuthorityOptions(authority);
          return Promise.resolve();
        });
        expectNoRemoteHostControls();
        expectOwnDefaultRetained();
      }

      expect(servingComputerHostIdOf(authority.snapshot())).toBe(OTHER_HOST_ID);
      expect(world.localHostId).toBe(NO_LOCAL_HOST_ID);
      expect(
        world.directory.some((entry) => entry.hostId === WINDOW_HOST_ID),
      ).toBe(false);
      expect(
        world.registry.some((item) => item.hostId === WINDOW_HOST_ID),
      ).toBe(false);

      await waitForRemoteStatusAnswer(OTHER_HOST_ID);
      expectNoRemoteHostControls();
      expectOwnDefaultRetained();

      for (const event of lossOrder) {
        await act(() => {
          if (event === "session") {
            authority.connectComputer(WINDOW_HOST_ID);
            authority.advance(1);
          } else if (event === "directory") {
            world.directory = [mockLocalHostEntry, ...world.directory];
            authority.advance(1);
          } else {
            world.registry = [ownAccountItem("connectable"), ...world.registry];
            authority.advance(1);
          }
          syncAuthorityOptions(authority);
          return Promise.resolve();
        });
        if (event === "session") {
          expect(servingComputerHostIdOf(authority.snapshot())).toBe(
            OTHER_HOST_ID,
          );
          expect(
            authority
              .snapshot()
              .leases.find((lease) => lease.hostId === WINDOW_HOST_ID)?.status,
          ).toBe("ready");
          if (lossOrder[0] === "session") {
            expect(
              world.directory.some((entry) => entry.hostId === WINDOW_HOST_ID),
            ).toBe(false);
            expect(
              world.registry.some((item) => item.hostId === WINDOW_HOST_ID),
            ).toBe(false);
            expect(world.localHostId).toBe(NO_LOCAL_HOST_ID);
          }
        }
        expectNoRemoteHostControls();
        expectOwnDefaultRetained();
      }

      await act(() => {
        authority.advance(RETURN_TO_TARGET_STABILITY_MS);
        syncAuthorityOptions(authority);
        return Promise.resolve();
      });
      await waitFor(() => expectOwnUpdatesOnly());
    },
  );

  it("holds the own Local Updates page through three refused dials and ordered failover", async () => {
    const authority = await openOwnLocalUpdates();
    expectOwnUpdatesOnly();

    await act(() => {
      authority.goCold(WINDOW_HOST_ID);
      setRegistryOffline(WINDOW_HOST_ID);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    await waitFor(() =>
      expect(servingComputerHostIdOf(authority.snapshot())).toBe(OTHER_HOST_ID),
    );
    expectOwnUpdatesOnly();
    expect(screen.getByTestId("host-identity-card").textContent).toContain(
      "Offline",
    );

    await act(() => {
      authority.goCold(OTHER_HOST_ID);
      authority.advance(FAILOVER_CANDIDATE_STABILITY_MS);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    await waitFor(() =>
      expect(servingComputerHostIdOf(authority.snapshot())).toBe(AWAY_HOST_ID),
    );
    expectOwnUpdatesOnly();
    expect(screen.getByTestId("host-identity-card").textContent).toContain(
      "Offline",
    );

    await act(() => {
      authority.connectComputer(WINDOW_HOST_ID);
      authority.advance(RETURN_TO_TARGET_STABILITY_MS);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    await waitFor(() =>
      expect(servingComputerHostIdOf(authority.snapshot())).toBe(
        WINDOW_HOST_ID,
      ),
    );
    await waitFor(() => expectOwnUpdatesOnly());
  });

  it("keeps an explicit computer pick while the own host fails over", async () => {
    const authority = await openOwnLocalUpdates();
    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick({
        kind: "local",
        hostId: OTHER_HOST_ID,
        hostName: MAC_NAME,
      });
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: OTHER_HOST_ID,
      hostName: MAC_NAME,
    });
    await act(() => {
      authority.goCold(WINDOW_HOST_ID);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: OTHER_HOST_ID,
      hostName: MAC_NAME,
    });
    await act(() => {
      authority.goCold(OTHER_HOST_ID);
      setRegistryOffline(OTHER_HOST_ID);
      authority.advance(FAILOVER_CANDIDATE_STABILITY_MS);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    await waitFor(() =>
      expect(servingComputerHostIdOf(authority.snapshot())).toBe(AWAY_HOST_ID),
    );
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: OTHER_HOST_ID,
      hostName: MAC_NAME,
    });
    expect(
      screen.getByTestId(`host-auto-update-${OTHER_HOST_ID}`),
    ).not.toBeNull();
    expect(screen.queryByTestId("host-scope-return-to-active")).toBeNull();
    expect(
      screen.queryByTestId(`host-auto-update-${WINDOW_HOST_ID}`),
    ).toBeNull();
    expect(screen.queryByTestId(`host-auto-update-${AWAY_HOST_ID}`)).toBeNull();
    await act(() => {
      authority.advance(FAILOVER_CANDIDATE_STABILITY_MS);
      return Promise.resolve();
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: OTHER_HOST_ID,
      hostName: MAC_NAME,
    });
  });
});

describe("Settings does not infer another computer's environment from failover", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    remoteStatusAnswers.clear();
    world.listsFailed = false;
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  it("keeps the listed own host as default when its status is unread", async () => {
    machine.place = { kind: "local" };
    machine.failStatus = () => true;
    const shell = mountShell(undefined);
    installThreeAccountComputers();
    installRemoteEnvironmentClients();
    const authority = installThreeComputerAuthority();
    authority.goCold(WINDOW_HOST_ID);
    setRegistryOffline(WINDOW_HOST_ID);
    syncAuthorityOptions(authority);
    useSettingsEnvironmentPickStore.setState({ pick: null });
    useHostsPageStore.setState({ tab: "updates" });
    render(shell.tree());

    await waitForRemoteStatusAnswer(OTHER_HOST_ID);
    await screen.findByText("Couldn't read these settings.");
    await waitFor(() => expectUnresolvedOwnDefault());
    expect(authority.snapshot().targetHostId).toBe(WINDOW_HOST_ID);
    expectNoRemoteHostControls();
    expect(screen.queryByTestId("host-scope-vanished")).toBeNull();
  });

  it("keeps an offline registry-only own host as the unresolved default", async () => {
    machine.place = { kind: "local" };
    const shell = mountShell(undefined);
    installThreeAccountComputers();
    installRemoteEnvironmentClients();
    const authority = installThreeComputerAuthority();
    authority.goCold(WINDOW_HOST_ID);
    setRegistryOffline(WINDOW_HOST_ID);
    world.directory = world.directory.filter(
      (entry) => entry.hostId !== WINDOW_HOST_ID,
    );
    syncAuthorityOptions(authority);
    useSettingsEnvironmentPickStore.setState({ pick: null });
    useHostsPageStore.setState({ tab: "updates" });
    expect(world.localHostId).toBe(NO_LOCAL_HOST_ID);
    render(shell.tree());

    await waitForRemoteStatusAnswer(OTHER_HOST_ID);
    await waitFor(() => expectUnresolvedOwnDefault());
    expectNoRemoteHostControls();
    expect(
      screen.queryByTestId(`host-auto-update-${OTHER_HOST_ID}`),
    ).toBeNull();
  });

  it("holds the own target while its lease is connecting through a list gap", async () => {
    const authority = await openOwnLocalUpdates();
    await act(() => {
      world.registry = world.registry.filter(
        (item) => item.hostId !== WINDOW_HOST_ID,
      );
      world.directory = world.directory.filter(
        (entry) => entry.hostId !== WINDOW_HOST_ID,
      );
      authority.loseSession(WINDOW_HOST_ID);
      authority.connectComputer(OTHER_HOST_ID);
      authority.advance(FAILOVER_CANDIDATE_STABILITY_MS);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    expect(
      authority
        .snapshot()
        .leases.find((lease) => lease.hostId === WINDOW_HOST_ID)?.status,
    ).toBe("connecting");
    await waitForRemoteStatusAnswer(OTHER_HOST_ID);
    expectNoRemoteHostControls();
    expectOwnDefaultRetained();
  });

  it("holds the own target while lists fail, then releases it when they settle empty", async () => {
    const authority = await openOwnLocalUpdates();
    await act(() => {
      authority.goCold(WINDOW_HOST_ID);
      world.registry = world.registry.filter(
        (item) => item.hostId !== WINDOW_HOST_ID,
      );
      world.directory = world.directory.filter(
        (entry) => entry.hostId !== WINDOW_HOST_ID,
      );
      world.listsFailed = true;
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    await waitForRemoteStatusAnswer(OTHER_HOST_ID);
    expectNoRemoteHostControls();
    expectOwnDefaultRetained();

    await act(() => {
      world.listsFailed = false;
      world.options = null;
      authority.advance(1);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    await waitFor(() =>
      expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual({
        kind: "local",
        hostId: OTHER_HOST_ID,
        hostName: MAC_NAME,
      }),
    );
    await screen.findByTestId(`host-auto-update-${OTHER_HOST_ID}`);
    expect(screen.queryByTestId("host-scope-vanished")).toBeNull();
  });

  it("releases a departed own target when the viewer changes", async () => {
    machine.place = { kind: "local" };
    const shell = mountShell(undefined);
    installThreeAccountComputers();
    world.registry = world.registry.filter(
      (item) => item.hostId !== WINDOW_HOST_ID,
    );
    installRemoteEnvironmentClients();
    const authority = installThreeComputerAuthority();
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "User A" },
      profile: {
        userId: "user-a",
        userName: "User A",
        email: "user-a@example.test",
      },
    });
    useSettingsEnvironmentPickStore.setState({ pick: null });
    useHostsPageStore.setState({ tab: "updates" });
    render(shell.tree());
    await waitFor(() => expectOwnDefaultRetained());
    await waitFor(() =>
      expect(useSelectionAuthorityStore.getState().ownTargetHostId).toBe(
        WINDOW_HOST_ID,
      ),
    );

    await act(async () => {
      authority.goCold(WINDOW_HOST_ID);
      await Promise.resolve();
      authority.advance(0);
      world.directory = world.directory.filter(
        (entry) => entry.hostId !== WINDOW_HOST_ID,
      );
      syncAuthorityOptions(authority);
    });
    await waitForRemoteStatusAnswer(OTHER_HOST_ID);
    await waitFor(() => expectOwnDefaultRetained());
    expect(authority.snapshot().targetHostId).toBe(WINDOW_HOST_ID);
    expect(authority.snapshot().departedHostIds).toContain(WINDOW_HOST_ID);
    expectNoRemoteHostControls();

    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "user-b", username: "User B" },
        profile: {
          userId: "user-b",
          userName: "User B",
          email: "user-b@example.test",
        },
      });
    });
    await waitFor(() =>
      expect(useSettingsEnvironmentPickStore.getState().defaultHostId).toBe(
        OTHER_HOST_ID,
      ),
    );
    await waitFor(() =>
      expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual({
        kind: "local",
        hostId: OTHER_HOST_ID,
        hostName: MAC_NAME,
      }),
    );
    await screen.findByTestId(`host-auto-update-${OTHER_HOST_ID}`);
    expect(authority.snapshot().targetHostId).toBe(WINDOW_HOST_ID);
    expect(authority.snapshot().departedHostIds).toContain(WINDOW_HOST_ID);
  });

  it("releases the own default during local teardown while stale host rows remain", async () => {
    const authority = await openOwnLocalUpdates();
    await act(() => {
      authority.goCold(WINDOW_HOST_ID);
      setRegistryOffline(WINDOW_HOST_ID);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    await waitFor(() =>
      expect(servingComputerHostIdOf(authority.snapshot())).toBe(OTHER_HOST_ID),
    );
    await waitForRemoteStatusAnswer(OTHER_HOST_ID);
    await waitFor(() => expect(world.options).not.toBeNull());
    const options = world.options;
    if (options === null) throw new Error("Host options did not settle");

    await act(() => {
      world.options = {
        ...options,
        localHost: { running: false, settingUp: false, takingDown: true },
      };
      authority.advance(1);
      return Promise.resolve();
    });
    await waitFor(() =>
      expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual({
        kind: "local",
        hostId: OTHER_HOST_ID,
        hostName: MAC_NAME,
      }),
    );
    await screen.findByTestId(`host-auto-update-${OTHER_HOST_ID}`);
    expect(
      screen.queryByTestId(`host-auto-update-${WINDOW_HOST_ID}`),
    ).toBeNull();
    expect(screen.queryByTestId("host-scope-vanished")).toBeNull();
  });

  it("releases a dead foreign target without prior local evidence", async () => {
    const authority = await openOwnLocalUpdates();
    await act(() => {
      authority.goCold(WINDOW_HOST_ID);
      world.registry = world.registry.filter(
        (item) => item.hostId !== WINDOW_HOST_ID,
      );
      world.directory = world.directory.filter(
        (entry) => entry.hostId !== WINDOW_HOST_ID,
      );
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    await waitForRemoteStatusAnswer(OTHER_HOST_ID);
    expectOwnDefaultRetained();

    await act(async () => {
      const foreignFleet = [
        {
          hostId: FOREIGN_HOST_ID,
          kind: "local" as const,
          teamOwned: false,
          route: "relay" as const,
        },
        ...authority
          .fleetComputers()
          .filter((host) => host.hostId !== WINDOW_HOST_ID)
          .map((host) => ({
            ...host,
            kind: "remote" as const,
            teamOwned: false,
            route: "relay" as const,
          })),
      ];
      authority.publishFleet(foreignFleet, FOREIGN_HOST_ID);
      authority.goCold(FOREIGN_HOST_ID);
      await Promise.resolve();
      authority.advance(0);
      syncAuthorityOptions(authority);
    });
    expect(authority.snapshot().targetHostId).toBe(FOREIGN_HOST_ID);
    expect(
      authority
        .snapshot()
        .leases.find((lease) => lease.hostId === FOREIGN_HOST_ID)?.status,
    ).toBe("dead");
    expect(useSelectionAuthorityStore.getState().departedHostIds).not.toContain(
      FOREIGN_HOST_ID,
    );
    await waitFor(() =>
      expect(useSettingsEnvironmentPickStore.getState().defaultHostId).toBe(
        OTHER_HOST_ID,
      ),
    );
    await waitFor(() =>
      expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual({
        kind: "local",
        hostId: OTHER_HOST_ID,
        hostName: MAC_NAME,
      }),
    );

    await act(() => {
      authority.goCold(OTHER_HOST_ID);
      world.registry = world.registry.filter(
        (item) => item.hostId !== OTHER_HOST_ID,
      );
      world.directory = world.directory.filter(
        (entry) => entry.hostId !== OTHER_HOST_ID,
      );
      authority.advance(FAILOVER_CANDIDATE_STABILITY_MS);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    await waitFor(() =>
      expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual({
        kind: "local",
        hostId: AWAY_HOST_ID,
        hostName: MAC_NAME,
      }),
    );
    await screen.findByTestId(`host-auto-update-${AWAY_HOST_ID}`);
    expect(
      screen.queryByTestId(`host-auto-update-${OTHER_HOST_ID}`),
    ).toBeNull();
    expect(screen.queryByTestId("host-scope-vanished")).toBeNull();
  });

  it("keeps the own target unresolved across the unlisted local restart gap, then opens it on return", async () => {
    machine.place = { kind: "local" };
    const shell = mountShell(undefined);
    installThreeAccountComputers();
    installRemoteEnvironmentClients();
    const authority = installThreeComputerAuthority();
    authority.goCold(WINDOW_HOST_ID);
    expect(authority.snapshot().targetHostId).toBe(WINDOW_HOST_ID);
    world.registry = world.registry.filter(
      (item) => item.hostId !== WINDOW_HOST_ID,
    );
    world.directory = world.directory.filter(
      (entry) => entry.hostId !== WINDOW_HOST_ID,
    );
    syncAuthorityOptions(authority);
    useSettingsEnvironmentPickStore.setState({ pick: null });
    useHostsPageStore.setState({ tab: "updates" });
    render(shell.tree());

    await waitForRemoteStatusAnswer(OTHER_HOST_ID);
    await waitFor(() => expectUnresolvedOwnDefault());
    expect(screen.getByTestId("environment-source-loading")).not.toBeNull();
    expect(authority.snapshot().targetHostId).toBe(WINDOW_HOST_ID);
    expectNoRemoteHostControls();
    expect(screen.queryByTestId("host-scope-vanished")).toBeNull();

    await act(() => {
      const ownItem = listItem(WINDOW_HOST_ID, "connectable");
      world.registry = [
        {
          ...ownItem,
          displayName: MAC_NAME,
          status: { ...ownItem.status, appVersion: "99.0.0" },
        },
        ...world.registry,
      ];
      world.directory = [mockLocalHostEntry, ...world.directory];
      authority.connectComputer(WINDOW_HOST_ID);
      authority.advance(RETURN_TO_TARGET_STABILITY_MS);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    await waitFor(() =>
      expect(servingComputerHostIdOf(authority.snapshot())).toBe(
        WINDOW_HOST_ID,
      ),
    );
    expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual({
      kind: "local",
      hostId: WINDOW_HOST_ID,
      hostName: MAC_NAME,
    });
    await waitFor(() => expectOwnUpdatesOnly());
  });

  it("drops the own host row after genuine removal while the authority retains its target", async () => {
    const authority = await openOwnLocalUpdates();
    expectOwnUpdatesOnly();

    await act(async () => {
      authority.goCold(WINDOW_HOST_ID);
      await Promise.resolve();
      authority.advance(0);
      world.registry = world.registry.filter(
        (item) => item.hostId !== WINDOW_HOST_ID,
      );
      world.directory = world.directory.filter(
        (entry) => entry.hostId !== WINDOW_HOST_ID,
      );
      syncAuthorityOptions(authority);
    });
    expect(authority.snapshot().targetHostId).toBe(WINDOW_HOST_ID);
    await waitFor(() =>
      expect(servingComputerHostIdOf(authority.snapshot())).toBe(OTHER_HOST_ID),
    );
    expect(authority.snapshot().effectiveHostId).toBe(OTHER_HOST_ID);
    await waitFor(() =>
      expect(useSettingsEnvironmentPickStore.getState().defaultHostId).toBe(
        OTHER_HOST_ID,
      ),
    );
    await waitFor(() =>
      expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual({
        kind: "local",
        hostId: OTHER_HOST_ID,
        hostName: MAC_NAME,
      }),
    );
    await screen.findByTestId(`host-auto-update-${OTHER_HOST_ID}`);
    expect(screen.queryByTestId("host-scope-vanished")).toBeNull();
    expect(
      screen.queryByTestId(`host-auto-update-${WINDOW_HOST_ID}`),
    ).toBeNull();
  });

  it("clears own-target observations when the signed-in viewer signs out", async () => {
    const authority = await openOwnLocalUpdates();
    const contextMetadata = {
      userId: "restart-test-user",
      username: "Restart Test",
    };
    const profile = {
      userId: "restart-test-user",
      userName: "Restart Test",
      email: "restart-test@example.test",
    };

    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata,
        profile,
      });
    });

    await waitFor(() => {
      const state = useSelectionAuthorityStore.getState();
      expect(state.targetHostId).toBe(WINDOW_HOST_ID);
      expect(state.ownTargetHostId).toBe(WINDOW_HOST_ID);
      expect(state.registeredTargetHostId).toBe(WINDOW_HOST_ID);
    });

    act(() => {
      useAuthStore.setState({
        status: "signed-out",
        contextMetadata: null,
        profile: null,
      });
    });
    await waitFor(() => {
      const state = useSelectionAuthorityStore.getState();
      expect(state.ownTargetHostId).toBeNull();
      expect(state.registeredTargetHostId).toBeNull();
    });

    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata,
        profile,
      });
    });
    await waitFor(() => {
      const state = useSelectionAuthorityStore.getState();
      expect(state.ownTargetHostId).toBe(WINDOW_HOST_ID);
      expect(state.registeredTargetHostId).toBe(WINDOW_HOST_ID);
    });

    act(() => {
      useAuthStore.setState({
        status: "signed-out",
        contextMetadata: null,
        profile: null,
      });
    });
    await waitFor(() => {
      const state = useSelectionAuthorityStore.getState();
      expect(state.ownTargetHostId).toBeNull();
      expect(state.registeredTargetHostId).toBeNull();
    });
    expect(authority.snapshot().targetHostId).toBe(WINDOW_HOST_ID);
  });

  it("dispatches a registry-only own host pick against live host facts", async () => {
    const harness = mountWindowHost(personalStatusHandler("moved"));
    installThreeAccountComputers();
    installRemoteEnvironmentClients();
    const authority = installThreeComputerAuthority();
    const { result, rerender } = renderHook(
      () => {
        const [scopedHostId, setScopedHostId] = useState<string | null>(
          OTHER_HOST_ID,
        );
        const scope = useHostScopeFor({
          scopedHostId,
          setScopedHostId,
          defaultsToFirstHost: false,
        });
        return { scope, scopedHostId };
      },
      { wrapper: withHostScopeHarness(harness) },
    );
    await waitFor(() =>
      expect(useSelectionAuthorityStore.getState().ownTargetHostId).toBe(
        WINDOW_HOST_ID,
      ),
    );

    await act(async () => {
      authority.goCold(WINDOW_HOST_ID);
      await Promise.resolve();
      authority.advance(0);
      world.directory = world.directory.filter(
        (entry) => entry.hostId !== WINDOW_HOST_ID,
      );
      setRegistryOffline(WINDOW_HOST_ID);
      syncAuthorityOptions(authority);
    });
    await act(() => {
      rerender();
      return Promise.resolve();
    });
    await waitFor(() => expect(world.options).not.toBeNull());
    await waitFor(() =>
      expect(
        result.current.scope.hosts.some(
          (host) => host.hostId === WINDOW_HOST_ID,
        ),
      ).toBe(true),
    );
    expect(world.localHostId).toBe(NO_LOCAL_HOST_ID);
    const builtOptions = world.options;
    if (builtOptions === null)
      throw new Error("Host options did not build for the registry-only row");
    world.options = {
      ...builtOptions,
      readHosts: () =>
        buildHostScopeOptions({
          directory: world.directory,
          registry: world.registry,
          localHostId: world.localHostId ?? world.activeHostId,
          activeHostId: world.activeHostId,
          localService: undefined,
          localPlatform: null,
          hasLiveSession: () => false,
          leases: world.leases,
          authorityAttached: true,
          localHostSettingUp: false,
          localHostTerminalRunNote: null,
          sandboxes: null,
          sandboxListFailed: false,
          nowMs: Date.now(),
        }),
    };
    await act(() => {
      authority.advance(1);
      rerender();
      return Promise.resolve();
    });

    const scope = result.current.scope;
    expect(result.current.scopedHostId).toBe(OTHER_HOST_ID);
    expect(scope.host?.hostId).toBe(OTHER_HOST_ID);
    expect(scope.hosts.some((host) => host.hostId === WINDOW_HOST_ID)).toBe(
      true,
    );
    const switcherScope = {
      intent: "view" as const,
      hosts: scope.hosts,
      activeHostId: scope.activeHostId,
      composer: null,
      action: null,
      refusalByHostId: new Map<string, string>(),
      inertExceptHostId: null,
      disabled: false,
    };
    const selectedId = scope.host?.hostId ?? null;
    const choices = hostSwitcherChoices(switcherScope, selectedId);
    const ownRow = choices.byId.get(WINDOW_HOST_ID);
    expect(ownRow?.choice.local).toBe(true);
    expect(ownRow?.choice.disabled).toBe(false);

    const picked = liveSwitcherHost(
      switcherScope,
      ownRow,
      selectedId,
      scope.readHostAtDispatch,
    );
    expect(picked?.hostId).toBe(WINDOW_HOST_ID);
    expect(picked?.isLocalMachine).toBe(true);
    if (picked === null) throw new Error("The own host choice was rejected");
    act(() => {
      scope.setHostId(picked.hostId);
    });
    await waitFor(() =>
      expect(result.current.scopedHostId).toBe(WINDOW_HOST_ID),
    );

    const fleet = authority.fleetComputers();
    act(() => {
      authority.publishFleet(fleet, FOREIGN_HOST_ID);
      expect(
        liveSwitcherHost(
          switcherScope,
          ownRow,
          OTHER_HOST_ID,
          scope.readHostAtDispatch,
        ),
      ).toBeNull();
    });
    act(() => {
      authority.publishFleet(fleet, WINDOW_HOST_ID);
    });
    expect(
      liveSwitcherHost(
        switcherScope,
        ownRow,
        OTHER_HOST_ID,
        scope.readHostAtDispatch,
      )?.hostId,
    ).toBe(WINDOW_HOST_ID);

    const listed = world.registry;
    act(() => {
      world.registry = world.registry.filter(
        (item) => item.hostId !== WINDOW_HOST_ID,
      );
      expect(
        liveSwitcherHost(
          switcherScope,
          ownRow,
          OTHER_HOST_ID,
          scope.readHostAtDispatch,
        ),
      ).toBeNull();
    });
    // The same row returns: a new one is last seen at another minute, which
    // the row shows, so it is not the row that was picked.
    world.registry = listed;
    expect(
      liveSwitcherHost(
        switcherScope,
        ownRow,
        OTHER_HOST_ID,
        scope.readHostAtDispatch,
      )?.hostId,
    ).toBe(WINDOW_HOST_ID);

    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "other-viewer", username: "Other" },
        profile: {
          userId: "other-viewer",
          userName: "Other",
          email: "other@example.test",
        },
      });
      expect(
        liveSwitcherHost(
          switcherScope,
          ownRow,
          OTHER_HOST_ID,
          scope.readHostAtDispatch,
        ),
      ).toBeNull();
    });
  });
});
