import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FAILOVER_CANDIDATE_STABILITY_MS,
  RETURN_TO_TARGET_STABILITY_MS,
} from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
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
import { servingComputerHostIdOf } from "@/stores/host/selection-authority-store";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

const OTHER_COMPUTER_IDS = [AWAY_HOST_ID, OTHER_HOST_ID] as const;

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
  const others = OTHER_COMPUTER_IDS.map((hostId) => ({
    ...listItem(hostId, "connectable"),
    displayName: MAC_NAME,
  }));
  world.registry = [listItem(WINDOW_HOST_ID, "connectable"), ...others];
  world.directory = [
    ...world.directory.filter((entry) => entry.hostId === WINDOW_HOST_ID),
    ...others.map((item) => hostListItemToDirectoryEntry(item, RELAY_BASE_URL)),
  ];
  world.activeHostId = WINDOW_HOST_ID;
  world.localHostId = WINDOW_HOST_ID;
  world.options = null;
}

function installRemoteEnvironmentClients(): void {
  recordRegionManifests();
  for (const hostId of OTHER_COMPUTER_IDS) {
    recordNegotiatedHostManifest(hostId, DEVELOPMENT_MANIFEST);
    const { client } = buildEnvironmentClient({
      hostId,
      handlers: personalStatusHandler("local"),
    });
    world.clients.set(hostId, client);
  }
}

function syncAuthorityOptions(authority: SelectionAuthorityFixture): void {
  const snapshot = authority.snapshot();
  world.leases = [...snapshot.leases];
  world.activeHostId = snapshot.effectiveHostId;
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

async function openOwnLocalUpdates() {
  machine.place = { kind: "local" };
  installThreeAccountComputers();
  installRemoteEnvironmentClients();
  const shell = mountShell(undefined);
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
    expectOwnUpdatesOnly();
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
  afterEach(() => cleanup());

  it("does not replace an unread own status with another computer's Local page", async () => {
    machine.place = { kind: "local" };
    machine.failStatus = () => true;
    installThreeAccountComputers();
    const shell = mountShell(undefined);
    installRemoteEnvironmentClients();
    const authority = installThreeComputerAuthority();
    authority.goCold(WINDOW_HOST_ID);
    setRegistryOffline(WINDOW_HOST_ID);
    world.localHostId = WINDOW_HOST_ID;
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

    await findSettingsElement("settings-sidebar-item-host");
    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    expectNoRemoteHostControls();
    expect(screen.queryByTestId("host-scope-vanished")).toBeNull();
  });
});
