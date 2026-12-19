// Settings follows a computer whose move committed: the Environment pick and
// the Hosts page name it at its destination, for a team → team, team →
// Personal and team → Local move, at the move and on a fresh load. A window
// still on the team the computer left (a pick saved before the follow) shows
// that team's own page: nothing on it reads the computer as removed from the
// account or leads back to it. A lost reply keeps the source pick until
// the host confirms the destination, including across close and reload.
// Through the real Settings shell
// (`SettingsModalContent`, which holds the computer that serves the app as
// the page's host), with the REAL scope hooks, pick store, open intent and
// the window's saved record. The host lists' inputs and host clients are
// stood in as local-pick-computer-away.test.tsx stands them in, except that
// each computer's status is read for real: Personal and Local place the
// window's computer by it, and the Mac's status and binding answer where it
// is. The router stays on the open Settings modal.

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
vi.mock("@/components/layout/sidebar-artwork", () => ({
  SidebarArtwork: () => null,
}));
vi.mock("@/components/settings/settings-search-box", () => ({
  SettingsSearch: () => null,
}));
vi.mock("@/components/settings/skill-store/skills-sidebar-count", () => ({
  SkillsSidebarCount: () => null,
}));
vi.mock("@/components/settings/host-scope/add-host-dialog", () => ({
  AddHostDialog: () => null,
}));
vi.mock("@/components/onboarding/getting-started-checklist", () => ({
  useGettingStartedGuideIsComplete: () => true,
}));
vi.mock("@/providers/keybinding-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/providers/keybinding-context")>()),
  useSettingsLeaderModifierForIndex: () => null,
}));

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { useLayoutEffect, type ReactNode } from "react";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { useHostsRunningConfiguration } from "@/components/settings/environment/use-hosts-running-configuration";
import { CONFIGURATION_HOSTS_HIDDEN_NOTICE } from "@/components/settings/host-scope/configuration-hosts-hidden-copy";
import { OnePlanMoveDialog } from "@/components/settings/move/one-plan/one-plan-move-dialog";
import {
  buildServerMovePlanResponse,
  makeEffectiveSnapshot,
  makeCloudSnapshot,
  TEST_TEAM_A_ID,
  TEST_TEAM_B_ID,
} from "@/components/settings/move/one-plan/__tests__/one-plan-move-test-fixtures";
import { MoveProgressDialog } from "@/components/settings/move/move-progress-dialog";
import { followMovedComputer } from "@/components/settings/move/one-plan/follow-moved-computer";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  AWAY_HOST_ID,
  deferred,
  DEVELOPMENT_MANIFEST,
  mountWindowHost,
  type Deferred,
  OTHER_HOST_ID,
  OTHER_TEAM_ID,
  PERSONAL_ENV,
  PERSONAL_ENVIRONMENT,
  personalStatusHandler,
  recordNameOf,
  recordRegionManifests,
  resetAwayFixture,
  savedHost,
  setAccountComputers,
  shownHostName,
  TEAM_ID,
  TEAM_PICK,
  watchPage,
  WINDOW_HOST_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import { SettingsModalContent } from "@/components/settings/settings-modal-content";
import { TooltipProvider } from "@/components/ui/tooltip";
import { browserTabId } from "@/lib/browser-tab-identity";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { SettingsEnvironmentPickPersistLifecycleBridge } from "@/providers/settings-environment-pick-persist-lifecycle-bridge";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import {
  useOnePlanMoveStore,
  type MoveDestination,
} from "@/stores/settings/one-plan-move-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import {
  setSystemTabModalApi,
  setSystemModalsAvailable,
} from "@/stores/tabs/system-tab-modal-bridge";
import {
  armSettingsOpenIntent,
  resetSettingsOpenIntentForTests,
} from "@/stores/tabs/settings-open-intent-store";
import { installListLayout } from "./hosts-list-layout";

/** The window's own computer, the one that moves. */
const MAC_NAME = mockLocalHostEntry.label;
const ACCEPTANCE = "11111111-1111-4111-8111-111111111111";

/** What each configuration's `environment.host.list` names. */
const members = new Map<string, readonly string[]>();

/** Where the Mac is, as its own status and binding answer. */
type MacPlace =
  | {
      readonly kind: "team";
      readonly environmentId: string;
      readonly label: string;
    }
  | { readonly kind: "personal" }
  | { readonly kind: "local" };

const ON_TEAM_T: MacPlace = {
  kind: "team",
  environmentId: TEAM_ID,
  label: "Team T",
};
let macPlace: MacPlace = ON_TEAM_T;

/**
 * Set while the Mac restarts for the move: its own reads (its status and its
 * binding) answer once it is back; the cloud's host lists answer meanwhile.
 */
let macRestart: Deferred | null = null;
let failMacStatus: () => boolean = () => false;
let failPersonalHostList: () => boolean = () => false;

let restoreListLayout: (() => void) | null = null;

beforeEach(() => {
  restoreListLayout = installListLayout();
  setSystemModalsAvailable(true);
});

function SettingsShell(): ReactNode {
  const actions = useSystemTabModalActions();
  useLayoutEffect(() => {
    setSystemTabModalApi({
      ...actions,
      active: null,
      isOverlayActive: (kind) => kind === "settings",
    });
    return () => setSystemTabModalApi(null);
  }, [actions]);
  return <SettingsModalContent section="host" />;
}

afterEach(() => {
  setPhoneLayoutOnly(false);
  setSystemModalsAvailable(false);
  resetSettingsOpenIntentForTests();
  useHostsPageStore.getState().reset();
  useMoveProgressDialogStore.getState().closeDialog();
  restoreListLayout?.();
  restoreListLayout = null;
  resetAwayFixture();
  useOnePlanMoveStore.getState().close();
  useOnePlanMoveStore.setState({
    keptLocalByAccount: {},
    keptLocalHostIds: new Set(),
  });
  useSettingsEnvironmentPickStore.setState({ pendingMoves: [] });
  members.clear();
  macPlace = ON_TEAM_T;
  macRestart?.resolve();
  macRestart = null;
  failMacStatus = () => false;
  failPersonalHostList = () => false;
});

function teamOwnerId(environmentId: string): string {
  if (environmentId === "env-team-v") {
    return "44444444-4444-4444-8444-444444444444";
  }
  return environmentId === TEAM_ID ? TEST_TEAM_A_ID : TEST_TEAM_B_ID;
}

function teamRow(environmentId: string, label: string) {
  return {
    ...PERSONAL_ENVIRONMENT,
    environmentId,
    label,
    ownerKind: "organization" as const,
    ownerId: teamOwnerId(environmentId),
    roomId: `room-${environmentId}`,
    effectiveRole: "editor" as const,
    kind: "team" as const,
    providerHandle: `handle-${environmentId}`,
  };
}

/** The Mac's `environment.status`: its own settings when Local. */
function macStatus(sharingGeneration: number | null) {
  const planes = macPlace.kind === "local" ? "local" : "moved";
  return environmentStatusFixture({
    principal:
      macPlace.kind === "team"
        ? { kind: "team", teamName: macPlace.label }
        : { kind: "personal" },
    planes: { records: planes, broker: planes, room: planes },
    consent: planes === "moved" ? { acceptedAt: 1, planHash: "plan-1" } : null,
    setup: null,
    sharingGeneration,
    moveDestination: null,
  });
}

/** The Mac's `environment.host.read`: its team, or Personal. */
function macBinding() {
  return {
    hostId: WINDOW_HOST_ID,
    environment:
      macPlace.kind === "team"
        ? teamRow(macPlace.environmentId, macPlace.label)
        : PERSONAL_ENVIRONMENT,
    explicit: macPlace.kind === "team",
    enrolledByUserId: null,
    canUnbind: false,
    sharingGeneration: null,
  };
}

/** The Mac's own reads that name where it is. */
const MAC_PLACE_READS = [
  "environment.status",
  "environment.host.read",
] as const;

