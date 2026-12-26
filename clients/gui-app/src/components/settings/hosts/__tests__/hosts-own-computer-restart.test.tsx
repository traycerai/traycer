import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
import { teamHostBoundary } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  MAC_NAME,
  findSettingsElement,
  machine,
  mountShell,
  showsMac,
} from "./hosts-moved-computer-fixture";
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
const remoteStatusAnswers = new Map<string, number>();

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
  return authority;
}

describe("Settings keeps the window's own computer through host restart", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    remoteStatusAnswers.clear();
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
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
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
      world.registry = [ownAccountItem("offline"), ...world.registry];
      authority.connectComputer(WINDOW_HOST_ID);
      authority.advance(RETURN_TO_TARGET_STABILITY_MS);
      syncAuthorityOptions(authority);
      return Promise.resolve();
    });
    expectOwnUpdatesOnly();
  });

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
    expect(authority.snapshot().targetHostId).toBe(WINDOW_HOST_ID);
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
});
