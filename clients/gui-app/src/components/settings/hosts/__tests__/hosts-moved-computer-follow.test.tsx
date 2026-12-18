// Settings follows a computer whose move committed: the Environment pick and
// the Hosts page name it at its destination, for a team → team, team →
// Personal and team → Local move, at the move and on a fresh load. A window
// still on the team the computer left (a pick saved before the follow) shows
// that team's own page: nothing on it reads the computer as removed from the
// account or leads back to it. A lost move that never committed sends Settings
// back: the progress dialog reads the computer still where it was, closes, and
// the pick and Hosts page follow it there. Through the real Settings shell
// (`SettingsModalContent`, which holds the computer that serves the app as
// the page's host), with the REAL scope hooks, pick store, open intent and
// the window's saved record. The host lists' inputs and host clients are
// stood in as local-pick-computer-away.test.tsx stands them in, except that
// each computer's status is read for real: Personal and Local place the
// window's computer by it, and the Mac's status and binding answer where it
// is. The rail, which needs the router, is a probe.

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
vi.mock("@/components/settings/settings-sidebar", () => ({
  SettingsSidebar: () => <div data-testid="settings-sidebar-probe" />,
}));
// The shell's section setter drives the router; the Hosts section is open
// throughout.
vi.mock("@/stores/tabs/use-system-tab-modal", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/stores/tabs/use-system-tab-modal")
  >()),
  useSystemTabModalActions: () => ({
    openSettings: () => undefined,
    openHistory: () => undefined,
    close: () => undefined,
    setSection: () => undefined,
  }),
}));

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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
import type { ReactNode } from "react";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { CONFIGURATION_HOSTS_HIDDEN_NOTICE } from "@/components/settings/host-scope/configuration-hosts-hidden-copy";
import { MoveProgressDialog } from "@/components/settings/move/move-progress-dialog";
import { followMovedComputer } from "@/components/settings/move/one-plan/follow-moved-computer";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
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
  setAccountComputers,
  shownHostName,
  TEAM_ID,
  TEAM_PICK,
  WINDOW_HOST_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import { SettingsModalContent } from "@/components/settings/settings-modal-content";
import { TooltipProvider } from "@/components/ui/tooltip";
import { browserTabId } from "@/lib/browser-tab-identity";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { hostQueryKeys } from "@/lib/query-keys";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { SettingsEnvironmentPickPersistLifecycleBridge } from "@/providers/settings-environment-pick-persist-lifecycle-bridge";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import {
  useOnePlanMoveStore,
  type MoveDestination,
} from "@/stores/settings/one-plan-move-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import {
  armSettingsOpenIntent,
  resetSettingsOpenIntentForTests,
} from "@/stores/tabs/settings-open-intent-store";
import { installListLayout } from "./hosts-list-layout";

/** The window's own computer, the one that moves. */
const MAC_NAME = mockLocalHostEntry.label;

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

let restoreListLayout: (() => void) | null = null;

beforeEach(() => {
  restoreListLayout = installListLayout();
  // The app's modal host: an open arms the intent the Hosts page reads. The
  // shell here is already on the Hosts section, where the open navigates.
  setSystemTabModalApi({
    active: null,
    openSettings: armSettingsOpenIntent,
    openHistory: () => undefined,
    close: () => undefined,
    setSection: () => undefined,
    isOverlayActive: () => false,
  });
});

afterEach(() => {
  setSystemTabModalApi(null);
  resetSettingsOpenIntentForTests();
  useHostsPageStore.getState().reset();
  useMoveProgressDialogStore.getState().closeDialog();
  restoreListLayout?.();
  restoreListLayout = null;
  resetAwayFixture();
  members.clear();
  macPlace = ON_TEAM_T;
  macRestart?.resolve();
  macRestart = null;
});

