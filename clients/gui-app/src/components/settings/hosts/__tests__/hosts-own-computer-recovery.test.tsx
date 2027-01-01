import {
  FAST_WAIT,
  MAC_NAME,
  cleanupSettingsHostTest,
  expectNoRemoteHostControls,
  expectUnresolvedOwnDefault,
  installRemoteEnvironmentClients,
  OTHER_COMPUTER_IDS,
  installThreeAccountComputers,
  installThreeComputerAuthority,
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
import type {
  LocalHostSnapshot,
  IHostManagement,
} from "@traycer-clients/shared/platform/runner-host";
import { RETURN_TO_TARGET_STABILITY_MS } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { LOCAL_HOST_SLOW_START_THRESHOLD_MS } from "@/components/host/host-provisioning-controller";
import { HostReadinessControllerProvider } from "@/components/layout/host-readiness-controller";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { teamHostBoundary } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { EnvironmentPickUpkeep } from "@/components/settings/environment/environment-pick-upkeep";
import { hostOptionsFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { HostsPage } from "@/components/settings/hosts/hosts-page";
import {
  buildOverviewManagement,
  NOT_INSTALLED_CONTROLLER_STATUS,
} from "@/components/settings/panels/__tests__/host-overview-test-support";
import {
  OTHER_HOST_ID,
  PERSONAL_ENVIRONMENT,
  WINDOW_HOST_ID,
  deferred,
  mountWindowHost,
  personalStatusHandler,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import { SettingsSectionContext } from "@/components/settings/settings-section-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { HostCompatibilityProvider } from "@/lib/host";
import { runnerMutationKeys } from "@/lib/query-keys";
import { answersShown } from "@/lib/query/answers-shown";

import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

async function mountRecovery(input: {
  readonly state:
    | "removed"
    | "incomplete"
    | "stopped"
    | "failed"
    | "no-local-host";
  readonly section: "host" | "providers";
  readonly status: "local" | "partial" | "refused";
}) {
  const gate = deferred();
  const status = vi.fn(async () => {
    await gate.promise;
    if (input.status === "refused") throw new Error("status read refused");
    return environmentStatusFixture({
      planes: {
        records: "local",
        broker: input.status === "partial" ? "moved" : "local",
        room: "local",
      },
    });
  });
  const harness = mountWindowHost({
    "environment.status": status,
    "environment.list": () => ({ environments: [PERSONAL_ENVIRONMENT] }),
    "environment.host.list": () => ({
      hosts: [
        { ...reachableHost, hostId: OTHER_HOST_ID, hostLabel: OTHER_HOST_ID },
      ],
    }),
  });
  let removedByUser = input.state === "removed" || input.state === "incomplete";
  const clear = deferred();
  const converge = deferred();
  const convergeReady = vi.fn<IHostManagement["convergeReady"]>(async () => {
    await converge.promise;
    return { kind: "ok" as const, value: { running: true, version: "99.0.0" } };
  });
  const management = buildOverviewManagement({
    getHostControllerStatus: () =>
      Promise.resolve({
        ...NOT_INSTALLED_CONTROLLER_STATUS,
        lastEnsureFailure:
          input.state === "failed"
            ? { message: "Traycer could not start.", code: null }
            : null,
      }),
    getRemovalState: () =>
      Promise.resolve(
        removedByUser && input.state === "incomplete"
          ? { removedByUser, removalIncomplete: true as const }
          : { removedByUser },
      ),
    clearRemoval: vi.fn(async () => {
      await clear.promise;
      removedByUser = false;
    }),
    convergeReady,
  });
  const hasLocalHost = input.state !== "no-local-host";
  const listeners = new Set<(snapshot: LocalHostSnapshot | null) => void>();
  let local: LocalHostSnapshot | null = null;
  Object.assign(harness.runnerHost, {
    hasLocalHost,
    hostManagement: hasLocalHost ? management : null,
    onLocalHostChange(handler: (snapshot: LocalHostSnapshot | null) => void) {
      listeners.add(handler);
      handler(local);
      return { dispose: () => listeners.delete(handler) };
    },
  });
  function publish(snapshot: LocalHostSnapshot | null) {
    local = snapshot;
    for (const handler of listeners) handler(local);
  }
  installThreeAccountComputers();
  installRemoteEnvironmentClients();
  // The shared environment client defaults to a local entry. Readiness
  // must see a real remote target when the window has failed over.
  const other = world.directory.find((entry) => entry.hostId === OTHER_HOST_ID);
  if (!other) throw new Error("Missing Personal computer");
  const { client, hosts } = buildEnvironmentClient({
    hostId: OTHER_HOST_ID,
    handlers: personalStatusHandler("moved"),
  });
  hosts.set(OTHER_HOST_ID, other);
  world.clients.set(OTHER_HOST_ID, client);
  const authority = installThreeComputerAuthority();
  if (input.section === "providers") {
    for (const id of OTHER_COMPUTER_IDS) authority.goCold(id);
  }
  useSettingsEnvironmentPickStore.setState({ pick: null });
  const directory = teamHostBoundary.directory;
  if (directory === null) throw new Error("Missing test directory");
  vi.spyOn(directory, "findById").mockImplementation(
    (id) => world.directory.find((entry) => entry.hostId === id) ?? null,
  );
  vi.spyOn(directory, "list").mockImplementation(() =>
    Promise.resolve(world.directory),
  );
  vi.spyOn(directory, "getLocalHostId").mockReturnValue(
    hasLocalHost ? WINDOW_HOST_ID : null,
  );
  function stop() {
    publish(null);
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
    world.localService = hasLocalHost
      ? {
          state:
            removedByUser && input.state === "removed"
              ? "not-installed"
              : "stopped",
          version: null,
          listenUrl: null,
          pid: null,
        }
      : undefined;
    syncAuthorityOptions(authority);
  }
  stop();
  if (input.state === "removed" && input.section === "host") {
    await waitFor(
      () => expect(authority.snapshot().effectiveHostId).toBe(OTHER_HOST_ID),
      FAST_WAIT,
    );
    authority.advance(0);
    syncAuthorityOptions(authority);
  }
  function tree(open: boolean) {
    return (
      <harness.Wrapper>
        <HostCompatibilityProvider>
          <HostReadinessControllerProvider
            startPageShown={false}
            onOpenSettings={vi.fn()}
            onConfigureShell={vi.fn()}
          >
            {open ? (
              <TooltipProvider>
                <SettingsSectionContext value={input.section}>
                  <EnvironmentPickUpkeep />
                  <PersonalPageFrame section={input.section}>
                    {input.section === "host" ? (
                      <HostsPage />
                    ) : (
                      "Provider settings"
                    )}
                  </PersonalPageFrame>
                </SettingsSectionContext>
              </TooltipProvider>
            ) : null}
          </HostReadinessControllerProvider>
        </HostCompatibilityProvider>
      </harness.Wrapper>
    );
  }
  const view = render(tree(true));
  function show(open: boolean) {
    view.rerender(tree(open));
  }
  function reportRunning() {
    removedByUser = false;
    publish({
      hostId: WINDOW_HOST_ID,
      websocketUrl: "ws://127.0.0.1:4917/rpc",
      version: "99.0.0",
      pid: 1,
      systemHostName: MAC_NAME,
      displayName: MAC_NAME,
      availability: "available",
    });
  }
  async function start() {
    await act(async () => {
      reportRunning();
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
      show(true);
      await answersShown();
    });
    await waitFor(() => expect(status).toHaveBeenCalled(), FAST_WAIT);
  }
  return {
    show,
    reportRunning,
    start,
    stop,
    gate,
    status,
    clear,
    converge,
    convergeReady,
    management,
    authority,
    queryClient: harness.queryClient,
  };
}

function expectBusy(name: string) {
  const button = screen.getByRole<HTMLButtonElement>("button", { name });
  expect(button.disabled).toBe(true);
  expect(
    within(button).getByTestId("settings-start-traycer-pending"),
  ).toBeTruthy();
}
const reinstall = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "Reinstall Traycer" });
const startButton = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "Start Traycer" });