/** A rendered Personal list can precede this Mac's first status after reload. */
function PersonalListProbe(): ReactNode {
  const membership = useHostsRunningConfiguration({ kind: "personal" }, true);
  return membership.state === "ready" &&
    membership.thisComputerUnread &&
    membership.hosts.some((host) => host.hostId === OTHER_HOST_ID) ? (
    <span data-testid="personal-list-before-mac-status" />
  ) : null;
}

type ReviewRoute = "personal_to_team" | "team_to_team" | "team_to_personal";

/**
 * The account's computers (the Mac, which serves the app, and D) and its
 * configurations: Team T runs the Mac, Team U and Personal run D.
 */
function mountShell(generation: (() => number) | undefined): {
  readonly reviewMove: (route: ReviewRoute) => void;
  readonly holdReturningBinding: () => {
    requested: () => boolean;
    release: () => void;
  };
  readonly refresh: () => Promise<void>;
  readonly installVerdict: (read: (url: URL) => unknown) => void;
  readonly retryVerdict: () => Promise<void>;
  readonly holdBinding: () => Deferred;
  readonly freshCache: () => void;
  readonly tree: () => ReactNode;
} {
  recordRegionManifests();
  // The Mac also answers its own binding, which places it for Settings.
  recordNegotiatedHostManifest(WINDOW_HOST_ID, {
    ...DEVELOPMENT_MANIFEST,
    ...Object.fromEntries(
      [
        "config.browser.get",
        "config.browser.set",
        "environment.setup.get",
        "environment.setup.put",
        "environment.setup.attempts",
        "environment.setup.retry",
      ].map((method) => [method, { major: 1, minor: 3 }]),
    ),
    "host.effectiveSettings.read": { major: 1, minor: 0 },
    "environment.move.execute": { major: 1, minor: 0 },
    // The progress dialog needs the sharing generation added in 1.4.
    "environment.status": { major: 1, minor: 4 },
    "environment.host.read": { major: 1, minor: 1 },
  });
  setAccountComputers({ awayListed: false, awayConnectivity: "connectable" });
  world.registry = world.registry.map((item) =>
    item.hostId === WINDOW_HOST_ID ? { ...item, displayName: MAC_NAME } : item,
  );
  // The Mac serves the app: the computer Settings holds as its page's host.
  mountTestSelectionAuthority({
    hosts: [
      {
        hostId: WINDOW_HOST_ID,
        kind: "local",
        teamOwned: false,
        route: "relay",
      },
    ],
    localHostId: WINDOW_HOST_ID,
    readyComputers: [WINDOW_HOST_ID],
    pool: "disabled",
  });
  members.set(TEAM_ID, [WINDOW_HOST_ID]);
  members.set(OTHER_TEAM_ID, [OTHER_HOST_ID]);
  members.set(PERSONAL_ENV, [OTHER_HOST_ID]);
  let returningBinding: Deferred | null = null;
  let returningReads = 0;
  let review: ReviewRoute = "personal_to_team";
  let stale = false;
  const snapshot = () =>
    makeEffectiveSnapshot({
      hostId: WINDOW_HOST_ID,
      hostOs: "macos",
      bindingKind: review === "personal_to_team" ? "personal" : "team",
      environmentId: review === "personal_to_team" ? PERSONAL_ENV : TEAM_ID,
      teamId: review === "personal_to_team" ? null : TEST_TEAM_A_ID,
      detectedPathVersions: {},
      declarative: { variables: { SOURCE: stale ? "first" : "current" } },
    });
  const harness = mountWindowHost({
    "host.effectiveSettings.read": snapshot,
    "environment.move.execute": () => {
      if (stale) {
        stale = false;
        return { outcome: "plan_stale", newEnvironmentId: null };
      }
      // The host restarts at the commit. Its directory and the account's
      // old lists can remain visible through the refresh that follows.
      macRestart = deferred();
      if (review === "team_to_personal") {
        members.set(PERSONAL_ENV, [WINDOW_HOST_ID, OTHER_HOST_ID]);
        return {
          outcome: "conflict",
          reason: "owed",
          newEnvironmentId: null,
          newSharingGeneration: 3,
        };
      }
      members.set(OTHER_TEAM_ID, [WINDOW_HOST_ID]);
      return {
        outcome: "completed",
        newEnvironmentId: OTHER_TEAM_ID,
        newSharingGeneration: 3,
        profileResults: [],
      };
    },
    ...personalStatusHandler("moved"),
    "environment.status": async () => {
      await macRestart?.promise;
      if (failMacStatus()) {
        throw new Error("status read refused");
      }
      return macStatus(generation?.() ?? null);
    },
    "environment.host.read": async () => {
      const later = returningBinding;
      await macRestart?.promise;
      if (later !== null) returningReads += 1;
      await returningBinding?.promise;
      return macBinding();
    },
    "environment.list": () => ({
      environments: [
        PERSONAL_ENVIRONMENT,
        teamRow(TEAM_ID, "Team T"),
        teamRow(OTHER_TEAM_ID, "Team U"),
        teamRow("env-team-v", "Team V"),
      ],
    }),
    "environment.host.list": (params) => {
      if (params.environmentId === PERSONAL_ENV && failPersonalHostList()) {
        throw new Error("personal host list unavailable");
      }
      return {
        hosts: (members.get(params.environmentId) ?? []).map((hostId) => ({
          ...reachableHost,
          hostId,
          hostLabel: hostId,
        })),
      };
    },
  });
  return {
    retryVerdict: () =>
      harness.queryClient.refetchQueries({
        predicate: (query) => query.queryKey.includes(ACCEPTANCE),
      }),
    holdReturningBinding: () => {
      const hold = deferred();
      returningBinding = hold;
      onTestFinished(hold.resolve);
      return { requested: () => returningReads > 0, release: hold.resolve };
    },
    reviewMove: (route) => {
      review = route;
      // The owner and membership can change before the host returns its
      // next binding. Keep that cached source through the keyed page remount.
      harness.queryClient.setDefaultOptions({
        ...harness.queryClient.getDefaultOptions(),
        queries: {
          ...harness.queryClient.getDefaultOptions().queries,
          gcTime: 60_000,
        },
      });
      harness.auth.currentAuthEra = () => ({
        identity: "user-me",
        credentialGeneration: 1,
      });
      harness.auth.readHostOwnership = (hostId) =>
        Promise.resolve({
          kind: "ok",
          host: {
            hostId,
            kind: "personal",
            sharingGeneration: null,
            environmentId: null,
            owner:
              macRestart !== null && route !== "team_to_personal"
                ? { kind: "team", id: TEST_TEAM_B_ID, name: "Team U" }
                : { kind: "user", id: "user-me" },
          },
        });
      stale = route === "personal_to_team";
      const cloud = harness.auth.environmentCloud();
      harness.auth.environmentCloud = () => ({
        ...cloud,
        transport: async (request) => {
          const path = new URL(request.url).pathname;
          if (
            path.endsWith("/move-plan") ||
            path.endsWith("/move-acceptances")
          ) {
            const source = snapshot();
            const { response } = buildServerMovePlanResponse({
              planIndex: 1,
              hostId: WINDOW_HOST_ID,
              hostName: MAC_NAME,
              sourceHostOs: "macos",
              direction: route,
              sourceEnvironmentId: source.environmentId,
              sourceEnvironmentLabel:
                route === "personal_to_team" ? "Personal" : "Team T",
              sourceTeamId: source.teamId ?? null,
              sourceSnapshot: source,
              storedSourceTeamSnapshot: null,
              destSnapshot:
                route === "team_to_personal"
                  ? makeCloudSnapshot({ environmentId: PERSONAL_ENV })
                  : makeCloudSnapshot({
                      kind: "team",
                      teamId: TEST_TEAM_B_ID,
                      environmentId: OTHER_TEAM_ID,
                      label: "Team U",
                    }),
              isThisHost: true,
              sourceOnline: true,
            });
            if (path.endsWith("/move-plan"))
              return { status: 200, text: JSON.stringify(response) };
            return {
              status: 201,
              text: JSON.stringify({
                acceptanceId: stale
                  ? "22222222-2222-4222-8222-222222222222"
                  : ACCEPTANCE,
                expiresAt: "2026-12-19T12:00:00.000Z",
                planHash: response.planHash,
                requiresExecutableWrite: false,
                commit: null,
              }),
            };
          }
          return cloud.transport(request);
        },
      });
    },
    installVerdict: (read) => {
      const cloud = harness.auth.environmentCloud();
      harness.auth.environmentCloud = () => ({
        ...cloud,
        transport: async (request) => {
          if (
            new URL(request.url).pathname.endsWith(
              "/move-acceptances/" + ACCEPTANCE,
            )
          ) {
            const body = read(new URL(request.url));
            return {
              status: body === null ? 404 : 200,
              text: JSON.stringify(body),
            };
          }
          return cloud.transport(request);
        },
      });
    },
    holdBinding: () => {
      const old = deferred();
      onTestFinished(old.resolve);
      const oldBinding = macBinding();
      const key = hostQueryKeys.method<
        HostRpcRegistry,
        "environment.host.read"
      >(WINDOW_HOST_ID, "environment.host.read", {});
      void harness.queryClient.cancelQueries({ queryKey: key, exact: true });
      void harness.queryClient.prefetchQuery({
        queryKey: key,
        staleTime: 0,
        queryFn: async () => {
          await old.promise;
          return oldBinding;
        },
      });
      return old;
    },
    // The confirm's refresh, which runs before the follow, as
    // `useRefreshAfterMove` asks it: the Mac's status and binding (which
    // answer only once the Mac is back), and the host lists, which answer now.
    refresh: () =>
      act(async () => {
        void harness.queryClient.invalidateQueries({
          predicate: (query) =>
            MAC_PLACE_READS.some((method) =>
              hostQueryKeys.matchesMethodOnAnyHost(query.queryKey, method),
            ),
        });
        await harness.queryClient.refetchQueries({
          predicate: (query) =>
            hostQueryKeys.matchesMethodOnAnyHost(
              query.queryKey,
              "environment.host.list",
            ),
        });
      }),
    freshCache: () => {
      harness.queryClient.clear();
    },
    tree: () => (
      <harness.Wrapper>
        <RunnerHostProvider runnerHost={harness.runnerHost}>
          <TooltipProvider>
            <SettingsEnvironmentPickPersistLifecycleBridge />
            <SettingsShell />
            {review === "team_to_personal" && macRestart !== null ? (
              <PersonalListProbe />
            ) : null}
            <OnePlanMoveDialog />
            <MoveProgressDialog />
          </TooltipProvider>
        </RunnerHostProvider>
      </harness.Wrapper>
    ),
  };
}