function teamRow(environmentId: string, label: string) {
  return {
    ...PERSONAL_ENVIRONMENT,
    environmentId,
    label,
    ownerKind: "organization" as const,
    ownerId: `owner-${environmentId}`,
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

/**
 * The account's computers (the Mac, which serves the app, and D) and its
 * configurations: Team T runs the Mac, Team U and Personal run D.
 */
function mountShell(sharingGeneration?: number): {
  readonly refresh: () => Promise<void>;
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
  const harness = mountWindowHost({
    ...personalStatusHandler("moved"),
    "environment.status": async () => {
      await macRestart?.promise;
      return macStatus(sharingGeneration ?? null);
    },
    "environment.host.read": async () => {
      await macRestart?.promise;
      return macBinding();
    },
    "environment.list": () => ({
      environments: [
        PERSONAL_ENVIRONMENT,
        teamRow(TEAM_ID, "Team T"),
        teamRow(OTHER_TEAM_ID, "Team U"),
      ],
    }),
    "environment.host.list": (params) => ({
      hosts: (members.get(params.environmentId) ?? []).map((hostId) => ({
        ...reachableHost,
        hostId,
        hostLabel: hostId,
      })),
    }),
  });
  return {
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
            <SettingsModalContent section="host" />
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

/** A fresh load of this window: nothing in memory, its saved record kept. */
function reload(tree: () => ReactNode, freshCache: () => void): void {
  cleanup();
  freshCache();
  useSettingsEnvironmentPickStore.setState({ pick: null });
  useSettingsHostScopeStore.getState().reset();
  resetSettingsOpenIntentForTests();
  useHostsPageStore.getState().reset();
  render(tree());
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
      destination: { kind: "team", teamId: `owner-${OTHER_TEAM_ID}` },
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
      const { refresh, freshCache, tree } = mountShell();
      // The window's stored pick is Team T, which runs the Mac.
      saveTeamPick();
      render(tree());
      await showsMac("on Team T");
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        TEAM_PICK,
      );

      // The move commits and restarts the Mac, so execute's answer is lost.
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
      // See “$name with execute's answer lost” in one-plan-move-dialog-e2e-and-errors.test.tsx for the dialog calling this helper.
      act(() => {
        followMovedComputer({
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
    const { tree, refresh } = mountShell();
    saveTeamPick();
    render(tree());
    await showsMac("on Team T");
    macRestart = deferred();
    members.set(TEAM_ID, []);
    await refresh();
    await showsTeamEmpty("before the follow");

    act(() => {
      followMovedComputer({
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

  it("team → team with execute's answer lost, never committed: the progress dialog closes and Settings follows the computer back to its team", async () => {
    const generation = 5;
    const { tree } = mountShell(generation);
    // Team U, where the move was going, runs no computer yet.
    members.set(OTHER_TEAM_ID, []);
    saveTeamPick();
    // The relay drops the move's request, so the Mac's own reads wait until
    // it answers again: its Overview cannot follow it anywhere meanwhile.
    macRestart = deferred();
    render(tree());
    await showsMac("on Team T");

    // The lost answer's half (the e2e case above names it): Settings follows
    // to the destination and the progress dialog opens on the commit's
    // generation. The move never reached the Mac, which stays on Team T.
    act(() => {
      followMovedComputer({
        hostId: WINDOW_HOST_ID,
        hostName: MAC_NAME,
        destination: { kind: "team", teamId: `owner-${OTHER_TEAM_ID}` },
        targetEnvironmentId: OTHER_TEAM_ID,
      });
      useMoveProgressDialogStore.getState().openDialog({
        hostId: WINDOW_HOST_ID,
        hostName: MAC_NAME,
        planId: "plan-lost",
        movedCount: 1,
        commitGeneration: generation + 1,
        commitKnown: false,
        sourceEnvironmentId: TEAM_ID,
        keptLocal: false,
        destinationLabel: "Team U",
        destinationKind: "team",
      });
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: OTHER_TEAM_ID,
    });

    expect(useMoveProgressDialogStore.getState().target).not.toBeNull();
    // Left here, the person would stay on Team U's page, which does not list
    // the Mac, for a move that did not happen.
    await screen.findByText(/in Team U · no hosts yet/);
    expectNoDeadEnd();

    // The Mac answers: at rest on Team T, below the commit's generation, with
    // no move under way or awaiting its verdict.
    await act(async () => {
      macRestart?.resolve();
      await macRestart?.promise;
    });
    await waitFor(() => {
      expect(
        useMoveProgressDialogStore.getState().target,
        "the dialog closes",
      ).toBeNull();
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(TEAM_PICK);
    await showsMac("back on Team T");
    // Another attempt starts with the person's next review, never this plan.
    expect(useOnePlanMoveStore.getState().request).toBeNull();
    expectNoDeadEnd();
    expect(screen.queryByTestId("host-scope-empty")).toBeNull();
  });

  it("a window still on the team the computer left shows that team's empty page, with nothing leading back to it", async () => {
    const { tree } = mountShell();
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