describe("Settings waiting for this computer's first environment status", () => {
  afterEach(cleanupSettingsHostTest);

  it("offers Reinstall without quit instructions for an incomplete saved removal", async () => {
    await mountRecovery({
      state: "incomplete",
      section: "providers",
      status: "local",
    });
    await screen.findByRole("button", { name: "Reinstall Traycer" }, FAST_WAIT);
    expect(screen.queryByText(/quit Traycer/i)).toBeNull();
    expect(
      screen.getByText("Removing Traycer from this computer didn't finish"),
    ).toBeTruthy();
  });

  it("restores the unfinished removal notice when Reinstall cannot clear it", async () => {
    const page = await mountRecovery({
      state: "incomplete",
      section: "providers",
      status: "local",
    });
    vi.mocked(page.management.clearRemoval).mockImplementationOnce(async () => {
      await page.clear.promise;
      throw new Error("Could not clear removal");
    });
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: "Reinstall Traycer" },
        FAST_WAIT,
      ),
    );
    await waitFor(() => expectBusy("Reinstall Traycer"), FAST_WAIT);
    page.clear.resolve();
    await waitFor(() => expect(reinstall().disabled).toBe(false), FAST_WAIT);
    expect(
      screen.getByText("Removing Traycer from this computer didn't finish"),
    ).toBeTruthy();
  });

  it("says a removal from another window didn't finish when Start runs into it", async () => {
    vi.useFakeTimers();
    const page = await mountRecovery({
      state: "stopped",
      section: "providers",
      status: "local",
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LOCAL_HOST_SLOW_START_THRESHOLD_MS);
    });
    vi.useRealTimers();
    vi.spyOn(page.management, "getRemovalState").mockResolvedValue({
      removedByUser: true,
      removalIncomplete: true,
    });
    page.convergeReady.mockResolvedValueOnce({
      kind: "ok",
      value: { running: false, version: null },
    });
    fireEvent.click(startButton());
    await screen.findByText(
      "Removing Traycer from this computer didn't finish",
      undefined,
      FAST_WAIT,
    );
  });

  it("reinstalls once, then waits for the real default before opening Hosts", async () => {
    const page = await mountRecovery({
      state: "removed",
      section: "host",
      status: "local",
    });
    await screen.findByRole("button", { name: "Reinstall Traycer" }, FAST_WAIT);
    expect(
      screen.getByText("You removed Traycer from this computer"),
    ).toBeTruthy();
    expectUnresolvedOwnDefault();
    expect(page.authority.snapshot().servingPeer?.kind).toBe("computer");
    expect(page.status).not.toHaveBeenCalled();
    expect(page.convergeReady).not.toHaveBeenCalled();
    fireEvent.click(reinstall());
    page.show(false);
    page.show(true);
    expectBusy("Reinstall Traycer");
    expect(page.convergeReady).not.toHaveBeenCalled();
    page.clear.resolve();
    await waitFor(
      () => expect(page.convergeReady).toHaveBeenCalledExactlyOnceWith(false),
      FAST_WAIT,
    );
    await waitFor(() => expectBusy("Reinstall Traycer"), FAST_WAIT);
    page.converge.resolve();
    await page.start();
    expect(screen.getByTestId("environment-source-loading")).toBeTruthy();
    expectUnresolvedOwnDefault();
    page.gate.resolve();
    await screen.findByTestId("host-identity-card", {}, FAST_WAIT);
    expect(useSettingsEnvironmentPickStore.getState().defaultPick.kind).toBe(
      "local",
    );
  });

  it("keeps Updates closed through launch and Start until a partly moved computer answers", async () => {
    vi.useFakeTimers();
    useHostsPageStore.setState({ tab: "updates" });
    const page = await mountRecovery({
      state: "stopped",
      section: "host",
      status: "partial",
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LOCAL_HOST_SLOW_START_THRESHOLD_MS - 1);
    });
    expect(screen.getByTestId("environment-source-loading")).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    vi.useRealTimers();
    expect(
      screen.getByText("Traycer isn't running on this computer"),
    ).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("tab")).toBeNull();
    fireEvent.click(startButton());
    await waitFor(
      () => expect(page.convergeReady).toHaveBeenCalledExactlyOnceWith(false),
      FAST_WAIT,
    );
    await waitFor(() => expectBusy("Start Traycer"), FAST_WAIT);
    page.converge.resolve();
    await page.start();
    expectNoRemoteHostControls();
    expect(screen.getByTestId("environment-source-loading")).toBeTruthy();
    page.gate.resolve();
    await waitFor(
      () =>
        expect(
          useSettingsEnvironmentPickStore.getState().defaultPick.kind,
        ).toBe("personal"),
      FAST_WAIT,
    );
  });

  it("offers Try again for a launch failure the app already knows about", async () => {
    const page = await mountRecovery({
      state: "failed",
      section: "providers",
      status: "local",
    });
    await screen.findByText("Traycer could not start.", {}, FAST_WAIT);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(
      () => expect(page.convergeReady).toHaveBeenCalledExactlyOnceWith(false),
      FAST_WAIT,
    );
    await waitFor(() => expectBusy("Try again"), FAST_WAIT);
    page.converge.resolve();
    await page.start();
    page.gate.resolve();
    await screen.findByText("Provider settings", {}, FAST_WAIT);
  });

  it("still offers Reinstall after a list refetch fails on Providers", async () => {
    const page = await mountRecovery({
      state: "removed",
      section: "providers",
      status: "local",
    });
    await screen.findByRole("button", { name: "Reinstall Traycer" }, FAST_WAIT);
    expect(page.authority.snapshot().servingPeer?.kind).toBe("pool");
    world.listsFailed = true;
    world.options = null;
    page.show(true);
    expect(reinstall().disabled).toBe(false);
    expectUnresolvedOwnDefault();
  });

  it.each(["removed", "stopped"] as const)(
    "keeps the empty list retry above recovery when Traycer is %s",
    async (state) => {
      vi.useFakeTimers();
      const page = await mountRecovery({
        state,
        section: "providers",
        status: "local",
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(LOCAL_HOST_SLOW_START_THRESHOLD_MS);
      });
      vi.useRealTimers();
      const retryLists = vi.fn();
      world.directory = [];
      world.registry = [];
      world.options = hostOptionsFixture({
        hosts: [],
        listsFailed: true,
        retryLists,
      });
      page.show(true);
      const action = state === "removed" ? reinstall() : startButton();
      expect(action.disabled).toBe(false);
      const notice = screen.getByText("Couldn't load your hosts");
      expect(
        notice.compareDocumentPosition(action) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(retryLists).toHaveBeenCalledOnce();
      expect(page.convergeReady).not.toHaveBeenCalled();
      expectUnresolvedOwnDefault();
    },
  );

  it.each([
    { outcome: "deferred", settled: "before" },
    { outcome: "rejected", settled: "before" },
    { outcome: "failed", settled: "after" },
  ] as const)(
    "waits afresh on stop when Start $outcome $settled the host became ready",
    async ({ outcome, settled }) => {
      vi.useFakeTimers();
      const page = await mountRecovery({
        state: "stopped",
        section: "host",
        status: "local",
      });
      const reason = "Traycer could not start while an update was in progress.";
      page.convergeReady.mockImplementationOnce(async () => {
        await page.converge.promise;
        if (outcome === "rejected") throw new Error(reason);
        if (outcome === "failed")
          return { kind: "failed", message: reason, errorCode: null };
        return { kind: "deferred", message: reason };
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(LOCAL_HOST_SLOW_START_THRESHOLD_MS);
      });
      vi.useRealTimers();
      fireEvent.click(startButton());
      await waitFor(() => expectBusy("Start Traycer"), FAST_WAIT);
      // The service returns and stops before a route opens. A failed
      // status read would take precedence over the startup wait.
      if (settled === "after") {
        act(page.reportRunning);
        page.converge.resolve();
        await waitFor(() => {
          const attempt = page.queryClient.getMutationCache().find({
            mutationKey: runnerMutationKeys.hostConvergeReady(),
          });
          expect(attempt?.state.error?.message).toBe(reason);
        }, FAST_WAIT);
      } else {
        page.converge.resolve();
        await screen.findByText(reason, {}, FAST_WAIT);
        expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
        act(page.reportRunning);
      }
      expect(screen.getByTestId("environment-source-loading")).toBeTruthy();
      vi.useFakeTimers();
      act(() => {
        page.stop();
        page.show(true);
      });
      expect(screen.queryByText(reason)).toBeNull();
      expect(screen.getByTestId("environment-source-loading")).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(LOCAL_HOST_SLOW_START_THRESHOLD_MS);
      });
      expect(startButton().disabled).toBe(false);
      expect(screen.queryByText(reason)).toBeNull();
    },
  );

  it.each([false, true])(
    "keeps a failed Reinstall across leaving Settings (brief start %s)",
    async (brief) => {
      const page = await mountRecovery({
        state: "removed",
        section: "host",
        status: "local",
      });
      page.convergeReady.mockImplementationOnce(async () => {
        await page.converge.promise;
        return {
          kind: "failed",
          message: "The installer could not write to the folder.",
          errorCode: null,
        };
      });
      await screen.findByRole(
        "button",
        { name: "Reinstall Traycer" },
        FAST_WAIT,
      );
      expect(page.convergeReady).not.toHaveBeenCalled();
      fireEvent.click(reinstall());
      page.clear.resolve();
      await waitFor(
        () => expect(page.convergeReady).toHaveBeenCalled(),
        FAST_WAIT,
      );
      if (brief) {
        await waitFor(() => expectBusy("Reinstall Traycer"), FAST_WAIT);
        await page.start();
        act(() => {
          page.stop();
          page.show(true);
        });
        expectBusy("Reinstall Traycer");
        page.show(false);
      }
      page.converge.resolve();
      if (!brief) {
        await screen.findByText(
          "The installer could not write to the folder.",
          {},
          FAST_WAIT,
        );
        page.show(false);
      }
      page.show(true);
      await screen.findByText(
        "The installer could not write to the folder.",
        {},
        FAST_WAIT,
      );
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(
        () => expect(page.convergeReady).toHaveBeenCalledTimes(2),
        FAST_WAIT,
      );
      expect(page.management.clearRemoval).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps Diagnostics out of the wait and preserves a refused status read after another stop", async () => {
    useHostsPageStore.setState({ tab: "diagnostics" });
    const page = await mountRecovery({
      state: "removed",
      section: "host",
      status: "refused",
    });
    await screen.findByRole("button", { name: "Reinstall Traycer" }, FAST_WAIT);
    await page.start();
    expect(screen.queryByText("Online")).toBeNull();
    expect(screen.queryByText(/isn't running/)).toBeNull();
    expect(screen.getByTestId("environment-source-loading")).toBeTruthy();
    page.gate.resolve();
    await screen.findByText("Couldn't read these settings.", {}, FAST_WAIT);
    act(() => {
      page.stop();
      page.show(true);
    });
    expect(screen.getByText("Couldn't read these settings.")).toBeTruthy();
  });

  it("never offers local recovery on a shell without a local host, even after the wait", async () => {
    vi.useFakeTimers();
    await mountRecovery({
      state: "no-local-host",
      section: "host",
      status: "local",
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LOCAL_HOST_SLOW_START_THRESHOLD_MS);
    });
    expect(screen.getByTestId("environment-source-loading")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
