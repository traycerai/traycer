import {
  FAST_WAIT,
  MAC_NAME,
  NO_LOCAL_HOST_ID,
  cleanupSettingsHostTest,
  expectNoRemoteHostControls,
  expectOwnDefaultRetained,
  expectOwnUpdatesOnly,
  openOwnLocalUpdates,
  ownAccountItem,
  setRegistryOffline,
  syncAuthorityOptions,
  waitForRemoteStatusAnswer,
} from "./hosts-own-computer-restart-fixture";
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  FAILOVER_CANDIDATE_STABILITY_MS,
  RETURN_TO_TARGET_STABILITY_MS,
} from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  AWAY_HOST_ID,
  OTHER_HOST_ID,
  WINDOW_HOST_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import { servingComputerHostIdOf } from "@/stores/host/selection-authority-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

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

describe("Settings keeps the window's own computer through host restart", () => {
  afterEach(cleanupSettingsHostTest);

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
    await waitFor(
      () =>
        expect(screen.getByTestId("host-identity-card").textContent).toContain(
          MAC_NAME,
        ),
      FAST_WAIT,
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
    await waitFor(() => expectOwnUpdatesOnly(), FAST_WAIT);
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
      await waitFor(() => expectOwnUpdatesOnly(), FAST_WAIT);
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
    await waitFor(
      () =>
        expect(servingComputerHostIdOf(authority.snapshot())).toBe(
          OTHER_HOST_ID,
        ),
      FAST_WAIT,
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
    await waitFor(
      () =>
        expect(servingComputerHostIdOf(authority.snapshot())).toBe(
          AWAY_HOST_ID,
        ),
      FAST_WAIT,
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
    await waitFor(
      () =>
        expect(servingComputerHostIdOf(authority.snapshot())).toBe(
          WINDOW_HOST_ID,
        ),
      FAST_WAIT,
    );
    await waitFor(() => expectOwnUpdatesOnly(), FAST_WAIT);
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
    await waitFor(
      () =>
        expect(servingComputerHostIdOf(authority.snapshot())).toBe(
          AWAY_HOST_ID,
        ),
      FAST_WAIT,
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