/** The Hosts page shows the Mac's Overview; `stage` names the step that waits. */
async function showsMac(stage: string): Promise<void> {
  await waitFor(() => {
    expect(shownHostName(), stage).toBe(MAC_NAME);
  });
}

/**
 * Team T's page once its list answered without the Mac: the team's own empty
 * page ("No hosts to show"), never the Mac read as removed from the account.
 */
async function showsTeamEmpty(stage: string): Promise<void> {
  await waitFor(() => {
    expect(
      screen.queryByTestId("host-scope-empty")?.textContent ?? "",
      stage,
    ).toContain(CONFIGURATION_HOSTS_HIDDEN_NOTICE.title);
  });
  expectNoDeadEnd();
}

/** No page that reads a computer as gone, and nothing that leads back to one. */
function expectNoDeadEnd(): void {
  expect(screen.queryByTestId("host-scope-vanished")).toBeNull();
  expect(screen.queryByTestId("host-scope-return-to-active")).toBeNull();
  expect(screen.queryByText("The host is no longer registered")).toBeNull();
}

/** The window's saved record: Team T picked, no computer chosen in it. */
function saveTeamPick(): void {
  window.localStorage.setItem(
    recordNameOf(browserTabId()),
    JSON.stringify({ state: { pick: TEAM_PICK, host: null }, version: 1 }),
  );
}

function renderSavedPersonalMac(
  computers: readonly string[],
  holdStatus: boolean,
): void {
  const { tree } = mountShell(undefined);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-me", username: "user-me" },
  });
  macRestart = holdStatus ? deferred() : null;
  setAccountComputers({ awayListed: true, awayConnectivity: "connectable" });
  world.registry = world.registry.map((item) =>
    item.hostId === WINDOW_HOST_ID ? { ...item, displayName: MAC_NAME } : item,
  );
  members.set(TEAM_ID, []);
  members.set(PERSONAL_ENV, computers);
  window.localStorage.setItem(
    recordNameOf(browserTabId()),
    JSON.stringify({
      state: {
        pick: { kind: "personal" },
        host: {
          environment: "personal",
          hostId: WINDOW_HOST_ID,
          name: MAC_NAME,
        },
      },
      version: 1,
    }),
  );
  render(tree());
}

/** A fresh load of this window: nothing in memory, its saved record kept. */
function reload(tree: () => ReactNode, freshCache: () => void): void {
  cleanup();
  freshCache();
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    pendingMoves: [],
    moveActs: new Map(),
  });
  useSettingsHostScopeStore.getState().reset();
  resetSettingsOpenIntentForTests();
  useHostsPageStore.getState().reset();
  render(tree());
}

function teamReceipt() {
  return {
    state: "consumed",
    acceptanceId: ACCEPTANCE,
    result: {
      targetKind: "one_plan",
      commit: {
        acceptanceId: ACCEPTANCE,
        direction: "team_to_team",
        sharingGeneration: 6,
        targetEnvironmentId: OTHER_TEAM_ID,
        environmentId: OTHER_TEAM_ID,
      },
    },
  };
}

