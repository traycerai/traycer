import {
  FAST_WAIT,
  FOREIGN_HOST_ID,
  MAC_NAME,
  NO_LOCAL_HOST_ID,
  cleanupSettingsHostTest,
  expectNoRemoteHostControls,
  expectOwnDefaultRetained,
  expectOwnUpdatesOnly,
  expectUnresolvedOwnDefault,
  installRemoteEnvironmentClients,
  installThreeAccountComputers,
  installThreeComputerAuthority,
  mountOwnHostSettingsTree,
  ownAccountItem,
  openOwnLocalUpdates,
  setFailOwnStatus,
  setRegistryOffline,
  syncAuthorityOptions,
  waitForRemoteStatusAnswer,
  withHostScopeHarness,
} from "./hosts-own-computer-restart-fixture";
import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  FAILOVER_CANDIDATE_STABILITY_MS,
  RETURN_TO_TARGET_STABILITY_MS,
} from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { useHostScopeFor } from "@/components/settings/host-scope/use-host-scope";
import { buildHostScopeOptions } from "@/components/settings/host-scope/host-scope-model";
import {
  hostSwitcherChoices,
  liveSwitcherHost,
} from "@/components/settings/host-scope/host-switcher-choices";
import {
  AWAY_HOST_ID,
  OTHER_HOST_ID,
  WINDOW_HOST_ID,
  listItem,
  mountWindowHost,
  personalStatusHandler,
  shownHostName,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import {
  servingComputerHostIdOf,
  useSelectionAuthorityStore,
} from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { HOST_UPDATE_REQUIRED_DETAIL } from "@/components/settings/host-scope/host-health";

function expectOwnUpdateRow(): void {
  const identity = screen.getByTestId("host-identity-card");
  expect(
    within(identity).getByTestId("host-identity-name-row").textContent,
  ).toContain(MAC_NAME);
  expect(
    within(identity).getByTestId("host-identity-health").textContent,
  ).toContain("Update required");
  const facts = within(identity).getByTestId("host-identity-fact-line");
  expect(facts.textContent).toContain("v1.5.5");
  expect(facts.textContent).toContain(HOST_UPDATE_REQUIRED_DETAIL);
  expect(within(identity).getByTestId("host-scope-update-host")).not.toBeNull();
  expect(screen.queryByTestId("environment-source-loading")).toBeNull();
}

describe("Settings does not infer another computer's environment from failover", () => {
  afterEach(cleanupSettingsHostTest);

  it("keeps the listed own host as default when its status is unread", async () => {
    setFailOwnStatus(true);
    const tree = mountOwnHostSettingsTree();
    installThreeAccountComputers();
    installRemoteEnvironmentClients();
    const authority = installThreeComputerAuthority();
    authority.goCold(WINDOW_HOST_ID);
    setRegistryOffline(WINDOW_HOST_ID);
    syncAuthorityOptions(authority);
    useSettingsEnvironmentPickStore.setState({ pick: null });
    useHostsPageStore.setState({ tab: "updates" });
    render(tree());

    await waitForRemoteStatusAnswer(OTHER_HOST_ID);
    await screen.findByText("Couldn't read these settings.", {}, FAST_WAIT);
    await waitFor(() => expectUnresolvedOwnDefault(), FAST_WAIT);
    expect(authority.snapshot().targetHostId).toBe(WINDOW_HOST_ID);
    expectNoRemoteHostControls();
    expect(screen.queryByTestId("host-scope-vanished")).toBeNull();
  });

  it.each([
    { registryState: "listed", refusedLease: true },
    { registryState: "unknown", refusedLease: true },
    { registryState: "listed", refusedLease: false },
    { registryState: "unknown", refusedLease: false },
  ] as const)(
    "shows the local host below the version floor ($registryState registry, refused lease: $refusedLease)",
    async ({ registryState, refusedLease }) => {
      const tree = mountOwnHostSettingsTree();
      installThreeAccountComputers();
      installRemoteEnvironmentClients();
      world.registry = world.registry.flatMap((item) => {
        if (item.hostId !== WINDOW_HOST_ID) return [item];
        return registryState === "unknown"
          ? []
          : [{ ...item, status: { ...item.status, appVersion: "1.5.5" } }];
      });
      world.directory = [
        { ...mockLocalHostEntry, version: "1.5.5" },
        ...world.directory.filter((entry) => entry.hostId !== WINDOW_HOST_ID),
      ];
      world.minimumHostVersion = "2.0.0";
      const authority = installThreeComputerAuthority();
      if (refusedLease) {
        authority.reportIncompatible(WINDOW_HOST_ID, {
          code: "PROTOCOL_MAJOR_MISMATCH",
          hostVersion: "1.5.5",
          minSupportedVersion: "2.0.0",
          clientCompatibility: null,
        });
      } else {
        // The app never dials a version below the floor, so no lease refuses it.
        authority.goCold(WINDOW_HOST_ID);
        world.localService = {
          state: "running",
          version: "1.5.5",
          listenUrl: "ws://127.0.0.1:4917/rpc",
          pid: 1,
        };
      }
      syncAuthorityOptions(authority);
      useSettingsEnvironmentPickStore.setState({ pick: null });
      useHostsPageStore.setState({ tab: "updates" });
      const view = render(tree());

      await waitForRemoteStatusAnswer(AWAY_HOST_ID);
      await waitForRemoteStatusAnswer(OTHER_HOST_ID);
      await waitFor(() => expectUnresolvedOwnDefault(), FAST_WAIT);
      await waitFor(expectOwnUpdateRow, FAST_WAIT);
      expect(authority.snapshot().targetHostId).toBe(WINDOW_HOST_ID);
      expectNoRemoteHostControls();

      // The old version stays listed while its update waits for running work.
      world.localHostSettingUp = true;
      world.options = null;
      view.rerender(tree());
      expectOwnUpdateRow();
      world.localHostSettingUp = false;

      await act(() => {
        world.registry = [
          ownAccountItem("connectable"),
          ...world.registry.filter((item) => item.hostId !== WINDOW_HOST_ID),
        ];
        world.directory = [
          { ...mockLocalHostEntry, version: "99.0.0" },
          ...world.directory.filter((entry) => entry.hostId !== WINDOW_HOST_ID),
        ];
        const recoveredAuthority = installThreeComputerAuthority();
        syncAuthorityOptions(recoveredAuthority);
        return Promise.resolve();
      });
      await waitFor(() => {
        expectOwnUpdatesOnly();
        expect(screen.queryByTestId("host-scope-update-host")).toBeNull();
      }, FAST_WAIT);
    },
  );

  it("opens this computer's page when Traycer was removed from it before Settings opened", async () => {
    const tree = mountOwnHostSettingsTree();
    installThreeAccountComputers();
    installRemoteEnvironmentClients();
    const authority = installThreeComputerAuthority();
    authority.goCold(WINDOW_HOST_ID);
    setRegistryOffline(WINDOW_HOST_ID);
    world.directory = world.directory.map((entry) =>
      entry.hostId === WINDOW_HOST_ID
        ? {
            ...mockLocalHostEntry,
            websocketUrl: null,
            transportDialability: "not-dialable",
          }
        : entry,
    );
    world.localService = {
      state: "not-installed",
      version: null,
      listenUrl: null,
      pid: null,
    };
    syncAuthorityOptions(authority);
    useSettingsEnvironmentPickStore.setState({ pick: null });
    render(tree());

    await waitFor(() => {
      const identity = screen.getByTestId("host-identity-card");
      expect(
        within(identity).getByTestId("host-identity-health").textContent,
      ).toContain("Not installed");
    }, FAST_WAIT);
    expect(shownHostName()).toBe(MAC_NAME);
    expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual({
      kind: "local",
      hostId: WINDOW_HOST_ID,
      hostName: MAC_NAME,
    });
    expectNoRemoteHostControls();
  });

  it("keeps an offline registry-only own host as the unresolved default", async () => {
    const tree = mountOwnHostSettingsTree();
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
    render(tree());

    await waitForRemoteStatusAnswer(OTHER_HOST_ID);
    await waitFor(() => expectUnresolvedOwnDefault(), FAST_WAIT);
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
    await waitFor(
      () =>
        expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual({
          kind: "local",
          hostId: OTHER_HOST_ID,
          hostName: MAC_NAME,
        }),
      FAST_WAIT,
    );
    await screen.findByTestId(
      `host-auto-update-${OTHER_HOST_ID}`,
      {},
      FAST_WAIT,
    );
    expect(screen.queryByTestId("host-scope-vanished")).toBeNull();
  });

  it("releases a departed own target when the viewer changes", async () => {
    const tree = mountOwnHostSettingsTree();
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
    render(tree());
    await waitFor(() => expectOwnDefaultRetained(), FAST_WAIT);
    await waitFor(
      () =>
        expect(useSelectionAuthorityStore.getState().ownTargetHostId).toBe(
          WINDOW_HOST_ID,
        ),
      FAST_WAIT,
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
    await waitFor(() => expectOwnDefaultRetained(), FAST_WAIT);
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
    await waitFor(
      () =>
        expect(useSettingsEnvironmentPickStore.getState().defaultHostId).toBe(
          OTHER_HOST_ID,
        ),
      FAST_WAIT,
    );
    await waitFor(
      () =>
        expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual({
          kind: "local",
          hostId: OTHER_HOST_ID,
          hostName: MAC_NAME,
        }),
      FAST_WAIT,
    );
    await screen.findByTestId(
      `host-auto-update-${OTHER_HOST_ID}`,
      {},
      FAST_WAIT,
    );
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
    await waitFor(
      () =>
        expect(servingComputerHostIdOf(authority.snapshot())).toBe(
          OTHER_HOST_ID,
        ),
      FAST_WAIT,
    );
    await waitForRemoteStatusAnswer(OTHER_HOST_ID);
    await waitFor(() => expect(world.options).not.toBeNull(), FAST_WAIT);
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
    await waitFor(
      () =>
        expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual({
          kind: "local",
          hostId: OTHER_HOST_ID,
          hostName: MAC_NAME,
        }),
      FAST_WAIT,
    );
    await screen.findByTestId(
      `host-auto-update-${OTHER_HOST_ID}`,
      {},
      FAST_WAIT,
    );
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
    await waitFor(
      () =>
        expect(useSettingsEnvironmentPickStore.getState().defaultHostId).toBe(
          OTHER_HOST_ID,
        ),
      FAST_WAIT,
    );
    await waitFor(
      () =>
        expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual({
          kind: "local",
          hostId: OTHER_HOST_ID,
          hostName: MAC_NAME,
        }),
      FAST_WAIT,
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
    await waitFor(
      () =>
        expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual({
          kind: "local",
          hostId: AWAY_HOST_ID,
          hostName: MAC_NAME,
        }),
      FAST_WAIT,
    );
    await screen.findByTestId(
      `host-auto-update-${AWAY_HOST_ID}`,
      {},
      FAST_WAIT,
    );
    expect(
      screen.queryByTestId(`host-auto-update-${OTHER_HOST_ID}`),
    ).toBeNull();
    expect(screen.queryByTestId("host-scope-vanished")).toBeNull();
  });

  it("keeps the own target unresolved across the unlisted local restart gap, then opens it on return", async () => {
    const tree = mountOwnHostSettingsTree();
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
    render(tree());

    await waitForRemoteStatusAnswer(OTHER_HOST_ID);
    await waitFor(() => expectUnresolvedOwnDefault(), FAST_WAIT);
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
    await waitFor(
      () =>
        expect(servingComputerHostIdOf(authority.snapshot())).toBe(
          WINDOW_HOST_ID,
        ),
      FAST_WAIT,
    );
    expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual({
      kind: "local",
      hostId: WINDOW_HOST_ID,
      hostName: MAC_NAME,
    });
    await waitFor(() => expectOwnUpdatesOnly(), FAST_WAIT);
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
    await waitFor(
      () =>
        expect(servingComputerHostIdOf(authority.snapshot())).toBe(
          OTHER_HOST_ID,
        ),
      FAST_WAIT,
    );
    expect(authority.snapshot().effectiveHostId).toBe(OTHER_HOST_ID);
    await waitFor(
      () =>
        expect(useSettingsEnvironmentPickStore.getState().defaultHostId).toBe(
          OTHER_HOST_ID,
        ),
      FAST_WAIT,
    );
    await waitFor(
      () =>
        expect(useSettingsEnvironmentPickStore.getState().defaultPick).toEqual({
          kind: "local",
          hostId: OTHER_HOST_ID,
          hostName: MAC_NAME,
        }),
      FAST_WAIT,
    );
    await screen.findByTestId(
      `host-auto-update-${OTHER_HOST_ID}`,
      {},
      FAST_WAIT,
    );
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
    }, FAST_WAIT);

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
    }, FAST_WAIT);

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
    }, FAST_WAIT);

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
    }, FAST_WAIT);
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
    await waitFor(
      () =>
        expect(useSelectionAuthorityStore.getState().ownTargetHostId).toBe(
          WINDOW_HOST_ID,
        ),
      FAST_WAIT,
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
    await waitFor(() => expect(world.options).not.toBeNull(), FAST_WAIT);
    await waitFor(
      () =>
        expect(
          result.current.scope.hosts.some(
            (host) => host.hostId === WINDOW_HOST_ID,
          ),
        ).toBe(true),
      FAST_WAIT,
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
    await waitFor(
      () => expect(result.current.scopedHostId).toBe(WINDOW_HOST_ID),
      FAST_WAIT,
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
