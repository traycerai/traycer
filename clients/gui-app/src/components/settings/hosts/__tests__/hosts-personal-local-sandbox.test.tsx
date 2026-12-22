// Exercises the real HostsPage, real useHostScope, real useHostsRunningConfiguration,
// real StopSharingSession and real MoveSheet across Personal sandbox Stop
// (hosts.environment_id -> null membership refresh) and Local -> Personal rejoin.

const sandboxState = vi.hoisted(
  (): {
    summaries: import("@traycer/protocol/host/sandbox-control").SandboxSummary[];
    liveRegisteredStatuses: boolean;
    version: number;
    listeners: Set<() => void>;
    notify: () => void;
  } => {
    const listeners = new Set<() => void>();
    const state = {
      summaries:
        [] as import("@traycer/protocol/host/sandbox-control").SandboxSummary[],
      liveRegisteredStatuses: false,
      version: 0,
      listeners,
      notify() {
        state.version += 1;
        for (const listener of listeners) listener();
      },
    };
    return state;
  },
);

vi.mock("@/lib/analytics", async () =>
  (
    await import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks")
  ).analyticsModule(),
);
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
  "@/hooks/environment/use-registered-host-environment-statuses",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/environment/use-registered-host-environment-statuses")
      >();
    return {
      ...actual,
      useRegisteredHostEnvironmentStatuses: (
        hosts: ReadonlyArray<{
          readonly hostId: string;
          readonly connectable: boolean;
        }>,
      ) => {
        const live = actual.useRegisteredHostEnvironmentStatuses(
          sandboxState.liveRegisteredStatuses ? hosts : [],
        );
        return sandboxState.liveRegisteredStatuses ? live : new Map();
      },
    };
  },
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
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { useSyncExternalStore } = await import("react");
  const { hostOptionsFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const { buildHostScopeOptions } =
    await import("@/components/settings/host-scope/host-scope-model");
  const { world } =
    await import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks");
  const subscribe = (listener: () => void) => {
    sandboxState.listeners.add(listener);
    return () => {
      sandboxState.listeners.delete(listener);
    };
  };
  return {
    useHostOptions: () => {
      useSyncExternalStore(subscribe, () => sandboxState.version);
      if (world.options === null) {
        const hosts = buildHostScopeOptions({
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
          sandboxes: sandboxState.summaries,
          sandboxListFailed: false,
          nowMs: Date.now(),
        });
        world.options = hostOptionsFixture({
          hosts,
          listsFailed: world.listsFailed,
        });
      }
      return world.options;
    },
  };
});
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({
    data: { sandboxes: sandboxState.summaries },
    isError: false,
    isPending: false,
  }),
}));
vi.mock("@/hooks/host/use-host-client-for", async () =>
  (
    await import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks")
  ).hostClientForModule(),
);
vi.mock("@/hooks/host/use-host-client-for-host-id", async () => {
  const { world } =
    await import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks");
  return {
    useHostClientForHostId: (hostId: string | null) =>
      hostId === null ? null : (world.clients.get(hostId) ?? null),
  };
});
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  const { libHostModule, world } =
    await import("@/components/settings/personal/__tests__/local-pick-computer-away-mocks");
  const wiredDirectories = new WeakSet<object>();
  const wiredClients = new WeakSet<object>();
  return {
    ...libHostModule(actual),
    useHostBinding: () => {
      const binding = actual.useHostBinding();
      if (
        sandboxState.liveRegisteredStatuses &&
        binding !== null &&
        typeof binding.hostId !== "string"
      ) {
        const { directory, hostClient } = binding;
        if (!wiredDirectories.has(directory)) {
          wiredDirectories.add(directory);
          const baseFindById = directory.findById.bind(directory);
          directory.list = () => Promise.resolve(world.directory);
          directory.findById = (id: string) =>
            world.directory.find((entry) => entry.hostId === id) ??
            baseFindById(id);
        }
        if (!wiredClients.has(hostClient)) {
          wiredClients.add(hostClient);
          const baseResolve = hostClient.resolveHostById.bind(hostClient);
          const baseCreate =
            hostClient.createRequesterForHostId.bind(hostClient);
          hostClient.resolveHostById = (id: string) =>
            world.directory.find((entry) => entry.hostId === id) ??
            baseResolve(id);
          hostClient.createRequesterForHostId = (id: string | null) => {
            if (id !== null) {
              const mapped = world.clients.get(id);
              if (mapped !== undefined) return mapped;
            }
            return baseCreate(id);
          };
        }
      }
      return binding;
    },
  };
});
vi.mock("@/components/hosts/sandbox-card", () => ({
  SandboxCostsPanel: () => null,
  SandboxHeaderActions: () => null,
  SandboxHeaderCost: () => null,
  SandboxHeaderNotices: () => null,
  SandboxInstallationGroup: () => null,
  SandboxSecretsPanel: () => null,
}));
vi.mock("@/components/settings/host-scope/host-danger-zone", () => ({
  HostDangerZone: () => null,
  LocalRecoveryDangerZone: () => null,
}));

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  EnvironmentMovePlanResponseV20,
  EnvironmentMoveStageResponse,
} from "@traycer/protocol/host/environment/move-contracts";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { MoveSheet } from "@/components/settings/move-sheet";
import { MOVE_DISCLOSURE_VERSION } from "@/components/settings/move-sheet-model";
import { MoveProgressDialog } from "@/components/settings/move/move-progress-dialog";
import { SettingsPanelForSection } from "@/components/settings/settings-modal-content";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  OTHER_HOST_ID,
  OTHER_HOST_NAME,
  PERSONAL_ENV,
  RELAY_BASE_URL,
  TEAM_ID,
  TEAM_KEY,
  TEAM_PICK,
  WINDOW_HOST_ID,
  answerMembers,
  answerPersonalMembers,
  chosenInside,
  listItem,
  mountHostPage,
  recordRegionManifests,
  resetAwayFixture,
  showsHost,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import {
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { hostQueryKeys } from "@/lib/query-keys";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import {
  armSettingsOpenIntent,
  resetSettingsOpenIntentForTests,
} from "@/stores/tabs/settings-open-intent-store";
import { installListLayout } from "./hosts-list-layout";

const VIEWER_ID = "user-me";
const OWNER_SANDBOX_ID = "host-owner-sandbox";
const OWNER_SANDBOX_NAME = "Owner Sandbox";
const FOREIGN_SANDBOX_ID = "host-foreign-sandbox";
const FOREIGN_SANDBOX_NAME = "Foreign Sandbox";
const DESTROYED_SANDBOX_ID = "host-destroyed-sandbox";
const DESTROYED_SANDBOX_NAME = "Destroyed Sandbox";
const LOCAL_COMPUTER_ID = "host-local-laptop";
const LOCAL_COMPUTER_NAME = "Local Laptop";
const TEAM_HOST_ID = "host-team-box";
const TEAM_HOST_NAME = "Team Box";
const ATTEMPT_ID = "b1c2d3e4-f5a6-4b7c-8d9e-0f1a2b3c4d5e";
const ACCEPTANCE_ID = "e5f6a7b8-c9d0-4e1f-8a2b-3c4d5e6f7a8b";
const PLAN_HASH = "sandbox-rejoin-plan-hash";
const MANIFEST_HASH = "e".repeat(64);

const REJOIN_PLAN: EnvironmentMovePlanResponseV20 = {
  planHash: PLAN_HASH,
  planRevision: 1,
  hostVersion: "1.5.0",
  disclosureVersion: MOVE_DISCLOSURE_VERSION,
  rows: {
    moves: [
      {
        kind: "variable",
        key: "SANDBOX_ENV",
        os: null,
        label: "SANDBOX_ENV",
        detail: null,
      },
    ],
    staysOnThisComputer: [],
    alreadyInPersonal: [],
    differsMasked: [],
  },
  guideDiffers: false,
  personalHoldsSecrets: false,
};

const SANDBOX_MANIFEST = {
  "environment.status": { major: 1, minor: 4 },
  "environment.move.plan": { major: 2, minor: 0 },
  "environment.move.stage": { major: 1, minor: 0 },
  "environment.move.start": { major: 1, minor: 0 },
  "environment.move.stopPreview": { major: 1, minor: 3 },
  "environment.move.stop": { major: 1, minor: 3 },
  "environment.setup.retry": { major: 1, minor: 3 },
  "host.status": { major: 1, minor: 3 },
  "providers.list": { major: 1, minor: 3 },
};

let restoreListLayout: (() => void) | null = null;

function sandboxPersonalStatus(): EnvironmentStatusResponseV14 {
  return environmentStatusFixture({
    principal: { kind: "personal" },
    planes: { records: "moved", room: "moved", broker: "moved" },
    stoppedAt: null,
    move: null,
    setup: null,
  });
}

function sandboxLocalStatus(): EnvironmentStatusResponseV14 {
  return environmentStatusFixture({
    principal: null,
    planes: { records: "stopped", room: "stopped", broker: "stopped" },
    stoppedAt: 1_800_000_000_000,
    move: null,
    setup: { stage: "moving_settings", state: "awaiting_consent" },
  });
}

interface SandboxClientController {
  setStatus(next: EnvironmentStatusResponseV14): void;
  readonly stops: number[];
  readonly starts: number[];
}

function installSandboxClient(
  hostId: string,
  initialStatus: EnvironmentStatusResponseV14,
  onStopToLocal: () => void,
  onRejoinPersonal: () => void,
): SandboxClientController {
  let currentStatus = initialStatus;
  const stops: number[] = [];
  const starts: number[] = [];
  const fixture = buildEnvironmentClient({
    hostId,
    handlers: {
      "environment.status": () => currentStatus,
      "providers.list": () => ({ providers: [], native: null }),
      "environment.move.stopPreview": () => ({
        managed: [],
        needsChoice: [],
        personalProfiles: [],
      }),
      "environment.move.stop": () => {
        stops.push(1);
        currentStatus = sandboxLocalStatus();
        onStopToLocal();
        return { outcome: "stopped" };
      },
      "environment.move.plan": () => REJOIN_PLAN,
      "environment.move.stage": (request) =>
        ({
          evidence: {
            attemptId: ATTEMPT_ID,
            planHash: REJOIN_PLAN.planHash,
            planRevision: REJOIN_PLAN.planRevision,
            hostVersion: REJOIN_PLAN.hostVersion,
            itemCount: REJOIN_PLAN.rows.moves.length,
            keyChoices: request.keyChoices,
            sourceHostId: hostId,
            sharingGeneration: 2,
            targetKind: "personal",
            environmentId: PERSONAL_ENV,
            disclosureVersion: REJOIN_PLAN.disclosureVersion,
          },
          authorization: { manifestHash: MANIFEST_HASH },
        }) satisfies EnvironmentMoveStageResponse,
      "environment.move.start": () => {
        starts.push(1);
        currentStatus = sandboxPersonalStatus();
        onRejoinPersonal();
        return {
          state: "running",
          attemptId: ATTEMPT_ID,
          acceptanceId: ACCEPTANCE_ID,
        };
      },
    },
  });
  world.clients.set(hostId, fixture.client);
  recordNegotiatedHostManifest(hostId, SANDBOX_MANIFEST);
  return {
    setStatus(next) {
      currentStatus = next;
    },
    stops,
    starts,
  };
}

function registerSandboxInWorld(input: {
  readonly hostId: string;
  readonly displayName: string;
  readonly ownerId: string;
}): void {
  const item = {
    ...sandboxHostListItemFixture(input.hostId, "awake", false),
    displayName: input.displayName,
    owner: { kind: "user" as const, id: input.ownerId, name: input.ownerId },
    status: {
      ...sandboxHostListItemFixture(input.hostId, "awake", false).status,
      connectivity: "connectable" as const,
    },
  };
  const summary = sandboxSummaryFixture({
    id: `sbx-${input.hostId}`,
    hostId: input.hostId,
    displayName: input.displayName,
    kind: "agent",
    state: "awake",
  });
  world.registry = [...world.registry, item];
  world.directory = [
    ...world.directory,
    hostListItemToDirectoryEntry(item, RELAY_BASE_URL),
  ];
  sandboxState.summaries = [...sandboxState.summaries, summary];
  world.options = null;
}

function installMoveCloudRoutes(
  harness: TeamPageHarness,
  hostId: string,
): void {
  harness.cloudResponses.set("GET /api/v3/environments/me", () => ({
    status: 200,
    text: JSON.stringify({ environmentId: PERSONAL_ENV }),
  }));
  harness.cloudResponses.set(
    `POST /api/v3/hosts/${hostId}/move-acceptances`,
    () => ({
      status: 201,
      text: JSON.stringify({ acceptanceId: ACCEPTANCE_ID }),
    }),
  );
  harness.cloudResponses.set(
    `GET /api/v3/environments/${PERSONAL_ENV}/profile-records`,
    () => ({ status: 404, text: "{}" }),
  );
  harness.cloudResponses.set(
    `GET /api/v3/environments/${PERSONAL_ENV}/items`,
    () => ({ status: 200, text: JSON.stringify({ items: [] }) }),
  );
  harness.cloudResponses.set(
    `GET /api/v3/environments/${PERSONAL_ENV}/secrets`,
    () => ({
      status: 200,
      text: JSON.stringify({ secrets: [], removed: [] }),
    }),
  );
}

function installComputerClient(
  hostId: string,
  status: EnvironmentStatusResponseV14,
  teamBinding: {
    readonly environmentId: string;
    readonly label: string;
  } | null,
): void {
  const fixture = buildEnvironmentClient({
    hostId,
    handlers: {
      "environment.status": () => status,
      "providers.list": () => ({ providers: [], native: null }),
      ...(teamBinding === null
        ? {}
        : {
            "environment.host.read": () => ({
              hostId,
              explicit: true,
              sharingGeneration: 1,
              environment: {
                environmentId: teamBinding.environmentId,
                ownerKind: "organization" as const,
                ownerId: `owner-${teamBinding.environmentId}`,
                roomId: `room-${teamBinding.environmentId}`,
                label: teamBinding.label,
              },
              enrolledByUserId: VIEWER_ID,
              canUnbind: false,
            }),
          }),
    },
  });
  world.clients.set(hostId, fixture.client);
  recordNegotiatedHostManifest(hostId, {
    ...SANDBOX_MANIFEST,
    "environment.host.read": { major: 1, minor: 1 },
  });
}

beforeEach(() => {
  restoreListLayout = installListLayout();
  sandboxState.summaries = [];
  sandboxState.liveRegisteredStatuses = false;
  useHostsPageStore.getState().reset();
  useMoveSheetStore.setState({ target: null });
  useMoveProgressDialogStore.setState({ target: null });
  resetSettingsOpenIntentForTests();
});

afterEach(() => {
  restoreListLayout?.();
  restoreListLayout = null;
  sandboxState.summaries = [];
  sandboxState.liveRegisteredStatuses = false;
  useHostsPageStore.getState().reset();
  useMoveSheetStore.setState({ target: null });
  useMoveProgressDialogStore.setState({ target: null });
  resetSettingsOpenIntentForTests();
  resetAwayFixture();
});

describe("Personal HostsPage and unmocked useHostScope with owner Local sandbox", () => {
  it("retains a pinned owner sandbox across Stop (hosts.environment_id -> null) and rejoin without vanishing", async () => {
    recordRegionManifests();
    const otherComputer = {
      ...listItem(OTHER_HOST_ID, "connectable"),
      displayName: OTHER_HOST_NAME,
    };
    world.registry = [listItem(WINDOW_HOST_ID, "connectable"), otherComputer];
    world.directory = [
      hostListItemToDirectoryEntry(world.registry[0], RELAY_BASE_URL),
      hostListItemToDirectoryEntry(otherComputer, RELAY_BASE_URL),
    ];
    world.activeHostId = WINDOW_HOST_ID;
    registerSandboxInWorld({
      hostId: OWNER_SANDBOX_ID,
      displayName: OWNER_SANDBOX_NAME,
      ownerId: VIEWER_ID,
    });

    answerPersonalMembers(OTHER_HOST_ID, OWNER_SANDBOX_ID);
    const controller = installSandboxClient(
      OWNER_SANDBOX_ID,
      sandboxPersonalStatus(),
      () => {
        // Authn Stop sets hosts.environment_id = null, dropping the sandbox from Personal's host list.
        answerPersonalMembers(OTHER_HOST_ID);
      },
      () => {
        answerPersonalMembers(OTHER_HOST_ID, OWNER_SANDBOX_ID);
      },
    );

    useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK);
    useSettingsHostScopeStore.setState({
      hostByEnvironment: {
        personal: { hostId: OWNER_SANDBOX_ID, name: OWNER_SANDBOX_NAME },
      },
    });
    useHostsPageStore.getState().selectListSegment("sandboxes");

    const { harness } = mountHostPage(false);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: VIEWER_ID, username: "user" },
      shareableTeams: [],
    });
    installMoveCloudRoutes(harness, OWNER_SANDBOX_ID);

    render(
      <harness.Wrapper>
        <RunnerHostProvider runnerHost={harness.runnerHost}>
          <TooltipProvider>
            <SettingsPanelForSection section="host" />
            <MoveSheet />
            <MoveProgressDialog />
          </TooltipProvider>
        </RunnerHostProvider>
      </harness.Wrapper>,
    );

    await showsHost(OWNER_SANDBOX_NAME);
    expect(await screen.findByTestId("overview-stop-sharing")).toBeTruthy();
    expect(screen.getByTestId("host-settings-link-providers")).toBeTruthy();
    expect(
      screen.getByTestId(`hosts-list-row-${OWNER_SANDBOX_ID}`),
    ).toBeTruthy();

    // Confirm Stop through the real StopSharingSession; its onSettled refreshes environment.host.list.
    fireEvent.click(screen.getByTestId("overview-stop-sharing"));
    const stopConfirm = await screen.findByTestId("stop-sharing-confirm");
    await waitFor(() => {
      expect(stopConfirm.hasAttribute("disabled")).toBe(false);
    });
    fireEvent.click(stopConfirm);

    await waitFor(() => {
      expect(controller.stops).toHaveLength(1);
    });
    expect(
      await screen.findByTestId("host-environment-move-personal"),
    ).toBeTruthy();
    expect(screen.queryByTestId("host-scope-vanished")).toBeNull();
    await showsHost(OWNER_SANDBOX_NAME);
    expect(
      screen.getByTestId(`hosts-list-row-${OWNER_SANDBOX_ID}`),
    ).toBeTruthy();
    expect(
      screen
        .getByTestId(`hosts-list-row-${OWNER_SANDBOX_ID}`)
        .getAttribute("aria-current"),
    ).toBe("true");
    expect(screen.getByTestId("host-settings-source").textContent).toContain(
      `Local · settings stay on ${OWNER_SANDBOX_NAME}`,
    );
    // Personal host-override links disappear while hosts.environment_id is null.
    await waitFor(() => {
      expect(screen.queryByTestId("host-settings-link-providers")).toBeNull();
    });
    expect(chosenInside()).toEqual({
      personal: { hostId: OWNER_SANDBOX_ID, name: OWNER_SANDBOX_NAME },
    });

    // Rejoin Personal through the real MoveSheet and refresh membership back onto Personal.
    fireEvent.click(screen.getByTestId("host-environment-move-personal"));
    const acceptButton = await screen.findByTestId("move-sheet-accept");
    await waitFor(() => {
      expect(acceptButton.hasAttribute("disabled")).toBe(false);
    });
    fireEvent.click(acceptButton);

    await waitFor(() => {
      expect(controller.starts).toHaveLength(1);
    });
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (query) =>
          hostQueryKeys.matchesMethodOnAnyHost(
            query.queryKey,
            "environment.host.list",
          ) ||
          hostQueryKeys.matchesMethodOnAnyHost(
            query.queryKey,
            "environment.status",
          ),
      });
    });
    act(() => {
      useMoveProgressDialogStore.getState().closeDialog();
    });

    expect(await screen.findByTestId("overview-stop-sharing")).toBeTruthy();
    expect(
      await screen.findByTestId("host-settings-link-providers"),
    ).toBeTruthy();
    expect(screen.queryByTestId("host-scope-vanished")).toBeNull();
  });

  it("lists and selects an unpinned owner Local sandbox while excluding non-owner sandboxes and vanishing when removed", async () => {
    recordRegionManifests();
    const otherComputer = {
      ...listItem(OTHER_HOST_ID, "connectable"),
      displayName: OTHER_HOST_NAME,
    };
    world.registry = [listItem(WINDOW_HOST_ID, "connectable"), otherComputer];
    world.directory = [
      hostListItemToDirectoryEntry(world.registry[0], RELAY_BASE_URL),
      hostListItemToDirectoryEntry(otherComputer, RELAY_BASE_URL),
    ];
    world.activeHostId = WINDOW_HOST_ID;

    registerSandboxInWorld({
      hostId: OWNER_SANDBOX_ID,
      displayName: OWNER_SANDBOX_NAME,
      ownerId: VIEWER_ID,
    });
    registerSandboxInWorld({
      hostId: FOREIGN_SANDBOX_ID,
      displayName: FOREIGN_SANDBOX_NAME,
      ownerId: "another-user",
    });

    installSandboxClient(
      OWNER_SANDBOX_ID,
      sandboxLocalStatus(),
      () => undefined,
      () => undefined,
    );
    installSandboxClient(
      FOREIGN_SANDBOX_ID,
      sandboxLocalStatus(),
      () => undefined,
      () => undefined,
    );

    // Neither sandbox is in Personal's environment.host.list (both have hosts.environment_id = null).
    answerPersonalMembers(OTHER_HOST_ID);
    useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK);
    useSettingsHostScopeStore.setState({ hostByEnvironment: {} });
    useHostsPageStore.getState().selectListSegment("sandboxes");

    const { tree } = mountHostPage(false);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: VIEWER_ID, username: "user" },
      shareableTeams: [],
    });
    render(tree());

    const ownerRow = await screen.findByTestId(
      `hosts-list-row-${OWNER_SANDBOX_ID}`,
    );
    expect(ownerRow).toBeTruthy();
    expect(
      screen.queryByTestId(`hosts-list-row-${FOREIGN_SANDBOX_ID}`),
    ).toBeNull();

    // Selecting the unpinned owner Local sandbox pins it through unmocked useHostScope.setHostId.
    fireEvent.click(ownerRow);
    await showsHost(OWNER_SANDBOX_NAME);
    expect(
      await screen.findByTestId("host-environment-move-personal"),
    ).toBeTruthy();
    expect(chosenInside()).toEqual({
      personal: { hostId: OWNER_SANDBOX_ID, name: OWNER_SANDBOX_NAME },
    });

    // Once the sandbox is destroyed, it is excluded from Personal scope and vanishedSelection fires.
    act(() => {
      world.registry = world.registry.map((item) =>
        item.hostId === OWNER_SANDBOX_ID
          ? { ...item, sandboxState: "destroyed" as const }
          : item,
      );
      world.directory = world.registry.map((item) =>
        hostListItemToDirectoryEntry(item, RELAY_BASE_URL),
      );
      sandboxState.summaries = sandboxState.summaries.map((summary) =>
        summary.hostId === OWNER_SANDBOX_ID
          ? { ...summary, state: "destroyed" as const }
          : summary,
      );
      world.options = null;
      sandboxState.notify();
    });

    expect(await screen.findByTestId("host-scope-vanished")).toBeTruthy();
  });

  it("settles a deep-link entry for an awake stopped owner sandbox onto Personal Local and rejoins without mistaking Local computers for Personal", async () => {
    recordRegionManifests();
    sandboxState.liveRegisteredStatuses = true;
    const otherComputer = {
      ...listItem(OTHER_HOST_ID, "connectable"),
      displayName: OTHER_HOST_NAME,
    };
    const localComputer = {
      ...listItem(LOCAL_COMPUTER_ID, "connectable"),
      displayName: LOCAL_COMPUTER_NAME,
    };
    world.registry = [
      listItem(WINDOW_HOST_ID, "connectable"),
      otherComputer,
      localComputer,
    ];
    world.directory = world.registry.map((item) =>
      hostListItemToDirectoryEntry(item, RELAY_BASE_URL),
    );
    world.activeHostId = WINDOW_HOST_ID;

    registerSandboxInWorld({
      hostId: OWNER_SANDBOX_ID,
      displayName: OWNER_SANDBOX_NAME,
      ownerId: VIEWER_ID,
    });

    installComputerClient(OTHER_HOST_ID, sandboxPersonalStatus(), null);
    installComputerClient(
      LOCAL_COMPUTER_ID,
      environmentStatusFixture({
        principal: null,
        planes: { records: "local", room: "local", broker: "local" },
        stoppedAt: null,
        move: null,
        setup: null,
      }),
      null,
    );
    const controller = installSandboxClient(
      OWNER_SANDBOX_ID,
      sandboxLocalStatus(),
      () => undefined,
      () => {
        answerPersonalMembers(OTHER_HOST_ID, OWNER_SANDBOX_ID);
      },
    );

    // Stopped owner sandbox has hosts.environment_id = null, so Personal's host list omits it.
    answerPersonalMembers(OTHER_HOST_ID);
    useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK);
    useSettingsHostScopeStore.setState({
      hostByEnvironment: {
        personal: { hostId: OTHER_HOST_ID, name: OTHER_HOST_NAME },
      },
    });

    const { harness } = mountHostPage(false);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: VIEWER_ID, username: "user" },
      shareableTeams: [],
    });
    installMoveCloudRoutes(harness, OWNER_SANDBOX_ID);

    render(
      <harness.Wrapper>
        <RunnerHostProvider runnerHost={harness.runnerHost}>
          <TooltipProvider>
            <SettingsPanelForSection section="host" />
            <MoveSheet />
            <MoveProgressDialog />
          </TooltipProvider>
        </RunnerHostProvider>
      </harness.Wrapper>,
    );

    await showsHost(OTHER_HOST_NAME);

    // Control: an ordinary Local computer deep link settles onto its Local pick, never Personal.
    act(() => {
      useSettingsHostScopeStore.getState().requestHost(LOCAL_COMPUTER_ID);
    });
    await waitFor(() => {
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: LOCAL_COMPUTER_ID,
      hostName: LOCAL_COMPUTER_NAME,
    });
    await showsHost(LOCAL_COMPUTER_NAME);

    // Real open-intent deep link to the awake stopped owner sandbox leaves pending, reaches Local, and rejoins.
    act(() => {
      armSettingsOpenIntent({
        section: "host",
        tab: "overview",
        draft: null,
        hostId: OWNER_SANDBOX_ID,
        resetToGeneral: false,
      });
    });
    await waitFor(() => {
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(chosenInside()).toMatchObject({
      personal: { hostId: OWNER_SANDBOX_ID, name: OWNER_SANDBOX_NAME },
    });
    await showsHost(OWNER_SANDBOX_NAME);
    expect(
      await screen.findByTestId("host-environment-move-personal"),
    ).toBeTruthy();
    expect(screen.getByTestId("host-settings-source").textContent).toContain(
      `Local · settings stay on ${OWNER_SANDBOX_NAME}`,
    );
    expect(screen.queryByTestId("host-settings-link-providers")).toBeNull();
    expect(screen.queryByTestId("host-scope-vanished")).toBeNull();

    fireEvent.click(screen.getByTestId("host-environment-move-personal"));
    const acceptButton = await screen.findByTestId("move-sheet-accept");
    await waitFor(() => {
      expect(acceptButton.hasAttribute("disabled")).toBe(false);
    });
    fireEvent.click(acceptButton);

    await waitFor(() => {
      expect(controller.starts).toHaveLength(1);
    });
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (query) =>
          hostQueryKeys.matchesMethodOnAnyHost(
            query.queryKey,
            "environment.host.list",
          ) ||
          hostQueryKeys.matchesMethodOnAnyHost(
            query.queryKey,
            "environment.status",
          ),
      });
    });
    act(() => {
      useMoveProgressDialogStore.getState().closeDialog();
    });

    expect(await screen.findByTestId("overview-stop-sharing")).toBeTruthy();
    expect(
      await screen.findByTestId("host-settings-link-providers"),
    ).toBeTruthy();
  });

  it("abandons requestHost for non-owner stopped sandboxes and stale targets while preserving ordinary explicit team and Personal controls", async () => {
    recordRegionManifests();
    sandboxState.liveRegisteredStatuses = true;
    const otherComputer = {
      ...listItem(OTHER_HOST_ID, "connectable"),
      displayName: OTHER_HOST_NAME,
    };
    const teamComputer = {
      ...listItem(TEAM_HOST_ID, "connectable"),
      displayName: TEAM_HOST_NAME,
    };
    world.registry = [
      listItem(WINDOW_HOST_ID, "connectable"),
      otherComputer,
      teamComputer,
    ];
    world.directory = world.registry.map((item) =>
      hostListItemToDirectoryEntry(item, RELAY_BASE_URL),
    );
    world.activeHostId = WINDOW_HOST_ID;

    registerSandboxInWorld({
      hostId: FOREIGN_SANDBOX_ID,
      displayName: FOREIGN_SANDBOX_NAME,
      ownerId: "another-user",
    });
    registerSandboxInWorld({
      hostId: DESTROYED_SANDBOX_ID,
      displayName: DESTROYED_SANDBOX_NAME,
      ownerId: VIEWER_ID,
    });
    world.registry = world.registry.map((item) =>
      item.hostId === DESTROYED_SANDBOX_ID
        ? { ...item, sandboxState: "destroyed" as const }
        : item,
    );
    world.directory = world.registry.map((item) =>
      hostListItemToDirectoryEntry(item, RELAY_BASE_URL),
    );
    sandboxState.summaries = sandboxState.summaries.map((summary) =>
      summary.hostId === DESTROYED_SANDBOX_ID
        ? { ...summary, state: "destroyed" as const }
        : summary,
    );
    world.options = null;

    installComputerClient(OTHER_HOST_ID, sandboxPersonalStatus(), null);
    installComputerClient(
      TEAM_HOST_ID,
      environmentStatusFixture({
        principal: { kind: "team", teamName: "Team T" },
        planes: { records: "local", room: "local", broker: "local" },
        stoppedAt: null,
        move: null,
        setup: null,
      }),
      { environmentId: TEAM_ID, label: "Team T" },
    );
    installSandboxClient(
      FOREIGN_SANDBOX_ID,
      sandboxLocalStatus(),
      () => undefined,
      () => undefined,
    );
    installSandboxClient(
      DESTROYED_SANDBOX_ID,
      sandboxLocalStatus(),
      () => undefined,
      () => undefined,
    );

    answerPersonalMembers(OTHER_HOST_ID);
    answerMembers(TEAM_HOST_ID);
    useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK);
    useSettingsHostScopeStore.setState({
      hostByEnvironment: {
        personal: { hostId: OTHER_HOST_ID, name: OTHER_HOST_NAME },
      },
    });
    useHostsPageStore.getState().selectListSegment("sandboxes");

    const { tree } = mountHostPage(false);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: VIEWER_ID, username: "user" },
      shareableTeams: [],
    });
    render(tree());

    await showsHost(OTHER_HOST_NAME);

    // Non-owner awake stopped sandbox answers own_settings and is abandoned without granting access.
    act(() => {
      useSettingsHostScopeStore.getState().requestHost(FOREIGN_SANDBOX_ID);
    });
    await waitFor(() => {
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(chosenInside()).toEqual({
      personal: { hostId: OTHER_HOST_ID, name: OTHER_HOST_NAME },
    });
    await showsHost(OTHER_HOST_NAME);
    expect(
      screen.queryByTestId(`hosts-list-row-${FOREIGN_SANDBOX_ID}`),
    ).toBeNull();

    // Stale targets (destroyed owner sandbox and unlisted ID) abandon cleanly without hanging.
    for (const staleHostId of [DESTROYED_SANDBOX_ID, "missing-sandbox-id"]) {
      act(() => {
        useSettingsHostScopeStore.getState().requestHost(staleHostId);
      });
      await waitFor(() => {
        expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
      });
      expect(chosenInside()).toEqual({
        personal: { hostId: OTHER_HOST_ID, name: OTHER_HOST_NAME },
      });
      await showsHost(OTHER_HOST_NAME);
    }

    // Ordinary explicit team binding still settles onto its team configuration.
    act(() => {
      useSettingsHostScopeStore.getState().requestHost(TEAM_HOST_ID);
    });
    await waitFor(() => {
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(TEAM_PICK);
    expect(chosenInside()[TEAM_KEY]).toEqual({
      hostId: TEAM_HOST_ID,
      name: TEAM_HOST_NAME,
    });
    await showsHost(TEAM_HOST_NAME);
  });
});