describe("Settings after the window's computer moved out of a team", () => {
  it.each<{
    readonly name: string;
    readonly destination: MoveDestination;
    readonly targetEnvironmentId: string | null;
    /** The configuration that lists the Mac once the move committed. */
    readonly listedIn: string | null;
    readonly place: MacPlace;
    readonly pick: EnvironmentPick;
  }>([
    {
      name: "team → team",
      destination: { kind: "team", teamId: TEST_TEAM_B_ID },
      targetEnvironmentId: OTHER_TEAM_ID,
      listedIn: OTHER_TEAM_ID,
      place: { kind: "team", environmentId: OTHER_TEAM_ID, label: "Team U" },
      pick: { kind: "team", environmentId: OTHER_TEAM_ID },
    },
    {
      name: "team → Personal",
      destination: { kind: "personal" },
      targetEnvironmentId: PERSONAL_ENV,
      listedIn: PERSONAL_ENV,
      place: { kind: "personal" },
      pick: { kind: "personal" },
    },
    {
      name: "team → Local",
      destination: { kind: "local" },
      targetEnvironmentId: null,
      listedIn: null,
      place: { kind: "local" },
      pick: { kind: "local", hostId: WINDOW_HOST_ID, hostName: MAC_NAME },
    },
  ])(
    "$name: the pick and the Hosts page follow the computer, at the move and on a fresh load",
    async (spec) => {
      const { refresh, freshCache, tree } = mountShell(undefined);
      // The window's stored pick is Team T, which runs the Mac.
      saveTeamPick();
      render(tree());
      await showsMac("on Team T");
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        TEAM_PICK,
      );

      // The move has a known commit, and the Mac restarts.
      // Team T no longer runs it, the destination does, and the confirm's
      // refresh reads the lists before the Mac's own reads can answer: Team
      // T's page drops the Mac's Overview, whose rail would have followed it.
      macRestart = deferred();
      members.set(TEAM_ID, []);
      if (spec.listedIn !== null) {
        members.set(spec.listedIn, [
          ...(members.get(spec.listedIn) ?? []),
          WINDOW_HOST_ID,
        ]);
      }
      macPlace = spec.place;
      await refresh();
      // Before Settings follows, Team T is still picked and lists nothing.
      await showsTeamEmpty("before the follow");
      // A stale status must not send the person to Personal, even briefly.
      const picks: (EnvironmentPick | null)[] = [];
      onTestFinished(
        useSettingsEnvironmentPickStore.subscribe((next, previous) => {
          if (next.pick !== previous.pick) picks.push(next.pick);
        }),
      );
      // See “%s follows a commit the cloud made” in one-plan-move-dialog-e2e-and-errors.test.tsx for the review calling this helper.
      act(() => {
        followMovedComputer({
          commitGeneration: 2,
          act: useSettingsEnvironmentPickStore
            .getState()
            .startMove(WINDOW_HOST_ID),
          hostId: WINDOW_HOST_ID,
          hostName: MAC_NAME,
          destination: spec.destination,
          targetEnvironmentId: spec.targetEnvironmentId,
        });
      });
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        spec.pick,
      );
      // The Mac is back.
      await act(async () => {
        macRestart?.resolve();
        await macRestart?.promise;
      });

      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        spec.pick,
      );
      await showsMac("after the move");
      if (spec.destination.kind === "local")
        expect(picks).not.toContainEqual({ kind: "personal" });
      expectNoDeadEnd();

      reload(tree, freshCache);
      await waitFor(() => {
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          spec.pick,
        );
      });
      await showsMac("after the fresh load");
      expectNoDeadEnd();
    },
  );

  it("holds Local until a fresh answer even if the computer still reports the same team", async () => {
    const { tree, refresh } = mountShell(undefined);
    saveTeamPick();
    render(tree());
    await showsMac("on Team T");
    macRestart = deferred();
    members.set(TEAM_ID, []);
    await refresh();
    await showsTeamEmpty("before the follow");

    act(() => {
      followMovedComputer({
        commitGeneration: 2,
        act: useSettingsEnvironmentPickStore
          .getState()
          .startMove(WINDOW_HOST_ID),
        hostId: WINDOW_HOST_ID,
        hostName: MAC_NAME,
        destination: { kind: "local" },
        targetEnvironmentId: null,
      });
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: WINDOW_HOST_ID,
      hostName: MAC_NAME,
    });

    // No progress dialog is holding the pick. The old answer becomes
    // authoritative again once the computer actually answers it again.
    await act(async () => {
      macRestart?.resolve();
      await macRestart?.promise;
    });
    await waitFor(() => {
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "personal",
      });
    });
  });

  it.each([
    {
      name: "an open dialog, refused",
      close: false,
      reloadWindow: false,
      committed: false,
    },
    {
      name: "a closed dialog, refused",
      close: true,
      reloadWindow: false,
      committed: false,
    },
    {
      name: "a reload, refused",
      close: true,
      reloadWindow: true,
      committed: false,
    },
    {
      name: "a closed dialog, committed",
      close: true,
      reloadWindow: false,
      committed: true,
    },
    {
      name: "a reload, committed",
      close: true,
      reloadWindow: true,
      committed: true,
    },
  ])("an unanswered move from Team T to Team U with $name", async (spec) => {
    let generation = 5;
    const { tree, freshCache, refresh, installVerdict } = mountShell(
      () => generation,
    );
    installVerdict(() =>
      spec.committed
        ? teamReceipt()
        : { state: "closed", acceptanceId: ACCEPTANCE },
    );
    const userId = "user-me";
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId, username: userId },
    });
    members.set(OTHER_TEAM_ID, []);
    saveTeamPick();
    render(tree());
    await showsMac("on Team T");
    macRestart = deferred();
    await refresh();

    const move = {
      hostId: WINDOW_HOST_ID,
      hostName: MAC_NAME,
      acceptanceId: ACCEPTANCE,
      direction: "team_to_team" as const,
      sourceEnvironmentId: TEAM_ID,
      commitGeneration: 6,
      destinationKind: "team" as const,
    };
    // Same handoff as the review in one-plan-move-dialog-e2e-and-errors.
    act(() => {
      const picks = useSettingsEnvironmentPickStore.getState();
      picks.waitForMove({
        userId,
        act: picks.startMove(WINDOW_HOST_ID),
        move: { ...move, targetEnvironmentId: OTHER_TEAM_ID },
      });
      useMoveProgressDialogStore.getState().openDialog({
        ...move,
        planId: "plan-lost",
        commitKnown: false,
        destinationLabel: "Team U",
        movedCount: 1,
      });
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(TEAM_PICK);
    expect(useMoveProgressDialogStore.getState().target).not.toBeNull();
    if (spec.close)
      act(() => useMoveProgressDialogStore.getState().closeDialog());
    if (spec.reloadWindow) reload(tree, freshCache);
    await waitFor(() => {
      const state = useSettingsEnvironmentPickStore.getState();
      expect(state.pick).toEqual(TEAM_PICK);
      expect(state.pendingMoves[0]?.move.targetEnvironmentId).toBe(
        OTHER_TEAM_ID,
      );
    });
    if (spec.committed) {
      generation = 6;
      macPlace = {
        kind: "team",
        environmentId: OTHER_TEAM_ID,
        label: "Team U",
      };
      members.set(TEAM_ID, []);
      members.set(OTHER_TEAM_ID, [WINDOW_HOST_ID]);
      await refresh();
      await showsTeamEmpty("the old team has answered without the Mac");
    }
    await act(async () => {
      macRestart?.resolve();
      await macRestart?.promise;
    });
    await waitFor(() =>
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves,
      ).toHaveLength(0),
    );
    const expected = spec.committed
      ? { kind: "team", environmentId: OTHER_TEAM_ID }
      : TEAM_PICK;
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(expected);
    expect(useMoveProgressDialogStore.getState().target).toBeNull();
    expect(useOnePlanMoveStore.getState().request).toBeNull();
    await showsMac("after the verdict");
    expectNoDeadEnd();
    reload(tree, freshCache);
    await showsMac("after another reload");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(expected);
    expect(
      useSettingsEnvironmentPickStore.getState().pendingMoves,
    ).toHaveLength(0);
  });

  it.each([
    { name: "the accepted destination", displaced: false, reloadAt: null },
    {
      name: "another team at the same generation",
      displaced: true,
      reloadAt: null,
    },
    { name: "another team after reload", displaced: true, reloadAt: "pending" },
    {
      name: "the accepted destination after a later choice and reload",
      displaced: false,
      reloadAt: "after choice",
    },
  ])(
    "resolves the exact press against a fresh binding for $name",
    async ({ displaced, reloadAt }) => {
      let generation = 5;
      const { tree, freshCache, refresh, installVerdict, holdBinding } =
        mountShell(() => generation);
      const userId = "user-me";
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId, username: userId },
      });
      installVerdict(() =>
        displaced
          ? { state: "pending", acceptanceId: ACCEPTANCE }
          : teamReceipt(),
      );
      members.set(OTHER_TEAM_ID, []);
      saveTeamPick();
      render(tree());
      await showsMac("source");
      macRestart = deferred();
      members.set(TEAM_ID, []);
      await refresh();
      await showsTeamEmpty("left the source");
      const move = {
        hostId: WINDOW_HOST_ID,
        hostName: MAC_NAME,
        acceptanceId: ACCEPTANCE,
        commitGeneration: 6,
        direction: "team_to_team" as const,
        sourceEnvironmentId: TEAM_ID,
        targetEnvironmentId: OTHER_TEAM_ID,
        destinationKind: "team" as const,
      };
      const verified = vi.fn();
      onTestFinished(
        useMoveProgressDialogStore.subscribe(({ target }) => {
          if (target?.verified === true) verified();
        }),
      );
      act(() => {
        const picks = useSettingsEnvironmentPickStore.getState();
        picks.waitForMove({
          userId,
          act: picks.startMove(WINDOW_HOST_ID),
          move,
        });
        useMoveProgressDialogStore.getState().openDialog({
          ...move,
          planId: "same-plan",
          commitKnown: false,
          destinationLabel: "Team U",
        });
      });
      if (reloadAt !== null) {
        act(() => {
          useMoveProgressDialogStore.getState().closeDialog();
          if (reloadAt === "after choice")
            useSettingsEnvironmentPickStore.getState().setPick(TEAM_PICK);
        });
        reload(tree, freshCache);
        await showsTeamEmpty("reloaded on the source");
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves[0]?.move,
        ).toEqual(move);
      }
      if (displaced)
        macPlace = {
          kind: "team",
          environmentId: OTHER_TEAM_ID,
          label: "Team U",
        };
      const old = holdBinding();
      generation = 6;
      macPlace = {
        kind: "team",
        environmentId: displaced ? "env-team-c" : OTHER_TEAM_ID,
        label: "Team U",
      };
      if (!displaced) members.set(OTHER_TEAM_ID, [WINDOW_HOST_ID]);
      await act(async () => {
        macRestart?.resolve();
        await macRestart?.promise;
      });
      try {
        await waitFor(() =>
          expect(
            useSettingsEnvironmentPickStore.getState().pendingMoves,
          ).toHaveLength(0),
        );
      } finally {
        old.resolve();
      }
      if (displaced || reloadAt === "after choice") {
        expect(verified).not.toHaveBeenCalled();
        expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
        expect(useMoveProgressDialogStore.getState().target).toBeNull();
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          TEAM_PICK,
        );
      } else {
        expect(
          await screen.findByTestId("move-progress-dialog-done"),
        ).toBeTruthy();
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
          kind: "team",
          environmentId: OTHER_TEAM_ID,
        });
      }
    },
  );

  it("holds at the source through pending, missing and legacy answers until an explicit closure", async () => {
    const { tree, installVerdict, retryVerdict } = mountShell(() => 5);
    const userId = "user-me";
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId, username: userId },
    });
    let reply: string | null = "pending";
    const reads: URL[] = [];
    installVerdict((url) => {
      reads.push(url);
      return reply === null ? null : { state: reply, acceptanceId: ACCEPTANCE };
    });
    saveTeamPick();
    render(tree());
    await showsMac("source");
    const move = {
      hostId: WINDOW_HOST_ID,
      hostName: MAC_NAME,
      acceptanceId: ACCEPTANCE,
      commitGeneration: 6,
      direction: "team_to_team" as const,
      sourceEnvironmentId: TEAM_ID,
      targetEnvironmentId: OTHER_TEAM_ID,
      destinationKind: "team" as const,
    };
    act(() => {
      const picks = useSettingsEnvironmentPickStore.getState();
      picks.waitForMove({ move, act: picks.startMove(WINDOW_HOST_ID), userId });
      useMoveProgressDialogStore.getState().openDialog({
        ...move,
        planId: "reuse",
        commitKnown: false,
        destinationLabel: "Team U",
      });
    });
    await waitFor(() => expect(reads.length).toBeGreaterThan(0));
    expect(Object.fromEntries(reads[0]?.searchParams ?? [])).toEqual({
      expectedSharingGeneration: "5",
      sourceEnvironmentId: TEAM_ID,
      direction: "team_to_team",
    });
    for (const state of [null, "ended", "pending"]) {
      reply = state;
      await act(retryVerdict);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        TEAM_PICK,
      );
      expect(useMoveProgressDialogStore.getState().target).not.toBeNull();
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
    }
    reply = "closed";
    await act(retryVerdict);
    await waitFor(() =>
      expect(useMoveProgressDialogStore.getState().target).toBeNull(),
    );
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(TEAM_PICK);
    expect(
      useSettingsEnvironmentPickStore.getState().pendingMoves,
    ).toHaveLength(0);
  });

  it.each([true, false])(
    "a newer choice survives reload and Personal to Local reconciliation (committed %s)",
    async (committed) => {
      const { tree, freshCache, installVerdict } = mountShell(() => 6);
      const userId = "user-me";
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId, username: userId },
      });
      installVerdict(() => ({
        state: "consumed",
        acceptanceId: ACCEPTANCE,
        result: {
          targetKind: "one_plan",
          commit: {
            acceptanceId: ACCEPTANCE,
            direction: "personal_to_local",
            targetEnvironmentId: null,
            environmentId: null,
            sharingGeneration: 6,
          },
        },
      }));
      macRestart = deferred();
      members.set(TEAM_ID, []);
      render(tree());
      const move = {
        hostId: WINDOW_HOST_ID,
        hostName: MAC_NAME,
        acceptanceId: ACCEPTANCE,
        commitGeneration: 6,
        direction: "personal_to_local" as const,
        sourceEnvironmentId: PERSONAL_ENV,
        targetEnvironmentId: null,
        destinationKind: "local" as const,
      };
      act(() => {
        const picks = useSettingsEnvironmentPickStore.getState();
        picks.setPick({ kind: "personal" });
        picks.waitForMove({
          move,
          act: picks.startMove(WINDOW_HOST_ID),
          userId,
          executing: true,
        });
        picks.setPick(TEAM_PICK);
      });
      reload(tree, freshCache);
      await waitFor(() =>
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves,
        ).toHaveLength(1),
      );
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        TEAM_PICK,
      );
      expect(
        useOnePlanMoveStore.getState().keptLocalHostIds.has(WINDOW_HOST_ID),
      ).toBe(false);
      macPlace = committed
        ? { kind: "local" }
        : { kind: "team", environmentId: OTHER_TEAM_ID, label: "Team U" };
      await act(async () => {
        macRestart?.resolve();
        await macRestart?.promise;
      });
      await waitFor(() =>
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves,
        ).toHaveLength(0),
      );
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        TEAM_PICK,
      );
      expect(
        useOnePlanMoveStore.getState().keptLocalHostIds.has(WINDOW_HOST_ID),
      ).toBe(committed);
      expect(useMoveProgressDialogStore.getState().target).toBeNull();
    },
  );

  it.each([
    { route: "personal_to_team", recovery: "reload" },
    { route: "team_to_team", recovery: "ordinary catch-up" },
    { route: "team_to_team", recovery: "later move" },
    { route: "team_to_personal", recovery: "reload" },
  ] as const)(
    "follows a confirmed move from $route while the source list and binding still name the Mac ($recovery)",
    async ({ route, recovery }) => {
      const from = route === "personal_to_team" ? "personal" : "team";
      const toPersonal = route === "team_to_personal";
      let generation = 2;
      const { tree, refresh, freshCache, reviewMove, holdReturningBinding } =
        mountShell(() => generation);
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "user-me", username: "user-me" },
      });
      const sourceId = from === "personal" ? PERSONAL_ENV : TEAM_ID;
      members.set(OTHER_TEAM_ID, []);
      if (from === "personal") {
        macPlace = { kind: "personal" };
        members.set(TEAM_ID, []);
        members.set(PERSONAL_ENV, [WINDOW_HOST_ID, OTHER_HOST_ID]);
      } else saveTeamPick();
      reviewMove(route);
      render(tree());
      await showsMac("source Overview");
      if (from === "personal") {
        // The earlier Local → Personal accepted move picked this Mac.
        act(() =>
          followMovedComputer({
            commitGeneration: 2,
            act: useSettingsEnvironmentPickStore
              .getState()
              .startMove(WINDOW_HOST_ID),
            hostId: WINDOW_HOST_ID,
            hostName: MAC_NAME,
            destination: { kind: "personal" },
            targetEnvironmentId: PERSONAL_ENV,
          }),
        );
        await showsMac("automatically selected in Personal");
      }
      const originalCard = await screen.findByTestId("host-settings-source");
      const picks: (EnvironmentPick | null)[] = [];
      const unsubscribe = useSettingsEnvironmentPickStore.subscribe(
        (next, previous) => {
          if (next.pick !== previous.pick) picks.push(next.pick);
        },
      );
      onTestFinished(unsubscribe);
      act(() =>
        useOnePlanMoveStore.getState().open({
          hostId: WINDOW_HOST_ID,
          from,
          to: toPersonal
            ? { kind: "personal" }
            : { kind: "team", teamId: TEST_TEAM_B_ID },
        }),
      );
      fireEvent.click(await screen.findByTestId("one-plan-move-confirm"));
      if (from === "personal") {
        await screen.findByTestId("one-plan-move-stale-banner");
        expect(picks).toEqual([]);
        await waitFor(() =>
          expect(
            screen
              .getByTestId("one-plan-move-confirm")
              .hasAttribute("disabled"),
          ).toBe(false),
        );
        fireEvent.click(await screen.findByTestId("one-plan-move-confirm"));
      }
      await waitFor(() =>
        expect(useOnePlanMoveStore.getState().request).toBeNull(),
      );
      if (toPersonal) {
        expect(useMoveProgressDialogStore.getState().target).toMatchObject({
          commitKnown: true,
          commitGeneration: 3,
          destinationKind: "personal",
        });
        act(() => useMoveProgressDialogStore.getState().closeDialog());
      }
      // Confirm is no longer pending. The keyed configuration frame has
      // replaced the original Overview, but its binding still names the source.
      await waitFor(() => {
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves,
        ).toHaveLength(0);
        expect(originalCard.isConnected).toBe(false);
        const card = screen.getByTestId("host-settings-source");
        if (!toPersonal) expect(card.textContent).toContain("Team U");
      });
      expect(
        screen.getByTestId("environment-picker-trigger").textContent,
      ).toContain(toPersonal ? "Personal" : "Team U");
      const press = useSettingsEnvironmentPickStore.getState();
      expect(press.acts).toBe(press.moveActs.get(WINDOW_HOST_ID));
      // Only now does the source list catch up with the commit. The host
      // is still clearing when the person reloads this tab.
      members.set(sourceId, from === "personal" ? [OTHER_HOST_ID] : []);
      macPlace = toPersonal
        ? { kind: "personal" }
        : {
            kind: "team",
            environmentId: OTHER_TEAM_ID,
            label: "Team U",
          };
      generation = 3;
      await refresh();
      const expected = toPersonal
        ? { kind: "personal" }
        : { kind: "team", environmentId: OTHER_TEAM_ID };
      expect(picks).toEqual([expected]);
      expect(savedHost()).toMatchObject({
        environment: toPersonal ? "personal" : `team:${OTHER_TEAM_ID}`,
        hostId: WINDOW_HOST_ID,
      });
      if (recovery === "ordinary catch-up") {
        const binding = holdReturningBinding();
        await act(async () => {
          macRestart?.resolve();
          await macRestart?.promise;
        });
        await waitFor(() => expect(binding.requested()).toBe(true));
        // The generation alone cannot distinguish the two teams.
        expect(
          useSettingsEnvironmentPickStore.getState().confirmedMove,
        ).toMatchObject({
          act: press.acts,
          commitGeneration: 3,
          configuration: expected,
        });
        expect(picks).toEqual([expected]);
        act(() => binding.release());
        await waitFor(() =>
          expect(
            useSettingsEnvironmentPickStore.getState().confirmedMove,
          ).toBeNull(),
        );
        expect(picks).toEqual([expected]);
        expect(useSettingsEnvironmentPickStore.getState().acts).toBe(
          press.acts,
        );
        unsubscribe();
        reload(tree, freshCache);
        await showsMac("after ordinary catch-up and reload");
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          expected,
        );
        return;
      }
      if (recovery === "later move") {
        // The Mac has already moved again. Generation 4 arrives before its
        // binding, while the cached Team T and the intended Team U disagree.
        members.set("env-team-v", [WINDOW_HOST_ID]);
        macPlace = {
          kind: "team",
          environmentId: "env-team-v",
          label: "Team V",
        };
        generation = 4;
        const later = holdReturningBinding();
        await act(async () => {
          macRestart?.resolve();
          await macRestart?.promise;
        });
        await waitFor(() => expect(later.requested()).toBe(true));
        expect(picks).toEqual([expected]);
        act(() => later.release());
        const next = { kind: "team", environmentId: "env-team-v" };
        await waitFor(() =>
          expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(next),
        );
        expect(picks).toEqual([expected, next]);
        unsubscribe();
        reload(tree, freshCache);
        await showsMac("after the later move and reload");
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(next);
        return;
      }
      unsubscribe();
      const frames = watchPage();
      reload(tree, freshCache);
      if (toPersonal)
        await screen.findByTestId("personal-list-before-mac-status");
      else await refresh();
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(expected);
      expectNoDeadEnd();
      await act(async () => {
        macRestart?.resolve();
        await macRestart?.promise;
      });
      await showsMac("back in the destination");
      expect(frames.notices()).toEqual([]);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(expected);
      expectNoDeadEnd();
      reload(tree, freshCache);
      await showsMac("another reload");
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(expected);
    },
  );

  it("previews a reachable Local computer without leaving Personal until Open", async () => {
    macPlace = { kind: "local" };
    const { tree } = mountShell(undefined);
    members.set(TEAM_ID, []);
    members.set(PERSONAL_ENV, [
      OTHER_HOST_ID,
      ...Array.from({ length: 8 }, (_, index) => `extra-${index}`),
    ]);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-me", username: "user-me" },
    });
    window.localStorage.setItem(
      recordNameOf(browserTabId()),
      JSON.stringify({
        state: {
          pick: { kind: "personal" },
          host: {
            environment: "personal",
            hostId: OTHER_HOST_ID,
            name: "D name",
          },
        },
        version: 1,
      }),
    );
    render(tree());
    const search = await screen.findByTestId("hosts-search-input");
    await screen.findByTestId(`hosts-list-row-${WINDOW_HOST_ID}`);
    const acts = useSettingsEnvironmentPickStore.getState().acts;
    fireEvent.change(search, { target: { value: MAC_NAME } });
    await showsMac("Still local preview");
    const open = await screen.findByTestId("host-identity-open-local-settings");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
    expect(useSettingsEnvironmentPickStore.getState().acts).toBe(acts);
    expect(savedHost()).toMatchObject({ hostId: OTHER_HOST_ID });
    fireEvent.click(open);
    await waitFor(() =>
      expect(useSettingsEnvironmentPickStore.getState().pick).toMatchObject({
        kind: "local",
        hostId: WINDOW_HOST_ID,
      }),
    );

    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick({ kind: "personal" });
    });
    const reopenedSearch =
      await screen.findByTestId<HTMLInputElement>("hosts-search-input");
    expect(reopenedSearch.value).toBe("");
    await waitFor(() =>
      expect(
        screen
          .getByTestId(`hosts-list-row-${OTHER_HOST_ID}`)
          .getAttribute("aria-current"),
      ).toBe("true"),
    );
    expect(
      screen
        .getByTestId(`hosts-list-row-${WINDOW_HOST_ID}`)
        .hasAttribute("aria-current"),
    ).toBe(false);
    expect(
      screen.queryByTestId("host-identity-open-local-settings"),
    ).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
  });

  it("keeps the failed Personal host-list error and Retry visible instead of auto-selecting Still local, then returns D on Retry", async () => {
    macPlace = { kind: "local" };
    let failing = true;
    failPersonalHostList = () => failing;
    const { tree } = mountShell(undefined);
    members.set(TEAM_ID, []);
    members.set(PERSONAL_ENV, [OTHER_HOST_ID]);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-me", username: "user-me" },
    });
    window.localStorage.setItem(
      recordNameOf(browserTabId()),
      JSON.stringify({
        state: {
          pick: { kind: "personal" },
          host: null,
        },
        version: 1,
      }),
    );
    render(tree());

    await screen.findByTestId("host-scope-lists-failed");
    const retry = await screen.findByTestId("host-scope-retry-lists");
    const macRow = await screen.findByTestId(
      `hosts-list-row-${WINDOW_HOST_ID}`,
    );
    expect(macRow.hasAttribute("aria-current")).toBe(false);
    expect(
      screen.queryByTestId("host-identity-open-local-settings"),
    ).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });

    failing = false;
    fireEvent.click(retry);
    await waitFor(() =>
      expect(screen.queryByTestId("host-scope-lists-failed")).toBeNull(),
    );
    await waitFor(() =>
      expect(
        screen
          .getByTestId(`hosts-list-row-${OTHER_HOST_ID}`)
          .getAttribute("aria-current"),
      ).toBe("true"),
    );
    expect(shownHostName()).toBe("D name");
    expect(
      screen
        .getByTestId(`hosts-list-row-${WINDOW_HOST_ID}`)
        .hasAttribute("aria-current"),
    ).toBe(false);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
  });

  it("still allows explicitly selecting a Still local computer while the Personal host-list read has failed", async () => {
    macPlace = { kind: "local" };
    failPersonalHostList = () => true;
    const { tree } = mountShell(undefined);
    members.set(TEAM_ID, []);
    members.set(PERSONAL_ENV, [OTHER_HOST_ID]);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-me", username: "user-me" },
    });
    window.localStorage.setItem(
      recordNameOf(browserTabId()),
      JSON.stringify({
        state: {
          pick: { kind: "personal" },
          host: null,
        },
        version: 1,
      }),
    );
    render(tree());

    await screen.findByTestId("host-scope-lists-failed");
    const macRow = await screen.findByTestId(
      `hosts-list-row-${WINDOW_HOST_ID}`,
    );
    fireEvent.click(macRow);
    await showsMac("explicit Still local choice during failed Personal list");
    expect(
      await screen.findByTestId("host-identity-open-local-settings"),
    ).not.toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
  });

  it("opens a requested host tab from the phone list and lets Back return to both computers", async () => {
    setPhoneLayoutOnly(true);
    macPlace = { kind: "personal" };
    renderSavedPersonalMac([WINDOW_HOST_ID, OTHER_HOST_ID], false);
    await screen.findByTestId(`hosts-list-row-${WINDOW_HOST_ID}`);

    act(() => {
      armSettingsOpenIntent({
        section: "host",
        resetToGeneral: false,
        tab: "diagnostics",
        draft: null,
        hostId: null,
      });
    });
    const panel = await screen.findByTestId(
      "host-overview-tab-panel-diagnostics",
    );
    expect(panel.getAttribute("data-state")).toBe("active");
    fireEvent.click(screen.getByTestId("hosts-mobile-back"));
    await screen.findByTestId(`hosts-list-row-${WINDOW_HOST_ID}`);
    expect(screen.getByTestId(`hosts-list-row-${OTHER_HOST_ID}`)).toBeTruthy();
  });

  it("exposes Personal host-list Retry on the phone list with detail closed while keeping Still local selectable, then loads D on Retry", async () => {
    setPhoneLayoutOnly(true);
    macPlace = { kind: "local" };
    let failing = true;
    failPersonalHostList = () => failing;
    const { tree } = mountShell(undefined);
    members.set(TEAM_ID, []);
    members.set(PERSONAL_ENV, [OTHER_HOST_ID]);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-me", username: "user-me" },
    });
    window.localStorage.setItem(
      recordNameOf(browserTabId()),
      JSON.stringify({
        state: {
          pick: { kind: "personal" },
          host: null,
        },
        version: 1,
      }),
    );
    render(tree());

    expect(useHostsPageStore.getState().mobileDetailOpen).toBe(false);
    await screen.findByTestId("host-scope-lists-failed");
    const retry = await screen.findByTestId("host-scope-retry-lists");
    const macRow = await screen.findByTestId(
      `hosts-list-row-${WINDOW_HOST_ID}`,
    );
    expect(macRow.hasAttribute("aria-current")).toBe(false);

    fireEvent.click(macRow);
    expect(useHostsPageStore.getState().mobileDetailOpen).toBe(true);
    await showsMac("explicit phone Still local choice during failed list");
    expect(
      await screen.findByTestId("host-identity-open-local-settings"),
    ).not.toBeNull();

    expect(useHostsPageStore.getState().reveal?.hostId).toBe(WINDOW_HOST_ID);
    fireEvent.click(await screen.findByTestId("hosts-mobile-back"));
    expect(useHostsPageStore.getState().mobileDetailOpen).toBe(false);
    const retryOnList = await screen.findByTestId("host-scope-retry-lists");
    expect(useHostsPageStore.getState().reveal).toBeNull();
    failing = false;
    fireEvent.click(retryOnList);
    expect(retry).not.toBeNull();
    await waitFor(() =>
      expect(screen.queryByTestId("host-scope-lists-failed")).toBeNull(),
    );
    const otherOnList = await screen.findByTestId(
      `hosts-list-row-${OTHER_HOST_ID}`,
    );
    fireEvent.click(otherOnList);
    await waitFor(() => expect(shownHostName()).toBe("D name"));
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
  });

  it("keeps Forget visible for a vanished saved Personal host when Personal answers empty with one Still local Mac, while allowing explicit Still local click", async () => {
    macPlace = { kind: "local" };
    const { tree } = mountShell(undefined);
    members.set(TEAM_ID, []);
    members.set(PERSONAL_ENV, []);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-me", username: "user-me" },
    });
    window.localStorage.setItem(
      recordNameOf(browserTabId()),
      JSON.stringify({
        state: {
          pick: { kind: "personal" },
          host: {
            environment: "personal",
            hostId: OTHER_HOST_ID,
            name: "D name",
          },
        },
        version: 1,
      }),
    );
    const view = render(tree());

    const vanished = await screen.findByTestId("host-scope-vanished");
    expect(vanished.textContent).toContain("D name");
    await screen.findByTestId("host-scope-forget-vanished");
    const macRow = await screen.findByTestId(
      `hosts-list-row-${WINDOW_HOST_ID}`,
    );
    expect(macRow.hasAttribute("aria-current")).toBe(false);
    expect(
      screen.queryByTestId("host-identity-open-local-settings"),
    ).toBeNull();

    fireEvent.click(macRow);
    await showsMac(
      "explicit Still local choice while saved Personal D vanished",
    );
    expect(
      await screen.findByTestId("host-identity-open-local-settings"),
    ).not.toBeNull();

    view.unmount();
    render(tree());
    const forget = await screen.findByTestId("host-scope-forget-vanished");
    fireEvent.click(forget);
    await waitFor(() =>
      expect(screen.queryByTestId("host-scope-vanished")).toBeNull(),
    );
    await showsMac("Still local fallback after forgetting vanished Personal D");
    expect(
      await screen.findByTestId("host-identity-open-local-settings"),
    ).not.toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
  });

  it("selects a Still local computer under Personal › Hosts without leaving Personal until Open, and reopens Personal without bouncing back", async () => {
    macPlace = { kind: "local" };
    const { tree } = mountShell(undefined);
    members.set(TEAM_ID, []);
    members.set(PERSONAL_ENV, [OTHER_HOST_ID]);
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-me", username: "user-me" },
    });
    window.localStorage.setItem(
      recordNameOf(browserTabId()),
      JSON.stringify({
        state: {
          pick: { kind: "personal" },
          host: {
            environment: "personal",
            hostId: OTHER_HOST_ID,
            name: "D name",
          },
        },
        version: 1,
      }),
    );
    const view = render(tree());
    const otherRow = await screen.findByTestId(
      `hosts-list-row-${OTHER_HOST_ID}`,
    );
    const macRow = await screen.findByTestId(
      `hosts-list-row-${WINDOW_HOST_ID}`,
    );
    await waitFor(() =>
      expect(otherRow.getAttribute("aria-current")).toBe("true"),
    );
    expect(macRow.hasAttribute("aria-current")).toBe(false);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });

    const acts = useSettingsEnvironmentPickStore.getState().acts;
    fireEvent.click(macRow);
    await showsMac("Still local selected in Personal › Hosts");
    expect(
      screen
        .getByTestId(`hosts-list-row-${WINDOW_HOST_ID}`)
        .getAttribute("aria-current"),
    ).toBe("true");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
    expect(useSettingsEnvironmentPickStore.getState().acts).toBe(acts);
    expect(savedHost()).toMatchObject({ hostId: OTHER_HOST_ID });
    expect(
      within(screen.getByTestId("host-identity-name-row")).getByText("Local"),
    ).not.toBeNull();
    const open = await screen.findByTestId("host-identity-open-local-settings");
    expect(open.textContent).toBe(`Open ${MAC_NAME}'s settings`);
    expect(
      await screen.findByTestId("host-environment-move-personal"),
    ).not.toBeNull();
    expect(screen.queryByTestId("host-overview-tab-providers")).toBeNull();
    expect(screen.queryByTestId("host-overview-tab-variables")).toBeNull();

    fireEvent.click(open);
    await waitFor(() =>
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "local",
        hostId: WINDOW_HOST_ID,
        hostName: MAC_NAME,
      }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("hosts-list-pane")).toBeNull(),
    );
    expect(
      screen.queryByTestId("host-identity-open-local-settings"),
    ).toBeNull();

    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick({ kind: "personal" });
    });
    await screen.findByTestId("hosts-list-pane");
    await waitFor(() =>
      expect(
        screen
          .getByTestId(`hosts-list-row-${OTHER_HOST_ID}`)
          .getAttribute("aria-current"),
      ).toBe("true"),
    );
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
    expect(
      screen
        .getByTestId(`hosts-list-row-${WINDOW_HOST_ID}`)
        .hasAttribute("aria-current"),
    ).toBe(false);
    expect(
      screen.queryByTestId("host-identity-open-local-settings"),
    ).toBeNull();

    fireEvent.click(screen.getByTestId(`hosts-list-row-${WINDOW_HOST_ID}`));
    await screen.findByTestId("host-identity-open-local-settings");
    view.unmount();
    render(tree());
    await screen.findByTestId("hosts-list-pane");
    await waitFor(() =>
      expect(
        screen
          .getByTestId(`hosts-list-row-${OTHER_HOST_ID}`)
          .getAttribute("aria-current"),
      ).toBe("true"),
    );
    expect(
      screen
        .getByTestId(`hosts-list-row-${WINDOW_HOST_ID}`)
        .hasAttribute("aria-current"),
    ).toBe(false);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
  });

  it("keeps a duplicate identity in a direct Local Overview without a list", async () => {
    macPlace = { kind: "local" };
    const { tree } = mountShell(undefined);
    members.set(TEAM_ID, []);
    world.registry = world.registry.map((item) => ({
      ...item,
      displayName: MAC_NAME,
    }));
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-me", username: "user-me" },
    });
    window.localStorage.setItem(
      recordNameOf(browserTabId()),
      JSON.stringify({
        state: {
          pick: { kind: "local", hostId: WINDOW_HOST_ID, hostName: MAC_NAME },
          host: null,
        },
        version: 1,
      }),
    );
    render(tree());
    await showsMac("direct Local");
    expect(screen.queryByTestId("hosts-list-pane")).toBeNull();
    expect(
      screen.getByTestId("host-identity-short-id").textContent,
    ).toHaveLength(4);
    expect(screen.getByTestId("host-overview-name-row").textContent).toContain(
      "2 hosts share this name",
    );
  });

  it("keeps the other Personal computers selectable while the saved Mac is unread", async () => {
    macPlace = { kind: "personal" };
    renderSavedPersonalMac([WINDOW_HOST_ID, OTHER_HOST_ID, AWAY_HOST_ID], true);
    const other = await screen.findByTestId(`hosts-list-row-${OTHER_HOST_ID}`);
    const chosen = await screen.findByTestId(`hosts-list-row-${AWAY_HOST_ID}`);
    expect(screen.queryByTestId(`hosts-list-row-${WINDOW_HOST_ID}`)).toBeNull();
    expect(other.hasAttribute("aria-current")).toBe(false);
    expect(chosen.hasAttribute("aria-current")).toBe(false);
    expect(savedHost()).toMatchObject({ hostId: WINDOW_HOST_ID });
    fireEvent.click(chosen);
    await waitFor(() =>
      expect(
        screen
          .getByTestId(`hosts-list-row-${AWAY_HOST_ID}`)
          .getAttribute("aria-current"),
      ).toBe("true"),
    );
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment.personal?.hostId,
    ).toBe(AWAY_HOST_ID);
    expect(savedHost()).toMatchObject({ hostId: AWAY_HOST_ID });
    await act(async () => {
      macRestart?.resolve();
      await macRestart?.promise;
    });
    const mac = await screen.findByTestId(`hosts-list-row-${WINDOW_HOST_ID}`);
    expect(mac.hasAttribute("aria-current")).toBe(false);
    expect(
      screen
        .getByTestId(`hosts-list-row-${AWAY_HOST_ID}`)
        .getAttribute("aria-current"),
    ).toBe("true");
    expect(savedHost()).toMatchObject({ hostId: AWAY_HOST_ID });
    expectNoDeadEnd();
  });

  it("keeps the saved Personal Mac and offers Retry when its first status read fails, then restores it", async () => {
    macPlace = { kind: "personal" };
    let refusing = true;
    failMacStatus = () => refusing;
    const frames = watchPage();
    renderSavedPersonalMac([WINDOW_HOST_ID, OTHER_HOST_ID], false);
    const retry = await screen.findByTestId("host-overview-offline-retry");
    expect(shownHostName()).toBe(MAC_NAME);
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment.personal?.hostId,
    ).toBe(WINDOW_HOST_ID);
    expect(savedHost()).toMatchObject({ hostId: WINDOW_HOST_ID });
    expectNoDeadEnd();
    refusing = false;
    fireEvent.click(retry);
    await waitFor(() =>
      expect(screen.queryByTestId("host-overview-offline-retry")).toBeNull(),
    );
    await showsMac("restored after retrying the failed first status");
    await screen.findByTestId("host-settings-source");
    expect(frames.notices()).toEqual([]);
    expect(frames.beforeDrop().mentionsOfOther).toEqual([]);
    expect(frames.beforeDrop().openRowsNamingOther).toEqual([]);
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment.personal?.hostId,
    ).toBe(WINDOW_HOST_ID);
    expect(savedHost()).toMatchObject({ hostId: WINDOW_HOST_ID });
    expectNoDeadEnd();
  });

  it("offers Forget when Personal no longer lists the saved Mac even before status returns", async () => {
    renderSavedPersonalMac([OTHER_HOST_ID], true);
    const notice = await screen.findByTestId("host-scope-vanished");
    expect(notice.textContent).toContain(MAC_NAME);
    fireEvent.click(screen.getByTestId("host-scope-forget-vanished"));
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment.personal?.hostId,
    ).not.toBe(WINDOW_HOST_ID);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
    expectNoDeadEnd();
  });

  it("a window still on the team the computer left shows that team's empty page, with nothing leading back to it", async () => {
    const { tree } = mountShell(undefined);
    members.set(TEAM_ID, []);
    members.set(OTHER_TEAM_ID, [OTHER_HOST_ID, WINDOW_HOST_ID]);
    macPlace = { kind: "team", environmentId: OTHER_TEAM_ID, label: "Team U" };
    // Saved before Settings followed the computer: the old team, no computer.
    saveTeamPick();
    render(tree());

    await showsTeamEmpty("on the old team after a reload");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(TEAM_PICK);
  });
});
