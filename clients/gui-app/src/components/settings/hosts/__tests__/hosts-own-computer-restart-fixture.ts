// Import this fixture first so Vitest registers the host boundary mocks
// before loading the Host Settings surface and its stores.

vi.mock("@/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/analytics")>()),
  ...(
    await import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks")
  ).analyticsModule(),
}));
vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  async (importOriginal) =>
    (
      await import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks")
    ).hostsRunningConfigurationModule(
      await importOriginal<
        typeof import("@/components/settings/environment/use-hosts-running-configuration")
      >(),
    ),
);
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) =>
  (
    await import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks")
  ).cloudChatQueriesModule(
    await importOriginal<
      typeof import("@/hooks/chats/use-cloud-chat-queries")
    >(),
  ),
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
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({
    state: { location: { search: { settingsOverlay: true } } },
    navigate: vi.fn(),
  }),
}));

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { createElement, useLayoutEffect, type ReactNode } from "react";
import { beforeEach, expect, vi } from "vitest";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { EnvironmentPickUpkeep } from "@/components/settings/environment/environment-pick-upkeep";
import { LocalMovePageOr } from "@/components/settings/environment/local-move-page";
import { HostsPage } from "@/components/settings/hosts/hosts-page";
import { installListLayout } from "./hosts-list-layout";
import { SettingsRetiredHostTabContext } from "@/components/settings/panels/host-overview-tab-state";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import {
  SettingsDefaultHost,
  useOpenSettingsHost,
} from "@/components/settings/settings-default-host";
import { SettingsSectionContext } from "@/components/settings/settings-section-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { SettingsDensityContext } from "@/providers/settings-density-context";
import { SettingsEnvironmentPickPersistLifecycleBridge } from "@/providers/settings-environment-pick-persist-lifecycle-bridge";
import {
  teamHostBoundary,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  AWAY_HOST_ID,
  DEVELOPMENT_MANIFEST,
  OTHER_HOST_ID,
  PERSONAL_ENVIRONMENT,
  RELAY_BASE_URL,
  WINDOW_HOST_ID,
  listItem,
  mountWindowHost,
  personalStatusHandler,
  recordRegionManifests,
  resetAwayFixture,
  setAccountComputers,
  shownHostName,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  setSystemModalsAvailable,
  setSystemTabModalApi,
} from "@/stores/tabs/system-tab-modal-bridge";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

export const MAC_NAME = mockLocalHostEntry.label;
export const FAST_WAIT = { interval: 5 } as const;
export const OTHER_COMPUTER_IDS = [AWAY_HOST_ID, OTHER_HOST_ID] as const;
export const NO_LOCAL_HOST_ID = "__no-local-host__";
export const FOREIGN_HOST_ID = "host-foreign";

const remoteStatusAnswers = new Map<string, number>();
let restoreListLayout: (() => void) | null = null;
let failOwnStatus = false;

beforeEach(() => {
  restoreListLayout = installListLayout();
  setSystemModalsAvailable(true);
});

export function setFailOwnStatus(next: boolean): void {
  failOwnStatus = next;
}

export function cleanupSettingsHostTest(): void {
  cleanup();
  vi.restoreAllMocks();
  remoteStatusAnswers.clear();
  world.listsFailed = false;
  failOwnStatus = false;
  setSystemModalsAvailable(false);
  resetSettingsOpenIntentForTests();
  useHostsPageStore.getState().reset();
  restoreListLayout?.();
  restoreListLayout = null;
  resetAwayFixture();
  useSettingsEnvironmentPickStore.setState({ pendingMoves: [] });
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  vi.useRealTimers();
}

function HeldHostSettingsSurface(): ReactNode {
  const actions = useSystemTabModalActions();
  useLayoutEffect(() => {
    setSystemTabModalApi({
      ...actions,
      active: null,
      isOverlayActive: (kind) => kind === "settings",
    });
    return () => setSystemTabModalApi(null);
  }, [actions]);
  const held = useOpenSettingsHost();
  const hostPage = createElement(PersonalPageFrame, {
    section: "host",
    children: createElement(HostsPage),
  });
  const localOrFrame = createElement(LocalMovePageOr, {
    section: "host",
    children: hostPage,
  });
  return createElement(
    SettingsDefaultHost,
    { value: held },
    createElement(
      SettingsDensityContext.Provider,
      { value: "compact" },
      createElement(
        SettingsSectionContext,
        { value: "host" },
        createElement(
          SettingsRetiredHostTabContext,
          { value: null },
          createElement(EnvironmentPickUpkeep),
          localOrFrame,
        ),
      ),
    ),
  );
}

/** One computer's row reads the same entry as the host list, as in the app. */
function answerDirectoryFromWorld(): void {
  const directory = teamHostBoundary.directory;
  if (directory === null) throw new Error("The harness has no host directory");
  const findById = directory.findById.bind(directory);
  vi.spyOn(directory, "findById").mockImplementation(
    (hostId) =>
      world.directory.find((entry) => entry.hostId === hostId) ??
      findById(hostId),
  );
}

