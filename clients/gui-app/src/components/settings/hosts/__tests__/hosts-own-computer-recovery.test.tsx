import {
  FAST_WAIT,
  MAC_NAME,
  cleanupSettingsHostTest,
  expectNoRemoteHostControls,
  expectOwnUpdatesOnly,
  expectUnresolvedOwnDefault,
  installRemoteEnvironmentClients,
  installThreeAccountComputers,
  installThreeComputerAuthority,
  ownHostSettingsTree,
  setRegistryOffline,
  syncAuthorityOptions,
} from "./hosts-own-computer-restart-fixture";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { RETURN_TO_TARGET_STABILITY_MS } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  buildOverviewManagement,
  openHostHeaderMenu,
} from "@/components/settings/panels/__tests__/host-overview-test-support";
import {
  OTHER_HOST_ID,
  PERSONAL_ENVIRONMENT,
  WINDOW_HOST_ID,
  deferred,
  mountWindowHost,
  personalStatusHandler,
  shownHostName,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { answersShown } from "@/lib/query/answers-shown";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

function recoveryPage(input: {
  readonly ownStatus: "refused" | "personal" | "local";
  readonly removed: boolean;
}) {
  const gate = deferred();
  const status = vi.fn(async () => {
    if (input.ownStatus === "refused") throw new Error("status read refused");
    await gate.promise;
    return environmentStatusFixture(
      input.ownStatus === "local"
        ? { planes: { records: "local", broker: "local", room: "local" } }
        : { consent: { acceptedAt: 1, planHash: "plan-1" } },
    );
  });
  const members =
    input.ownStatus === "personal"
      ? [OTHER_HOST_ID, WINDOW_HOST_ID]
      : [OTHER_HOST_ID];
  const list = vi.fn(() => ({
    hosts: members.map((hostId) => ({
      ...reachableHost,
      hostId,
      hostLabel: hostId,
    })),
  }));
  const harness = mountWindowHost({
    "environment.status": status,
    "environment.list": () => ({ environments: [PERSONAL_ENVIRONMENT] }),
    "environment.host.list": list,
  });
  const management = buildOverviewManagement({
    getRemovalState: () => Promise.resolve({ removedByUser: input.removed }),
    convergeReady: () =>
      Promise.resolve({
        kind: "ok",
        value: { running: true, version: "99.0.0" },
      }),
  });
  Object.assign(harness.runnerHost, { hostManagement: management });
  const tree = ownHostSettingsTree(harness);
  installThreeAccountComputers();
  installRemoteEnvironmentClients();
  world.clients.set(
    OTHER_HOST_ID,
    buildEnvironmentClient({
      hostId: OTHER_HOST_ID,
      handlers: personalStatusHandler("moved"),
    }).client,
  );
  const authority = installThreeComputerAuthority();
  useSettingsEnvironmentPickStore.setState({ pick: null });
  function stop() {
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
      state: input.removed ? "not-installed" : "stopped",
      version: null,
      listenUrl: null,
      pid: null,
    };
    syncAuthorityOptions(authority);
  }
  function start() {
    world.directory = world.directory.map((entry) =>
      entry.hostId === WINDOW_HOST_ID ? mockLocalHostEntry : entry,
    );
    world.localService = {
      state: "running",
      version: "99.0.0",
      listenUrl: mockLocalHostEntry.websocketUrl,
      pid: 1,
    };
    authority.connectComputer(WINDOW_HOST_ID);
    authority.advance(RETURN_TO_TARGET_STABILITY_MS);
    syncAuthorityOptions(authority);
  }
  return { tree, stop, start, gate, status, list, management };
}

