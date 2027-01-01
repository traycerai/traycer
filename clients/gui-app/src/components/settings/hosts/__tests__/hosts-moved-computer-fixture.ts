import { useSettingsVisit } from "@/stores/settings/settings-scope-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
// Import this fixture first so Vitest registers the host boundary mocks
// before loading the Settings shell and its stores. The real scope hooks,
// open intent and persistence bridge follow the window's computer through
// SettingsModalContent. Only the host list inputs and clients are fixtures.
// Each computer answers its own status and binding while Settings is open.

vi.mock("@/lib/analytics", async () => ({
  AnalyticsEvent: { SettingsOpened: "SettingsOpened" },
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
vi.mock("@/providers/keybinding-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/providers/keybinding-context")>()),
  useSettingsLeaderModifierForIndex: () => null,
}));

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { afterEach, beforeEach, expect, onTestFinished, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { CONFIGURATION_HOSTS_HIDDEN_NOTICE } from "@/components/settings/host-scope/configuration-hosts-hidden-copy";
import {
  buildServerMovePlanResponse,
  makeEffectiveSnapshot,
  makeCloudSnapshot,
  TEST_TEAM_A_ID,
  TEST_TEAM_B_ID,
} from "@/components/settings/move/one-plan/__tests__/one-plan-move-test-fixtures";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  deferred,
  DEVELOPMENT_MANIFEST,
  mountWindowHost,
  type Deferred,
  OTHER_HOST_ID,
  OTHER_HOST_NAME,
  OTHER_TEAM_ID,
  PERSONAL_ENV,
  PERSONAL_ENVIRONMENT,
  personalStatusHandler,
  AWAY_HOST_ID,
  recordNameOf,
  recordRegionManifests,
  resetAwayFixture,
  setAccountComputers,
  shownHostName,
  TEAM_ID,
  TEAM_PICK,
  WINDOW_HOST_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import { browserTabId } from "@/lib/browser-tab-identity";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import type { ProviderDestination } from "@/stores/settings/settings-host-scope-store";
import {
  getSystemTabModalApi,
  setSystemModalsAvailable,
} from "@/stores/tabs/system-tab-modal-bridge";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import {
  mountSignedInTeamPage,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { MovedComputerShell } from "./hosts-moved-computer-shell";
import { installListLayout } from "./hosts-list-layout";

/** The window's own computer, the one that moves. */
export const MAC_NAME = mockLocalHostEntry.label;
export const ACCEPTANCE = "11111111-1111-4111-8111-111111111111";

/** What each configuration's `environment.host.list` names. */
export const members = new Map<string, readonly string[]>();

/** Where the Mac is, as its own status and binding answer. */
export type MacPlace =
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

export const machine: {
  place: MacPlace;
  /** Status and binding wait here during a restart. Cloud lists still answer. */
  delaySource: boolean;
  restart: Deferred | null;
  arrivalList: { readonly started: Deferred; readonly answer: Deferred } | null;
  failStatus: () => boolean;
  failPersonalHostList: () => boolean;
} = {
  place: ON_TEAM_T,
  delaySource: false,
  restart: null,
  arrivalList: null,
  failStatus: () => false,
  failPersonalHostList: () => false,
};

export function refuseInitialStatusReads(): void {
  // Bound the outage so repeatedly mounting a live preview fails the Retry
  // assertion instead of exhausting the worker.
  let failures = 0;
  machine.failStatus = () => ++failures <= 2;
}

let restoreListLayout: (() => void) | null = null;

beforeEach(() => {
  restoreListLayout = installListLayout();
  useAuthStore.setState({
    contextMetadata: { userId: "user-me", username: "user-me" },
  });
  useSettingsSectionStore.getState().setSection("host");
  setSystemModalsAvailable(true);
});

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
  machine.place = ON_TEAM_T;
  machine.restart?.resolve();
  machine.delaySource = false;
  machine.restart = null;
  machine.arrivalList?.answer.resolve();
  machine.arrivalList = null;
  machine.failStatus = () => false;
  machine.failPersonalHostList = () => false;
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
  const planes = machine.place.kind === "local" ? "local" : "moved";
  return environmentStatusFixture({
    principal:
      machine.place.kind === "team"
        ? { kind: "team", teamName: machine.place.label }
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
      machine.place.kind === "team"
        ? teamRow(machine.place.environmentId, machine.place.label)
        : PERSONAL_ENVIRONMENT,
    explicit: machine.place.kind === "team",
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

type ReviewRoute =
  | "personal_to_local"
  | "team_to_local"
  | "personal_to_team"
  | "team_to_team"
  | "team_to_personal";

/**
 * The account's computers (the Mac, which serves the app, and D) and its
 * configurations: Team T runs the Mac, Team U and Personal run D.
 */
export function mountShell(
  input:
    | (() => number)
    | { readonly providers: Parameters<typeof mountWindowHost>[0] }
    | undefined,
): {
  readonly reviewMove: (route: ReviewRoute, keepVariable: boolean) => void;
  readonly holdReturningBinding: () => {
    requested: () => boolean;
    release: () => void;
  };
  readonly refresh: () => Promise<void>;
  readonly readPlacement: () => Promise<void>;
  readonly installVerdict: (read: (url: URL) => unknown) => void;
  readonly retryVerdict: () => Promise<void>;
  readonly holdBinding: () => Deferred;
  readonly freshCache: () => void;
  readonly harness: TeamPageHarness;
  readonly tabTree: () => ReactNode;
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
    ...(typeof input === "object"
      ? {
          "providers.list": { major: 10, minor: 20 },
          "providers.startLogin": { major: 1, minor: 5 },
          "providers.awaitLogin": { major: 2, minor: 5 },
          "providers.cancelLogin": { major: 1, minor: 0 },
        }
      : {}),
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
  let personalOverrideMove = false;
  let personalOverrideCommitted = false;
  let stale = false;
  const fromPersonal = () =>
    review === "personal_to_team" || review === "personal_to_local";
  const snapshot = () =>
    makeEffectiveSnapshot({
      hostId: WINDOW_HOST_ID,
      hostOs: "macos",
      bindingKind: fromPersonal() ? "personal" : "team",
      environmentId: fromPersonal() ? PERSONAL_ENV : TEAM_ID,
      teamId: fromPersonal() ? null : TEST_TEAM_A_ID,
      detectedPathVersions: {},
      declarative: { variables: { SOURCE: stale ? "first" : "current" } },
    });
  const mount =
    typeof input === "object"
      ? (handlers: Parameters<typeof mountWindowHost>[0]) =>
          mountSignedInTeamPage({ kind: "host" }, handlers)
      : mountWindowHost;
  const harness = mount({
    ...(typeof input === "object" ? input.providers : {}),
    "host.effectiveSettings.read": snapshot,
    "environment.move.execute": () => {
      if (stale) {
        stale = false;
        return { outcome: "plan_stale", newEnvironmentId: null };
      }
      // The host restarts at the commit. Its directory and the account's
      // old lists can remain visible through the refresh that follows.
      machine.restart = deferred();
      if (review === "personal_to_local" || review === "team_to_local") {
        return {
          outcome: "conflict",
          reason: "owed",
          newEnvironmentId: null,
          newSharingGeneration: 3,
        };
      }
      if (review === "team_to_personal") {
        members.set(PERSONAL_ENV, [WINDOW_HOST_ID, OTHER_HOST_ID]);
        if (personalOverrideMove) {
          personalOverrideCommitted = true;
          return {
            outcome: "completed",
            newEnvironmentId: PERSONAL_ENV,
            newSharingGeneration: 3,
            profileResults: [],
          };
        }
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
      await machine.restart?.promise;
      if (machine.failStatus()) {
        throw new Error("status read refused");
      }
      return macStatus(typeof input === "function" ? input() : null);
    },
    "environment.host.read": async () => {
      const later = returningBinding;
      await machine.restart?.promise;
      if (later !== null) returningReads += 1;
      await returningBinding?.promise;
      return macBinding();
    },
    "environment.list": () => ({
      environments: [
        PERSONAL_ENVIRONMENT,
        ...(members.has(TEAM_ID) ? [teamRow(TEAM_ID, "Team T")] : []),
        teamRow(OTHER_TEAM_ID, "Team U"),
        teamRow("env-team-v", "Team V"),
      ],
    }),
    "environment.host.list": async (params) => {
      if (
        machine.delaySource &&
        params.environmentId === PERSONAL_ENV &&
        machine.restart
      )
        await machine.restart.promise;
      if (params.environmentId === OTHER_TEAM_ID && machine.arrivalList) {
        machine.arrivalList.started.resolve();
        await machine.arrivalList.answer.promise;
      }
      if (
        params.environmentId === PERSONAL_ENV &&
        machine.failPersonalHostList()
      ) {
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
  harness.cloudResponses.set(
    `GET /api/v3/environments/${PERSONAL_ENV}/host-overrides`,
    () => jsonEnvironmentAnswer({ overrides: [] }),
  );
  harness.cloudResponses.set(
    `GET /api/v3/environments/${PERSONAL_ENV}/host-overrides/summary`,
    () =>
      jsonEnvironmentAnswer({
        hosts: personalOverrideCommitted
          ? [
              {
                hostId: WINDOW_HOST_ID,
                overrideRevision: "2",
                entries: [
                  { kind: "variable", key: "SOURCE", effectiveEnvOs: "any" },
                ],
              },
            ]
          : [],
      }),
  );
  harness.cloudResponses.set(
    `GET /api/v3/environments/${PERSONAL_ENV}/items`,
    () => jsonEnvironmentAnswer({ items: [] }),
  );
  return {
    retryVerdict: () =>
      harness.queryClient.refetchQueries({
        predicate: (query) => query.queryKey.includes(ACCEPTANCE),
      }),
    holdReturningBinding: () => {
      const hold = deferred();
      returningBinding = hold;
      returningReads = 0;
      onTestFinished(hold.resolve);
      return { requested: () => returningReads > 0, release: hold.resolve };
    },
    reviewMove: (route, keepVariable) => {
      review = route;
      personalOverrideMove = keepVariable;
      personalOverrideCommitted = false;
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
              machine.restart !== null &&
              (route === "personal_to_team" || route === "team_to_team")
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
            const toLocal =
              route === "personal_to_local" || route === "team_to_local";
            const destination = () =>
              route === "team_to_personal"
                ? makeCloudSnapshot({
                    environmentId: PERSONAL_ENV,
                    hostCount: personalOverrideMove ? 1 : 0,
                    items: personalOverrideMove
                      ? [
                          {
                            kind: "variable",
                            key: "SOURCE",
                            os: "any",
                            value: { value: "different" },
                          },
                        ]
                      : [],
                  })
                : makeCloudSnapshot({
                    kind: "team",
                    teamId: TEST_TEAM_B_ID,
                    environmentId: OTHER_TEAM_ID,
                    label: "Team U",
                  });
            const { response } = buildServerMovePlanResponse({
              planIndex: 1,
              hostId: WINDOW_HOST_ID,
              hostName: MAC_NAME,
              sourceHostOs: "macos",
              direction: route,
              sourceEnvironmentId: source.environmentId,
              sourceEnvironmentLabel: fromPersonal() ? "Personal" : "Team T",
              sourceTeamId: source.teamId ?? null,
              sourceSnapshot: source,
              skills: { before: [], after: [] },
              storedSourceTeamSnapshot: null,
              destSnapshot: toLocal ? null : destination(),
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
    readPlacement: () =>
      act(async () => {
        await harness.queryClient.refetchQueries({
          predicate: (query) =>
            MAC_PLACE_READS.some((method) =>
              hostQueryKeys.matchesMethodOnAnyHost(query.queryKey, method),
            ) ||
            hostQueryKeys.matchesMethodOnAnyHost(
              query.queryKey,
              "environment.host.list",
            ),
        });
      }),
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
    harness,
    tabTree: () =>
      createElement(MovedComputerShell, {
        harness,
        tab: true,
        probePersonal: false,
        children: null,
      }),
    tree: () =>
      createElement(MovedComputerShell, {
        harness,
        probePersonal:
          review === "team_to_personal" && machine.restart !== null,
        children: null,
      }),
  };
}

// A missing getByTestId builds a dump of the full Settings shell on each
// mutation. Let waitFor attach the DOM only if the element never arrives.
export function findSettingsElement<T extends HTMLElement = HTMLElement>(
  testId: string,
): Promise<T> {
  return waitFor(() => {
    const element = screen.queryByTestId<T>(testId);
    if (element === null) throw new Error("Waiting for " + testId);
    return element;
  });
}

/** The Hosts page shows the Mac's Overview; `stage` names the step that waits. */
export async function showsMac(stage: string): Promise<void> {
  await waitFor(() => {
    expect(shownHostName(), stage).toBe(MAC_NAME);
  });
}

/**
 * Team T's page once its list answered without the Mac: the team's own empty
 * page ("No hosts to show"), never the Mac read as removed from the account.
 */
export async function showsTeamEmpty(stage: string): Promise<void> {
  await waitFor(() => {
    expect(
      screen.queryByTestId("host-scope-empty")?.textContent ?? "",
      stage,
    ).toContain(CONFIGURATION_HOSTS_HIDDEN_NOTICE.title);
  });
  expectNoDeadEnd();
}

/** No page that reads a computer as gone, and nothing that leads back to one. */
export function expectNoDeadEnd(): void {
  expect(screen.queryByTestId("host-scope-vanished")).toBeNull();
  expect(screen.queryByTestId("host-scope-return-to-active")).toBeNull();
  expect(screen.queryByText("The host is no longer registered")).toBeNull();
}

/** The window's saved record: Team T picked, no computer chosen in it. */
export function saveTeamPick(): void {
  window.localStorage.setItem(
    recordNameOf(browserTabId()),
    JSON.stringify({ state: { pick: TEAM_PICK, host: null }, version: 1 }),
  );
}

/** A fresh load of this window: nothing in memory, its saved record kept. */
export function reload(tree: () => ReactNode, freshCache: () => void): void {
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

export const SAVED_MAC = { hostId: WINDOW_HOST_ID, name: MAC_NAME };
export const SAVED_OTHER = { hostId: OTHER_HOST_ID, name: OTHER_HOST_NAME };

export function renderSavedPersonal(
  saved: { readonly hostId: string; readonly name: string } | null,
  computers: readonly string[],
  holdStatus: boolean,
): () => Promise<void> {
  const { tree, refresh } = mountShell(undefined);
  savePersonalChoice(saved, computers, holdStatus);
  render(tree());
  return refresh;
}

export function savePersonalChoice(
  saved: { readonly hostId: string; readonly name: string } | null,
  computers: readonly string[],
  holdStatus: boolean,
): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-me", username: "user-me" },
  });
  machine.restart = holdStatus ? deferred() : null;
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
        host: saved === null ? null : { environment: "personal", ...saved },
      },
      version: 1,
    }),
  );
}

export function preparePersonalHosts(): void {
  useAuthStore.setState({ status: "signed-in" });
  setAccountComputers({ awayListed: true, awayConnectivity: "connectable" });
  members.set(TEAM_ID, []);
  members.set(PERSONAL_ENV, [WINDOW_HOST_ID, OTHER_HOST_ID, AWAY_HOST_ID]);
  machine.place = { kind: "personal" };
  window.localStorage.setItem(
    recordNameOf(browserTabId()),
    JSON.stringify({
      state: { pick: { kind: "personal" }, host: null },
      version: 1,
    }),
  );
}

export function openProviderLink(
  hostId: string | null,
  provider: ProviderDestination,
): void {
  const api = getSystemTabModalApi();
  if (!api) throw new Error("Settings has no opener");
  act(() =>
    api.openSettings({
      section: "providers",
      hostId,
      provider,
      tab: null,
      draft: null,
      resetToGeneral: false,
    }),
  );
}

export function PersistentVisit(props: {
  readonly surface: "modal" | "tab" | null;
  readonly children: ReactNode;
}): ReactNode {
  useSettingsVisit(props.surface);
  return props.children;
}

export async function expectRestarting() {
  await waitFor(() =>
    expect(
      useSettingsEnvironmentPickStore.getState().pendingMoves,
    ).toMatchObject([
      {
        committed: true,
        executing: false,
        move: { hostId: WINDOW_HOST_ID, commitGeneration: 3 },
      },
    ]),
  );
  expect(screen.getByTestId("move-progress-dialog")).toBeTruthy();
  expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
}

export async function finishRestart() {
  const restart = machine.restart;
  if (restart === null) throw new Error("Expected a restart");
  await act(async () => {
    restart.resolve();
    await restart.promise;
  });
}