export function mountOwnHostSettingsTree(): () => ReactNode {
  recordNegotiatedHostManifest(WINDOW_HOST_ID, {
    ...DEVELOPMENT_MANIFEST,
    "environment.status": { major: 1, minor: 4 },
    "environment.host.read": { major: 1, minor: 1 },
  });
  const harness = mountWindowHost({
    ...personalStatusHandler("local"),
    "environment.status": () => {
      if (failOwnStatus) {
        throw new Error("status read refused");
      }
      return environmentStatusFixture({
        principal: { kind: "personal" },
        planes: { records: "local", broker: "local", room: "local" },
        consent: null,
        setup: null,
        sharingGeneration: null,
        moveDestination: null,
      });
    },
    "environment.host.read": () => ({
      hostId: WINDOW_HOST_ID,
      environment: PERSONAL_ENVIRONMENT,
      explicit: false,
      enrolledByUserId: null,
      canUnbind: false,
      sharingGeneration: null,
    }),
    "environment.list": () => ({
      environments: [PERSONAL_ENVIRONMENT],
    }),
    "environment.host.list": () => ({
      hosts: [],
    }),
  });
  answerDirectoryFromWorld();
  return () =>
    createElement(
      harness.Wrapper,
      null,
      createElement(RunnerHostProvider, {
        runnerHost: harness.runnerHost,
        children: createElement(
          TooltipProvider,
          null,
          createElement(SettingsEnvironmentPickPersistLifecycleBridge),
          createElement(HeldHostSettingsSurface),
        ),
      }),
    );
}

export function findSettingsElement<T extends HTMLElement = HTMLElement>(
  testId: string,
): Promise<T> {
  return waitFor(() => {
    const element = screen.queryByTestId<T>(testId);
    if (element === null) throw new Error("Waiting for " + testId);
    return element;
  }, FAST_WAIT);
}

export async function showsMac(stage: string): Promise<void> {
  await waitFor(() => {
    expect(shownHostName(), stage).toBe(MAC_NAME);
  }, FAST_WAIT);
}

export function installThreeComputerAuthority() {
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

export function ownAccountItem(connectivity: "connectable" | "offline") {
  const item = listItem(WINDOW_HOST_ID, connectivity);
  return {
    ...item,
    displayName: MAC_NAME,
    status: { ...item.status, appVersion: "99.0.0" },
  };
}

export function installThreeAccountComputers(): void {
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

export function installRemoteEnvironmentClients(): void {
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

export async function waitForRemoteStatusAnswer(hostId: string): Promise<void> {
  await waitFor(
    () => expect(remoteStatusAnswerCount(hostId)).toBeGreaterThan(0),
    FAST_WAIT,
  );
}

export function syncAuthorityOptions(
  authority: SelectionAuthorityFixture,
): void {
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

export function setRegistryOffline(hostId: string): void {
  world.registry = world.registry.map((item) =>
    item.hostId === hostId
      ? { ...item, status: { ...item.status, connectivity: "offline" } }
      : item,
  );
  world.options = null;
}

export function expectOwnUpdatesOnly(): void {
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

export function expectNoRemoteHostControls(): void {
  for (const hostId of OTHER_COMPUTER_IDS) {
    expect(screen.queryByTestId(`host-auto-update-${hostId}`)).toBeNull();
  }
  expect(screen.queryByTestId("host-overview-version-picker")).toBeNull();
  expect(screen.queryByText("Install a different version")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Remove from account" }),
  ).toBeNull();
}

export function expectUnresolvedOwnDefault(): void {
  const state = useSettingsEnvironmentPickStore.getState();
  expect(state.defaultHostId).toBe(WINDOW_HOST_ID);
  expect(state.defaultHostIsOwn).toBe(true);
  expect(state.defaultPick.kind).toBe("unresolved");
  expect(state.pick).toBeNull();
}

export function expectOwnDefaultRetained(): void {
  expect(useSettingsEnvironmentPickStore.getState().defaultHostId).toBe(
    WINDOW_HOST_ID,
  );
  expect(useSettingsEnvironmentPickStore.getState().defaultHostIsOwn).toBe(
    true,
  );
}

export async function openOwnLocalUpdates() {
  const tree = mountOwnHostSettingsTree();
  installThreeAccountComputers();
  installRemoteEnvironmentClients();
  const authority = installThreeComputerAuthority();
  useSettingsEnvironmentPickStore.setState({ pick: null });
  useHostsPageStore.setState({ tab: "updates" });
  render(tree());
  await showsMac("own Local environment has opened");
  await findSettingsElement("host-overview-tab-updates");
  await waitFor(
    () =>
      expect(useSelectionAuthorityStore.getState().registeredTargetHostId).toBe(
        WINDOW_HOST_ID,
      ),
    FAST_WAIT,
  );
  return authority;
}

export function withHostScopeHarness(harness: TeamPageHarness) {
  return ({ children }: { readonly children: ReactNode }) =>
    createElement(
      harness.Wrapper,
      null,
      createElement(RunnerHostProvider, {
        runnerHost: harness.runnerHost,
        children,
      }),
    );
}