describe("Hosts before this computer can answer its first status", () => {
  afterEach(cleanupSettingsHostTest);

  it("does not open another Personal computer's Updates after a refused read and a stop", async () => {
    const page = recoveryPage({ ownStatus: "refused", removed: false });
    useHostsPageStore.setState({ tab: "updates" });
    const view = render(page.tree());
    await screen.findByText("Couldn't read these settings.", {}, FAST_WAIT);
    await waitFor(() => expect(page.list).toHaveBeenCalled(), FAST_WAIT);
    await act(async () => {
      page.stop();
      view.rerender(page.tree());
      await answersShown();
    });
    expectNoRemoteHostControls();
    expectUnresolvedOwnDefault();
    expect(screen.getByText("Couldn't read these settings.")).toBeTruthy();
  });

  it("offers Reinstall on this computer without choosing an environment", async () => {
    const page = recoveryPage({ ownStatus: "local", removed: true });
    page.stop();
    render(page.tree());
    const reinstall = await screen.findByRole<HTMLButtonElement>(
      "button",
      { name: "Reinstall Traycer" },
      FAST_WAIT,
    );
    expect(reinstall.disabled).toBe(false);
    expect(shownHostName()).toBe(MAC_NAME);
    expect(screen.getByTestId("host-identity-health").textContent).toContain(
      "Not installed",
    );
    expectUnresolvedOwnDefault();
    expectNoRemoteHostControls();
    expect(page.status).not.toHaveBeenCalled();
  });

  it("runs the bridge doctor for the stopped computer", async () => {
    const page = recoveryPage({ ownStatus: "local", removed: false });
    page.stop();
    render(page.tree());
    const menu = await openHostHeaderMenu();
    expect(screen.getByTestId("host-identity-health").textContent).toContain(
      "Stopped",
    );
    expect(screen.queryByText("Reinstall Traycer")).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Run doctor" }));
    await waitFor(
      () =>
        expect(page.management.runDoctor).toHaveBeenCalledWith({
          expectedHostId: WINDOW_HOST_ID,
        }),
      FAST_WAIT,
    );
    expectUnresolvedOwnDefault();
    expect(page.status).not.toHaveBeenCalled();
  });

  it.each(["personal", "local"] as const)(
    "keeps this computer mounted while it starts and answers %s",
    async (ownStatus) => {
      const removed = ownStatus === "personal";
      const page = recoveryPage({ ownStatus, removed });
      page.stop();
      const view = render(page.tree());
      await waitFor(() => expect(page.list).toHaveBeenCalled(), FAST_WAIT);
      const card = await screen.findByTestId(
        "host-identity-card",
        {},
        FAST_WAIT,
      );
      if (removed) {
        fireEvent.click(
          await screen.findByRole(
            "button",
            { name: "Reinstall Traycer" },
            FAST_WAIT,
          ),
        );
        await waitFor(
          () => expect(page.management.clearRemoval).toHaveBeenCalled(),
          FAST_WAIT,
        );
      }
      act(() => useHostsPageStore.getState().selectTab("updates"));
      await act(async () => {
        page.start();
        view.rerender(page.tree());
        await answersShown();
      });
      await waitFor(() => expect(page.status).toHaveBeenCalled(), FAST_WAIT);
      expect(card.isConnected).toBe(true);
      expect(screen.queryByTestId("hosts-list-pane")).toBeNull();
      expect(screen.queryByText("Loading hosts…")).toBeNull();
      expectUnresolvedOwnDefault();
      expectOwnUpdatesOnly();
      act(() => page.gate.resolve());
      await waitFor(
        () =>
          expect(
            useSettingsEnvironmentPickStore.getState().defaultPick.kind,
          ).toBe(ownStatus),
        FAST_WAIT,
      );
      if (ownStatus === "personal") {
        await screen.findByTestId(
          `hosts-list-row-${OTHER_HOST_ID}`,
          {},
          FAST_WAIT,
        );
        expect(
          screen
            .getByTestId(`hosts-list-row-${WINDOW_HOST_ID}`)
            .getAttribute("aria-current"),
        ).toBe("true");
      }
      await waitFor(expectOwnUpdatesOnly, FAST_WAIT);
    },
  );
});
