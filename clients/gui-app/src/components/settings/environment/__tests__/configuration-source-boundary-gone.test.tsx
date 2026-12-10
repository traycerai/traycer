const hoisted = vi.hoisted(() => ({
  toasts: [] as { message: string; options: { id?: string } | undefined }[],
}));
vi.mock("sonner", () => ({
  toast: Object.assign(
    (message: string, options: { id?: string } | undefined) => {
      hoisted.toasts.push({ message, options });
    },
    { success: () => undefined, info: () => undefined },
  ),
}));

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { useSyncExternalStore, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  EnvironmentDescriptorV11,
  EnvironmentInvitation,
  EnvironmentInvitationsListResponse,
} from "@traycer/protocol/host/environment/contracts";
import type {
  HostListItem,
  HostListResponse,
} from "@traycer/protocol/host/host-status";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  ConfigurationSourceBoundary,
  type CloudConfigurationTarget,
} from "@/components/settings/environment/configuration-source-boundary";
import { TeamPermissions } from "@/components/settings/environment/team-permissions";
import {
  useCanEditConfiguration,
  useConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import {
  useInvitedTeamName,
  usePickedTeamLabel,
} from "@/components/settings/environment/team-pick-label";
import { HeldValueHostRuntime } from "@/components/settings/personal/__tests__/held-value-host-runtime";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { SettingsSurface } from "@/components/settings/settings-surface";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  HostRuntimeContext,
  HostDirectoryService,
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
} from "@/lib/host";
import { AuthService } from "@/lib/auth/auth-service";
import { authQueryKeys } from "@/lib/query-keys";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  mountTeamPage,
  configurationItem,
  poolSource,
  requireTeamCloudAuth,
  requireTeamHostClient,
  resetTeamPageHarness,
  teamHostBoundary,
  type TeamPageHarness,
} from "./team-configuration-test-support";

/**
 * NEW-154-6: a page whose team the environment list no longer carries. The
 * person was removed, or removed and invited back; either way the page used to
 * read "These settings are no longer available." with a blank trigger.
 * NEW-154-24: a viewer's one standing line, which the boundary gives every
 * cloud-read page at once.
 */

/**
 * The surface moves are asserted as the COMMANDS they issue, not as a call to
 * the helper that issues them: which helper runs is the thing under test, so a
 * mock of it would pass whatever it was handed. `navigateToSettingsSection` is
 * the real one here, reaching this recording modal bridge, and only
 * `rememberSettingsTabSection` is stood in for — its own target is a tab this
 * suite does not lay out, and what matters is that it, and nothing that
 * activates, is what a server fact reaches for.
 */
const surface = vi.hoisted(() => ({
  openSettings: vi.fn(),
  setSection: vi.fn(),
  remember: vi.fn(),
  overlayActive: false,
}));

/**
 * The route, which is the third presentation and the one `remember` cannot
 * move: `SettingsSurface` prefers the route wherever Settings owns it. The
 * real surface is rendered against this state in the arm that owns the route,
 * so that arm asserts the section DRAWN rather than the call made — with the
 * effect out of frame, a call cannot be told apart from a no-op.
 */
const router = vi.hoisted(() => ({
  pathname: "/epics",
  listeners: new Set<() => void>(),
}));
vi.mock("@tanstack/react-router", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useRouter: () => ({ navigate: vi.fn() }),
    useRouterState: ({
      select,
    }: {
      select: (state: {
        readonly location: { readonly pathname: string };
      }) => unknown;
    }) =>
      useSyncExternalStore(
        (onChange: () => void) => {
          router.listeners.add(onChange);
          return () => {
            router.listeners.delete(onChange);
          };
        },
        () => select({ location: { pathname: router.pathname } }),
      ),
  };
});
vi.mock("@/components/settings/settings-sidebar", () => ({
  SettingsSidebar: () => null,
}));
vi.mock("@/components/settings/settings-modal-content", () => ({
  SettingsPanelForSection: (props: { readonly section: string }) => (
    <div data-section={props.section} data-testid="settings-panel-probe" />
  ),
}));
vi.mock("@/stores/tabs/system-tab-modal-bridge", () => ({
  getSystemTabModalApi: () => ({
    isOverlayActive: (kind: string) =>
      kind === "settings" && surface.overlayActive,
    openSettings: surface.openSettings,
    setSection: surface.setSection,
    active: null,
    close: () => undefined,
  }),
}));
vi.mock("@/lib/settings-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/settings-navigation")>()),
  rememberSettingsTabSection: surface.remember,
}));
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => requireTeamHostClient(),
    useHostBinding: () => ({
      ...actual.useHostBinding(),
      auth: requireTeamCloudAuth(),
    }),
  };
});
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/chats/use-cloud-chat-queries")
    >();
  return {
    ...actual,
    useCloudChatViewerId: () => actual.useCloudChatViewerId() || "user-me",
  };
});

beforeEach(() => {
  hoisted.toasts.length = 0;
});

const physicalHostDirectories: HostDirectoryService[] = [];

function answerInvitations(
  read: () =>
    | EnvironmentInvitationsListResponse
    | Promise<EnvironmentInvitationsListResponse>,
): void {
  vi.spyOn(
    AuthService.prototype,
    "listEnvironmentInvitations",
  ).mockImplementation(async () => read());
}

afterEach(() => {
  cleanup();
  for (const directory of physicalHostDirectories.splice(0))
    directory.dispose();
  vi.restoreAllMocks();
  resetTeamPageHarness();
  useAuthStore.setState({ contextMetadata: null });
  resetNegotiatedManifests();
  surface.openSettings.mockClear();
  surface.setSection.mockClear();
  surface.remember.mockClear();
  surface.overlayActive = false;
  rerenders.tick = 0;
  router.pathname = "/epics";
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    defaultPick: PERSONAL_PICK,
  });
});

function PhysicalHostDirectoryProvider(props: {
  readonly directory: HostDirectoryService;
  readonly children: ReactNode;
}): ReactNode {
  const binding = useHostBinding();
  if (binding === null)
    throw new Error("the test needs the page's host runtime binding");
  return (
    <HostRuntimeContext.Provider
      value={{ ...binding, directory: props.directory }}
    >
      {props.children}
    </HostRuntimeContext.Provider>
  );
}

const PERSONAL: EnvironmentDescriptorV11 = {
  environmentId: "env-personal",
  ownerKind: "user",
  ownerId: "user-me",
  roomId: "room-personal",
  label: "Personal",
  effectiveRole: "owner",
  kind: "personal",
  hostCount: 1,
  providerHandle: null,
};

function team(
  effectiveRole: EnvironmentDescriptorV11["effectiveRole"],
): EnvironmentDescriptorV11 {
  return {
    environmentId: "env-a",
    ownerKind: "organization",
    ownerId: "team-a",
    roomId: "room-a",
    label: "Acme",
    effectiveRole,
    kind: "team",
    hostCount: 1,
    providerHandle: "handle-a",
  };
}

const TEAM_OWNER = { kind: "team", id: "team-a", name: "Acme" } as const;
const PERSONAL_OWNER = { kind: "user", id: "user-me" } as const;
const TEAM_OWNED_PHYSICAL_HOST = {
  ...remoteEntry("host-team-physical", null),
  owner: TEAM_OWNER,
};
const TEAM_OWNED_SANDBOX_HOST = {
  ...remoteEntry("host-team-sandbox", sandboxFacts("team-a")),
  owner: TEAM_OWNER,
};
const PERSONAL_PHYSICAL_HOST = {
  ...remoteEntry("host-personal-physical", null),
  owner: PERSONAL_OWNER,
};

const INVITATION: EnvironmentInvitation = {
  environmentId: "env-a",
  teamName: "Acme",
  role: "editor",
  paidPlan: false,
};

/**
 * A render of the page that is already mounted, which is the only re-render a
 * case about the ask effect's dependencies can mean. An external store rather
 * than a handle the component writes during render, which the hooks rules
 * rightly refuse: {@link MountedPage} only reads.
 */
const rerenders = { tick: 0, listeners: new Set<() => void>() };

function renderMountedPageAgain(): void {
  rerenders.tick += 1;
  for (const listener of rerenders.listeners) listener();
}

function useRerenderTick(): number {
  return useSyncExternalStore(
    (listener: () => void) => {
      rerenders.listeners.add(listener);
      return () => rerenders.listeners.delete(listener);
    },
    () => rerenders.tick,
    () => rerenders.tick,
  );
}

function MountedPage(): ReactNode {
  useRerenderTick();
  return (
    <PersonalPageFrame section="secrets">
      <Probe />
    </PersonalPageFrame>
  );
}

function Probe(): ReactNode {
  const source = useConfigurationSource();
  return (
    <p data-testid="probe">
      {source.kind === "host" ? "host" : source.environmentId}
    </p>
  );
}

function ConfigurationPermissionProbe(props: {
  readonly testId?: string;
}): ReactNode {
  const source = useConfigurationSource();
  const canEdit = useCanEditConfiguration();
  return (
    <p
      data-testid={props.testId ?? "configuration-permission-probe"}
      data-effective-role={
        source.kind === "pool" ? (source.effectiveRole ?? "none") : "host"
      }
      data-provider-handle={
        source.kind === "pool" ? (source.providerHandle ?? "none") : "host"
      }
      data-can-edit={String(canEdit)}
    />
  );
}

const LOCAL_TEAM_HOST_REGISTRY_ROW: HostListItem = {
  hostId: mockLocalHostEntry.hostId,
  displayName: "This computer",
  platform: "darwin",
  kind: "machine",
  publicKey: "test-public-key",
  createdAt: "2026-01-01T00:00:00.000Z",
  status: {
    connectivity: "connectable",
    viewerReachability: "ok",
    clientCloud: "ok",
    updateState: "current",
    appVersion: "1.1.10",
    lastSeenAt: "2026-01-01T00:00:00.000Z",
  },
  updatePolicy: "manual",
  owner: { kind: "team", id: "team-a", name: "Acme" },
};

function mountOwnershipConsumers(
  registeredHosts: () => Promise<HostListResponse | null>,
): void {
  const harness = mountTeamPage(poolSource("admin"), {
    "environment.list": () => ({ environments: [PERSONAL, team("admin")] }),
    "environment.plans.list": () => ({ plans: [] }),
  });
  harness.auth.fetchRegisteredHosts = registeredHosts;
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-me", username: "user-me" },
  });
  render(
    <>
      <ConfigurationSourceBoundary target={{ kind: "personal" }} section={null}>
        <ConfigurationPermissionProbe testId="personal-ownership-probe" />
      </ConfigurationSourceBoundary>
      <ConfigurationSourceBoundary
        target={{ kind: "team", environmentId: "env-a" }}
        section={null}
      >
        <ConfigurationPermissionProbe testId="team-ownership-probe" />
      </ConfigurationSourceBoundary>
    </>,
    { wrapper: harness.Wrapper },
  );
}

async function expectOwnershipConsumers(options: {
  readonly personalEditable: boolean;
}): Promise<void> {
  const personal = await screen.findByTestId("personal-ownership-probe");
  const teamPage = await screen.findByTestId("team-ownership-probe");

  expect(personal.getAttribute("data-can-edit")).toBe(
    String(options.personalEditable),
  );
  expect(teamPage.getAttribute("data-can-edit")).toBe("true");
  const readOnlyLine = screen.queryByText(
    "You can see Personal's settings but not change them.",
  );
  if (options.personalEditable) {
    expect(readOnlyLine).toBeNull();
  } else {
    expect(readOnlyLine).toBeTruthy();
  }
}

function mountConfigurationPermissionBoundary(options: {
  readonly target: CloudConfigurationTarget;
  readonly environments: readonly EnvironmentDescriptorV11[];
  readonly activeHost: HostDirectoryEntry;
  readonly failEnvironmentList?: { current: boolean };
  readonly children?: ReactNode;
  readonly handlers?: MockHandlerMap<HostRpcRegistry>;
}): TeamPageHarness["queryClient"] {
  const handlers: MockHandlerMap<HostRpcRegistry> = {
    "environment.list": () => {
      if (options.failEnvironmentList?.current)
        throw new Error("Could not read environment list");
      return { environments: [...options.environments] };
    },
    ...options.handlers,
  };
  const harness = mountTeamPage(poolSource("admin"), handlers);
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(harness.queryClient),
    findHostById: (hostId) =>
      hostId === options.activeHost.hostId ? options.activeHost : null,
    messenger: harness.messenger,
  });
  client.setRequestContext(createRequestContextFixture({ origin: "renderer" }));
  teamHostBoundary.client = client.createRequester(options.activeHost);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-me", username: "user-me" },
  });
  render(
    <ConfigurationSourceBoundary target={options.target} section={null}>
      <>
        <ConfigurationPermissionProbe />
        {options.children}
      </>
    </ConfigurationSourceBoundary>,
    { wrapper: harness.Wrapper },
  );
  return harness.queryClient;
}

/**
 * Mounts the boundary on `env-a` with the list the host answers. The list is
 * read again after `onListed`, so a removal is the same list changing under an
 * open page.
 */
function mountBoundary(options: {
  readonly environments: () => readonly EnvironmentDescriptorV11[];
  readonly invitations: readonly EnvironmentInvitation[];
}): { readonly rerenderList: () => Promise<void> } {
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "team", environmentId: "env-a" },
  });
  const harness = mountTeamPage(poolSource("editor"), {
    "environment.list": () => ({ environments: [...options.environments()] }),
  });
  answerInvitations(() => ({
    invitations: [...options.invitations],
  }));
  render(
    <HeldValueHostRuntime>
      <ConfigurationSourceBoundary
        section={null}
        target={{ kind: "team", environmentId: "env-a" }}
      >
        <Probe />
      </ConfigurationSourceBoundary>
    </HeldValueHostRuntime>,
    { wrapper: harness.Wrapper },
  );
  return {
    // Only the membership list, so the case cannot pass by refreshing the
    // invitations read as a side effect of the removal.
    rerenderList: () =>
      harness.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.list"),
      }),
  };
}

/**
 * The removal through the real frame, which is what makes the toast necessary:
 * `PersonalPageFrame` keys its cloud frame by the selection, so moving the
 * selection unmounts the boundary and anything it was holding. A case that
 * mounts the boundary on a fixed `target` never sees that, and would pass on a
 * page state the app throws away.
 */
function mountFrame(options: {
  readonly environments: () => readonly EnvironmentDescriptorV11[];
  readonly invitations: readonly EnvironmentInvitation[];
  readonly section: SettingsSectionId;
}): { readonly rerenderList: () => Promise<void> } {
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "team", environmentId: "env-a" },
  });
  const harness = mountTeamPage(poolSource("editor"), {
    "environment.list": () => ({ environments: [...options.environments()] }),
  });
  answerInvitations(() => ({
    invitations: [...options.invitations],
  }));
  render(
    <HeldValueHostRuntime>
      <PersonalPageFrame section={options.section}>
        <Probe />
      </PersonalPageFrame>
    </HeldValueHostRuntime>,
    { wrapper: harness.Wrapper },
  );
  return {
    // Only the membership list, as above.
    rerenderList: () =>
      harness.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.list"),
      }),
  };
}

describe("a team the environment list no longer carries", () => {
  it("says the person is no longer in it, once, and moves the selection to Personal", async () => {
    const listed: { current: readonly EnvironmentDescriptorV11[] } = {
      current: [PERSONAL, team("editor")],
    };
    const { rerenderList } = mountFrame({
      section: "secrets",
      environments: () => listed.current,
      invitations: [],
    });
    await screen.findByTestId("probe");
    expect(hoisted.toasts).toEqual([]);

    listed.current = [PERSONAL];
    await rerenderList();

    // The selection moves off a team no page can read, which is what unmounts
    // the page the removal happened on.
    await waitFor(() =>
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      ),
    );
    // The sentence outlives that page, and is raised once under the team's own
    // id, so a remount or a re-read of the same removal cannot stack it.
    expect(hoisted.toasts).toEqual([
      {
        message: "You're no longer in Acme.",
        options: { id: "environment-left:env-a" },
      },
    ]);
    // The page the person lands on has mounted — Personal's own, read from
    // the cloud — and carries nothing of the dead team.
    await waitFor(() =>
      expect(screen.getByTestId("probe").textContent).toBe("env-personal"),
    );
    expect(document.body.textContent).not.toContain("Acme");
    expect(document.body.textContent).not.toContain("You're no longer in");
  });

  it("raises nothing for a team it never read the name of", async () => {
    const { rerenderList } = mountFrame({
      section: "secrets",
      environments: () => [PERSONAL],
      invitations: [],
    });
    await rerenderList();

    await waitFor(() =>
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      ),
    );
    // A pick made on another computer: the selection still moves, because no
    // page can read it, but no removal is claimed from a team never seen.
    expect(hoisted.toasts).toEqual([]);
  });

  it("moves a team the list no longer carries to Personal on a page outside the Environment group", async () => {
    const { rerenderList } = mountFrame({
      environments: () => [PERSONAL],
      invitations: [],
      section: "host",
    });
    await rerenderList();

    await waitFor(() =>
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      ),
    );
  });

  it("keeps a team that invited the person back on a page outside the Environment group", async () => {
    const { rerenderList } = mountFrame({
      environments: () => [PERSONAL],
      invitations: [INVITATION],
      section: "host",
    });
    await rerenderList();
    await screen.findByTestId("probe");

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-a",
    });
  });

  it("offers Review for a team that has invited the person back", async () => {
    mountBoundary({
      environments: () => [PERSONAL],
      invitations: [INVITATION],
    });

    expect(
      await screen.findByText(
        "You're invited to Acme. Accept to see and change its settings.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Review" })).toBeTruthy();
    expect(
      screen.queryByText("These settings are no longer available."),
    ).toBeNull();
    // An invitation is not a membership: the selection stays, so the trigger
    // and the Review keep naming the same team.
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-a",
    });
  });

  it("re-reads the invitations the membership list's answer outdated, and keeps the team", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });
    const listed: { current: readonly EnvironmentDescriptorV11[] } = {
      current: [PERSONAL, team("editor")],
    };
    const invited: { current: readonly EnvironmentInvitation[] } = {
      current: [],
    };
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.list": () => ({ environments: [...listed.current] }),
    });
    answerInvitations(() => ({
      invitations: [...invited.current],
    }));
    render(
      <HeldValueHostRuntime>
        <PersonalPageFrame section="secrets">
          <Probe />
        </PersonalPageFrame>
      </HeldValueHostRuntime>,
      { wrapper: harness.Wrapper },
    );
    await screen.findByTestId("probe");

    // Removed and invited back between the two reads. Only the membership
    // list is marked stale — `invalidateConfigurationReads` leaves the
    // invitations read alone, and that read neither polls nor refreshes on
    // focus — so the empty answer in hand predates the invitation.
    listed.current = [PERSONAL];
    invited.current = [INVITATION];
    await harness.queryClient.invalidateQueries({
      predicate: (query) => query.queryKey.includes("environment.list"),
    });

    expect(
      await screen.findByText(
        "You're invited to Acme. Accept to see and change its settings.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Review" })).toBeTruthy();
    expect(hoisted.toasts).toEqual([]);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-a",
    });
  });

  it("claims no removal on a read that failed, and asks again no more than once", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });
    let asked = 0;
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.list": () => ({ environments: [PERSONAL] }),
    });
    answerInvitations(() => {
      asked += 1;
      throw new Error("down");
    });
    // The page renders again IN PLACE, which is the only re-render this case
    // can mean. Both ways of doing it through `view.rerender` measured
    // something other than the effect:
    //
    // One shared element is skipped outright, because React bails out of a
    // child whose element is the same object and no context it reads changed.
    // The count then holds without the page having rendered at all.
    //
    // A FRESH element, measured HERE, tore the read's observers down and built
    // new ones (`observerRemoved` to `obs=0` on both routes, then
    // `observerAdded`), and a new observer on a stale entry refetches by
    // design — `refetchOnMount`, and this harness sets no `staleTime`. A second
    // request then arrived from the client's own queue, drained after the first
    // settled (`HostRequestCoordinator.drain`, no `queryFn` in its stack).
    // Both are requests nothing asked this page for, and whether they landed
    // before the assertion was a race.
    //
    // That is what happened at THIS site, and not a property of the API: the
    // `cannot reuse one entry's answer…` case below also rerenders with fresh
    // elements, and its evidence survives them — a remount there would reset
    // `answeredQuestion`, so its RED on the old code could not have failed the
    // way it did. What differs between the two sites is not pinned down, which
    // is the reason this case no longer depends on either shape.
    //
    // Rendering from inside the mounted tree keeps the observer and the effect,
    // so the count below is evidence about the effect's dependencies — which is
    // what "does not ask again" claims.
    render(
      <HeldValueHostRuntime>
        <MountedPage />
      </HeldValueHostRuntime>,
      { wrapper: harness.Wrapper },
    );

    // The list says the team is gone, but a read that failed is no answer
    // about an invitation: nothing is claimed, and the selection the person
    // made stays put.
    expect(
      await screen.findByText("These settings are no longer available."),
    ).toBeTruthy();
    expect(hoisted.toasts).toEqual([]);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-a",
    });

    // Exactly two requests, and the count is named rather than compared with
    // itself: the page's own read on mount, and the one the gate asked for
    // when the list came back without the team. The harness does not retry.
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
      expect(asked).toBe(2);
    });

    // A failed reply ends the asking rather than starting another, so a page
    // left on this state does not turn into a stream of account-wide requests.
    // A render of the mounted page is the cheapest thing that would restart
    // one: every dependency of the ask effect has to be value-stable across it,
    // and an unstable `readInvitations` — the hazard, since it comes off the
    // query result — would cancel and ask again here.
    act(() => {
      renderMountedPageAgain();
    });
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    expect(asked).toBe(2);
  });

  // Members is the likeliest page to be on while a membership changes. The
  // selection moves to Personal and the surface stays where the person is:
  // Members' own body answers for a pick that is not a team.
  async function removalOnMembers(alongside: ReactNode): Promise<void> {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.list": () => ({ environments: [PERSONAL] }),
    });
    answerInvitations(() => ({ invitations: [] }));
    render(
      <HeldValueHostRuntime>
        {alongside}
        <PersonalPageFrame section="members">
          <Probe />
        </PersonalPageFrame>
      </HeldValueHostRuntime>,
      { wrapper: harness.Wrapper },
    );
    await waitFor(
      () =>
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          PERSONAL_PICK,
        ),
      { timeout: 5000 },
    );
  }

  // Settings has three presentations, and each once had its own way of moving
  // off Members: the overlay swapped its section, a background tab had its
  // remembered path rewritten, and a surface owning the route had the route
  // replaced. The same removal on each must now move none of them.
  it.each([
    {
      presentation: "the overlay, which the person is looking at",
      overlayActive: true,
      pathname: "/epics",
    },
    {
      presentation: "a background tab, with a split partner owning the route",
      overlayActive: false,
      pathname: "/epics",
    },
    {
      presentation: "the surface that owns the route",
      overlayActive: false,
      pathname: "/settings/members",
    },
  ])(
    "leaves $presentation on Members, moving nothing",
    async ({ overlayActive, pathname }) => {
      surface.overlayActive = overlayActive;
      router.pathname = pathname;

      await removalOnMembers(<SettingsSurface lastPath="/settings/members" />);

      expect(screen.getByTestId("settings-panel-probe").dataset.section).toBe(
        "members",
      );
      expect(surface.setSection).not.toHaveBeenCalled();
      expect(surface.remember).not.toHaveBeenCalled();
      expect(surface.openSettings).not.toHaveBeenCalled();
      expect(router.pathname).toBe(pathname);
    },
  );

  // A page the selection still offers is left where it is.
  it("leaves the surface alone when the selection it lands on offers the page", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.list": () => ({ environments: [PERSONAL] }),
    });
    answerInvitations(() => ({ invitations: [] }));
    render(
      <HeldValueHostRuntime>
        <PersonalPageFrame section="secrets">
          <Probe />
        </PersonalPageFrame>
      </HeldValueHostRuntime>,
      { wrapper: harness.Wrapper },
    );

    // The removal settles through a cancel and a read of its own, so the wait
    // is generous: what this case is about is which page the person lands on,
    // never how quickly.
    await waitFor(
      () =>
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          PERSONAL_PICK,
        ),
      { timeout: 5000 },
    );
    expect(surface.openSettings).not.toHaveBeenCalled();
    expect(surface.setSection).not.toHaveBeenCalled();
    expect(surface.remember).not.toHaveBeenCalled();
  });

  // `refetch`'s promise resolves with the OBSERVER's state, so a request
  // cancelled by anything else resolves it with the answer already in cache
  // and `isSuccess` true. Nothing about that is evidence the page's own
  // question was answered, and a removal claimed on it is claimed on the
  // answer from before the question.
  it("claims nothing when its own request is cancelled by another reader", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });
    // The page's own request is held open, so the cancellation below lands
    // while it is still out. The answer the cache already holds is the one
    // from before the question — the state the person is being asked about.
    const ownRead = Promise.withResolvers<{
      readonly invitations: EnvironmentInvitation[];
    }>();
    let asked = 0;
    const listed = { current: [PERSONAL, team("editor")] };
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.list": () => ({ environments: listed.current }),
    });
    answerInvitations(() => {
      asked += 1;
      if (asked === 2) return ownRead.promise;
      return { invitations: asked === 1 ? [] : [INVITATION] };
    });
    render(
      <HeldValueHostRuntime>
        <PersonalPageFrame section="secrets">
          <Probe />
        </PersonalPageFrame>
      </HeldValueHostRuntime>,
      { wrapper: harness.Wrapper },
    );
    // The page has an answer in hand — so the next read has data to fall back
    // on, which is what makes a cancellation resolve as a success.
    await waitFor(() => expect(asked).toBe(1));

    listed.current = [PERSONAL];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.list"),
      });
    });
    await waitFor(() => expect(asked).toBe(2));

    // Anything else that cancels that read — another page asking its own
    // question, a sweep on sign-out — settles the page's `refetch` promise
    // with the answer the cache already holds, and `isSuccess` on it is true.
    // Nothing has answered the page's own question, so nothing may be claimed
    // on it: the selection stays, and the page goes on saying only that it
    // cannot be read.
    await act(async () => {
      await harness.queryClient.cancelQueries({
        queryKey: authQueryKeys.environmentInvitationsAll(),
      });
    });
    expect(hoisted.toasts).toEqual([]);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-a",
    });
    expect(
      screen.getByText("These settings are no longer available."),
    ).toBeTruthy();

    // The next membership answer asks again, and that read answers: the
    // invitation was there all along.
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.list"),
      });
    });
    expect(
      await screen.findByText(
        "You're invited to Acme. Accept to see and change its settings.",
      ),
    ).toBeTruthy();
    expect(hoisted.toasts).toEqual([]);
    ownRead.resolve({ invitations: [] });
  });

  it("acts on its own request, not on a read that was already in flight", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });
    // The read in flight took its snapshot while the person was still a
    // member, so it carries no invitation. It is held open across the removal.
    const inFlight = Promise.withResolvers<{
      readonly invitations: EnvironmentInvitation[];
    }>();
    let asked = 0;
    const listed = { current: [PERSONAL, team("editor")] };
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.list": () => ({ environments: listed.current }),
    });
    answerInvitations(() => {
      asked += 1;
      return asked === 1 ? inFlight.promise : { invitations: [INVITATION] };
    });
    render(
      <HeldValueHostRuntime>
        <PersonalPageFrame section="secrets">
          <Probe />
        </PersonalPageFrame>
      </HeldValueHostRuntime>,
      { wrapper: harness.Wrapper },
    );
    await waitFor(() => expect(asked).toBe(1));

    // Removed and invited back while that first read is still out.
    listed.current = [PERSONAL];
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.list"),
      });
    });

    // The page asks its own question — the held read is cancelled rather than
    // joined — so the invitation that existed all along is found.
    expect(
      await screen.findByText(
        "You're invited to Acme. Accept to see and change its settings.",
      ),
    ).toBeTruthy();
    expect(asked).toBe(2);

    // The held reply, released late, cannot take that back: it answered a
    // question about a membership the person no longer has.
    await act(async () => {
      inFlight.resolve({ invitations: [] });
      await inFlight.promise;
    });
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    expect(
      screen.getByText(
        "You're invited to Acme. Accept to see and change its settings.",
      ),
    ).toBeTruthy();
    expect(hoisted.toasts).toEqual([]);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-a",
    });
  });

  // The evidence is a COUNT, and the reason is this case. `dataUpdatedAt` is
  // `Date.now()` stamped on every success, so an ask and its reply inside one
  // millisecond are indistinguishable on that clock — which a warm answer is.
  // A `>` comparison then reads the reply as no reply, and the removal is
  // never confirmed: no toast, no move, and the person left on a team no page
  // can read with the Accept never offered. Nothing recovers it either, since
  // a page that cannot be read writes nothing, so there is no next membership
  // answer to ask again on.
  //
  // The clock is frozen, which makes every stamp equal and the tie certain
  // rather than likely. Timers are left real; only the stamp source is held.
  it("confirms a reply that shares its millisecond with the question", async () => {
    const frozen = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(frozen);
    try {
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "team", environmentId: "env-a" },
      });
      let asked = 0;
      const listed = { current: [PERSONAL, team("editor")] };
      const harness = mountTeamPage(poolSource("editor"), {
        "environment.list": () => ({ environments: listed.current }),
      });
      answerInvitations(() => {
        asked += 1;
        return { invitations: [] };
      });
      render(
        <HeldValueHostRuntime>
          <PersonalPageFrame section="secrets">
            <Probe />
          </PersonalPageFrame>
        </HeldValueHostRuntime>,
        { wrapper: harness.Wrapper },
      );
      await waitFor(() => expect(asked).toBe(1));

      listed.current = [PERSONAL];
      await act(async () => {
        await harness.queryClient.invalidateQueries({
          predicate: (query) => query.queryKey.includes("environment.list"),
        });
      });

      // Both answers carry the same stamp. The question was still answered,
      // and the removal is said once and acted on.
      await waitFor(
        () =>
          expect(hoisted.toasts).toEqual([
            {
              message: "You're no longer in Acme.",
              options: { id: "environment-left:env-a" },
            },
          ]),
        { timeout: 5000 },
      );
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      );
      // No request count here, unlike the cases above: a held clock makes
      // `timeUntilStale` zero, so every read is perpetually stale and the
      // harness refetches more than the design asks for. That is the frozen
      // clock's arithmetic, not the page's behaviour, and the counts are
      // asserted where they mean something — against a running clock.
    } finally {
      clock.mockRestore();
    }
  });

  // The clock is frozen so both viewers' answers carry one stamp; only the
  // invitations entry's identity tells them apart.
  it("does not credit one viewer's invitations answer to the next viewer", async () => {
    const frozen = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(frozen);
    try {
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "team", environmentId: "env-a" },
      });
      const listed = { current: [PERSONAL, team("editor")] };
      const invitedA: { current: readonly EnvironmentInvitation[] } = {
        current: [],
      };
      const readB = Promise.withResolvers<EnvironmentInvitationsListResponse>();
      const harness = mountTeamPage(poolSource("editor"), {
        "environment.list": () => ({ environments: [...listed.current] }),
      });
      // A held clock makes every entry stale at once, so the harness would
      // refetch forever; the staleness is restored by hand.
      harness.queryClient.setDefaultOptions({
        queries: { retry: false, gcTime: Infinity, staleTime: 60_000 },
      });
      useAuthStore.setState({
        contextMetadata: { userId: "user-a", username: "user-a" },
      });
      answerInvitations(() =>
        useAuthStore.getState().contextMetadata?.userId === "user-b"
          ? readB.promise
          : { invitations: [...invitedA.current] },
      );
      render(
        <HeldValueHostRuntime>
          <ConfigurationSourceBoundary
            section={null}
            target={{ kind: "team", environmentId: "env-a" }}
          >
            <Probe />
          </ConfigurationSourceBoundary>
        </HeldValueHostRuntime>,
        { wrapper: harness.Wrapper },
      );
      await screen.findByTestId("probe");

      listed.current = [PERSONAL];
      invitedA.current = [INVITATION];
      await act(() =>
        harness.queryClient.invalidateQueries({
          predicate: (query) => query.queryKey.includes("environment.list"),
        }),
      );
      expect(
        await screen.findByRole("button", { name: "Review" }),
      ).toBeTruthy();

      act(() => {
        useAuthStore.setState({
          contextMetadata: { userId: "user-b", username: "user-b" },
        });
      });
      await waitFor(() =>
        expect(
          harness.queryClient
            .getQueryCache()
            .getAll()
            .some(
              (query) =>
                query.queryKey.includes("environment.list") &&
                query.queryKey.includes("user-b") &&
                query.state.status === "success",
            ),
        ).toBe(true),
      );
      expect(
        await screen.findByText("These settings are no longer available."),
      ).toBeTruthy();

      expect(hoisted.toasts).toEqual([]);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "team",
        environmentId: "env-a",
      });

      act(() => {
        readB.resolve({ invitations: [] });
      });
      await waitFor(() =>
        expect(hoisted.toasts).toEqual([
          {
            message: "You're no longer in Acme.",
            options: { id: "environment-left:env-a" },
          },
        ]),
      );
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      );
    } finally {
      clock.mockRestore();
    }
  });

  it("asks again on the membership answer after a failed read, and keeps the invited team", async () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "env-a" },
    });
    const invitationsFail = { current: true };
    let asked = 0;
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.list": () => ({ environments: [PERSONAL] }),
    });
    answerInvitations(() => {
      asked += 1;
      if (invitationsFail.current) throw new Error("down");
      return { invitations: [INVITATION] };
    });
    render(
      <HeldValueHostRuntime>
        <PersonalPageFrame section="secrets">
          <Probe />
        </PersonalPageFrame>
      </HeldValueHostRuntime>,
      { wrapper: harness.Wrapper },
    );
    expect(
      await screen.findByText("These settings are no longer available."),
    ).toBeTruthy();

    // The ask raised for the first membership answer has to have FAILED
    // before the next one arrives, or this case never exercises recovery from
    // `unanswered` — the standing line above is on screen while that request
    // is still out. Two requests: the page's read on mount, and that ask.
    await waitFor(() => {
      expect(asked).toBe(2);
      expect(harness.queryClient.isFetching()).toBe(0);
    });

    // The next membership answer is a new question, so the read is asked
    // again — this time it answers, and names the invitation.
    invitationsFail.current = false;
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.list"),
      });
    });

    expect(
      await screen.findByText(
        "You're invited to Acme. Accept to see and change its settings.",
      ),
    ).toBeTruthy();
    // Exactly one more request than the failed round: a membership answer
    // asks once, whether or not the one before it got an answer.
    expect(asked).toBe(3);
    expect(hoisted.toasts).toEqual([]);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-a",
    });
  });

  it("promises a viewer's invitation only what accepting it gives", async () => {
    mountBoundary({
      environments: () => [PERSONAL],
      invitations: [{ ...INVITATION, role: "viewer" }],
    });

    expect(
      await screen.findByText(
        "You're invited to Acme. Accept to see its settings.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/and change its settings/)).toBeNull();
  });

  it("promises an admin's invitation changing the settings", async () => {
    mountBoundary({
      environments: () => [PERSONAL],
      invitations: [{ ...INVITATION, role: "admin" }],
    });

    expect(
      await screen.findByText(
        "You're invited to Acme. Accept to see and change its settings.",
      ),
    ).toBeTruthy();
  });

  it("keeps the failed read's own line and Retry, which an answer has not refuted", async () => {
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.list": () => {
        throw new Error("down");
      },
    });
    answerInvitations(() => ({ invitations: [] }));
    render(
      <ConfigurationSourceBoundary
        section={null}
        target={{ kind: "team", environmentId: "env-a" }}
      >
        <Probe />
      </ConfigurationSourceBoundary>,
      { wrapper: harness.Wrapper },
    );

    expect(
      await screen.findByText("Couldn't read these settings."),
    ).toBeTruthy();
    expect(screen.queryByText(/You're no longer in/)).toBeNull();
  });
});

// NEW-154-6: the trigger has to name an invited team, and the two halves of
// that name come from different reads — the membership label, and the
// invitation where no membership carries one. They are separate hooks so the
// account-wide invitations read is mounted only where the second half is
// actually needed; the picker's trigger is the one place, and
// `environment-picker.test.tsx` holds it to asking for neither more nor less.
describe("the name a picked configuration is called", () => {
  function Label(): ReactNode {
    const listed = usePickedTeamLabel("env-a");
    const invited = useInvitedTeamName("env-a");
    return (
      <span data-testid="label">
        {`${listed ?? "none"}/${invited ?? "none"}`}
      </span>
    );
  }

  /** Mounts the label and waits for both reads, so "none" is an answer. */
  async function mountLabel(options: {
    readonly environments: readonly EnvironmentDescriptorV11[];
    readonly invitations: readonly EnvironmentInvitation[];
  }): Promise<void> {
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.list": () => ({ environments: [...options.environments] }),
    });
    answerInvitations(() => ({
      invitations: [...options.invitations],
    }));
    render(<Label />, { wrapper: harness.Wrapper });
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
    });
  }

  it("names a team the list carries by its label, and asks no invitation", async () => {
    await mountLabel({
      environments: [PERSONAL, team("editor")],
      invitations: [],
    });
    expect(await screen.findByText("Acme/none")).toBeTruthy();
  });

  it("names a team that has only invited the person by the invitation", async () => {
    await mountLabel({
      environments: [PERSONAL],
      invitations: [INVITATION],
    });
    expect(await screen.findByText("none/Acme")).toBeTruthy();
  });

  it("names nothing for an id neither the list nor an invitation knows", async () => {
    await mountLabel({ environments: [PERSONAL], invitations: [] });
    expect(await screen.findByText("none/none")).toBeTruthy();
  });
});

describe("the viewer's standing line", () => {
  function mountRole(
    effectiveRole: EnvironmentDescriptorV11["effectiveRole"],
  ): void {
    const harness = mountTeamPage(poolSource(effectiveRole), {
      "environment.list": () => ({
        environments: [PERSONAL, team(effectiveRole)],
      }),
    });
    render(
      <ConfigurationSourceBoundary
        section={null}
        target={{ kind: "team", environmentId: "env-a" }}
      >
        <Probe />
      </ConfigurationSourceBoundary>,
      { wrapper: harness.Wrapper },
    );
  }

  it("stands above a viewer's page, once", async () => {
    mountRole("viewer");
    await screen.findByTestId("probe");
    expect(
      screen.getAllByText("You can see Acme's settings but not change them."),
    ).toHaveLength(1);
  });

  it.each(["admin", "editor"] as const)(
    "says nothing to %s, who can change the settings",
    async (role) => {
      mountRole(role);
      await screen.findByTestId("probe");
      expect(screen.queryByText(/but not change them/)).toBeNull();
    },
  );

  it("says nothing on Personal, which its owner changes", async () => {
    const harness = mountTeamPage(poolSource("owner"), {
      "environment.list": () => ({ environments: [PERSONAL] }),
    });
    render(
      <ConfigurationSourceBoundary target={{ kind: "personal" }} section={null}>
        <Probe />
      </ConfigurationSourceBoundary>,
      { wrapper: harness.Wrapper },
    );
    await screen.findByTestId("probe");
    expect(screen.queryByText(/but not change them/)).toBeNull();
  });
});

describe("configuration access after the team-computer lift", () => {
  async function expectEditableAdmin(): Promise<void> {
    const probe = await screen.findByTestId("configuration-permission-probe");
    expect(probe.getAttribute("data-effective-role")).toBe("admin");
    expect(probe.getAttribute("data-provider-handle")).toBe("handle-a");
    expect(probe.getAttribute("data-can-edit")).toBe("true");
    expect(screen.queryByText(/but not change them/)).toBeNull();
  }

  it("keeps a team admin editable on a team-owned physical remote host", async () => {
    mountConfigurationPermissionBoundary({
      target: { kind: "team", environmentId: "env-a" },
      environments: [PERSONAL, team("admin")],
      activeHost: TEAM_OWNED_PHYSICAL_HOST,
    });

    await expectEditableAdmin();
  });

  it("closes the configuration gate after the cached Admin role read fails", async () => {
    const failEnvironmentList = { current: false };
    const queryClient = mountConfigurationPermissionBoundary({
      target: { kind: "team", environmentId: "env-a" },
      environments: [PERSONAL, team("admin")],
      activeHost: TEAM_OWNED_PHYSICAL_HOST,
      failEnvironmentList,
    });
    const probe = await screen.findByTestId("configuration-permission-probe");
    expect(probe.getAttribute("data-effective-role")).toBe("admin");
    expect(probe.getAttribute("data-can-edit")).toBe("true");
    const listQuery = queryClient
      .getQueryCache()
      .getAll()
      .find((query) => query.queryKey.includes("environment.list"));
    if (listQuery === undefined)
      throw new Error("environment list was not read");

    failEnvironmentList.current = true;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: listQuery.queryKey });
    });

    await waitFor(() => expect(listQuery.state.status).toBe("error"));
    expect(probe.getAttribute("data-can-edit")).toBe("false");
    // The role is unknown, not lost: the page says the read failed.
    expect(
      await screen.findByText("Couldn't read these settings."),
    ).toBeTruthy();
    expect(
      screen.queryByText("You can see Acme's settings but not change them."),
    ).toBeNull();
  });

  it("makes the approval policy read-only when its cached Admin role read fails", async () => {
    const failEnvironmentList = { current: false };
    const queryClient = mountConfigurationPermissionBoundary({
      target: { kind: "team", environmentId: "env-a" },
      environments: [PERSONAL, team("admin")],
      activeHost: TEAM_OWNED_PHYSICAL_HOST,
      failEnvironmentList,
      handlers: {
        "environment.configuration.items": () => ({
          items: [
            configurationItem({
              kind: "auto_policy",
              key: "policy",
              value: { body: "Allow reads" },
              revision: 3,
            }),
          ],
        }),
      },
      children: <TeamPermissions>{null}</TeamPermissions>,
    });

    // An editable CodeMirror draws no `aria-readonly`; it is drawn only once
    // the editor is read-only.
    await waitFor(() => {
      const editor = screen.getByRole("textbox", { name: "Approval policy" });
      expect(editor.getAttribute("contenteditable")).toBe("true");
      expect(editor.hasAttribute("aria-readonly")).toBe(false);
    });
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    const listQuery = queryClient
      .getQueryCache()
      .getAll()
      .find((query) => query.queryKey.includes("environment.list"));
    if (listQuery === undefined)
      throw new Error("environment list was not read");

    failEnvironmentList.current = true;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: listQuery.queryKey });
    });

    await waitFor(() => expect(listQuery.state.status).toBe("error"));
    await waitFor(() =>
      expect(
        screen
          .getByRole("textbox", { name: "Approval policy" })
          .getAttribute("aria-readonly"),
      ).toBe("true"),
    );
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("keeps Personal's owner editable on the user's physical remote host", async () => {
    mountConfigurationPermissionBoundary({
      target: { kind: "personal" },
      environments: [PERSONAL],
      activeHost: PERSONAL_PHYSICAL_HOST,
    });

    const probe = await screen.findByTestId("configuration-permission-probe");
    expect(probe.getAttribute("data-effective-role")).toBe("owner");
    expect(probe.getAttribute("data-can-edit")).toBe("true");
    expect(screen.queryByText(/but not change them/)).toBeNull();
  });

  it("keeps a team admin editable on a team sandbox", async () => {
    mountConfigurationPermissionBoundary({
      target: { kind: "team", environmentId: "env-a" },
      environments: [PERSONAL, team("admin")],
      activeHost: TEAM_OWNED_SANDBOX_HOST,
    });

    await expectEditableAdmin();
  });

  it("keeps a team admin editable on this user's local host", async () => {
    mountConfigurationPermissionBoundary({
      target: { kind: "team", environmentId: "env-a" },
      environments: [PERSONAL, team("admin")],
      activeHost: mockLocalHostEntry,
    });

    await expectEditableAdmin();
  });
});

describe("configuration access while this computer's owner is being read", () => {
  it("keeps Personal read-only while the registry is pending", async () => {
    mountOwnershipConsumers(
      () => new Promise<HostListResponse | null>(() => undefined),
    );

    await expectOwnershipConsumers({
      personalEditable: false,
    });
  });

  it("keeps Personal read-only after a cold registry failure", async () => {
    mountOwnershipConsumers(() =>
      Promise.reject(new Error("registry unavailable")),
    );

    await expectOwnershipConsumers({
      personalEditable: false,
    });
  });

  it("opens Personal for its owner once the registry says this is Personal", async () => {
    mountOwnershipConsumers(() => Promise.resolve({ hosts: [] }));

    await expectOwnershipConsumers({
      personalEditable: true,
    });
  });

  it("keeps Personal read-only on a team-owned computer while team settings follow the role", async () => {
    mountOwnershipConsumers(() =>
      Promise.resolve({ hosts: [LOCAL_TEAM_HOST_REGISTRY_ROW] }),
    );

    await expectOwnershipConsumers({
      personalEditable: false,
    });
  });

  it("keeps Personal read-only when the answered registry omits physical L while the window follows Personal R", async () => {
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.list": () => ({ environments: [PERSONAL] }),
    });
    let registeredHosts: HostListResponse = {
      hosts: [
        {
          ...LOCAL_TEAM_HOST_REGISTRY_ROW,
          kind: "personal",
          owner: PERSONAL_OWNER,
        },
      ],
    };
    harness.auth.fetchRegisteredHosts = () => Promise.resolve(registeredHosts);
    const physicalSnapshot: LocalHostSnapshot = {
      hostId: mockLocalHostEntry.hostId,
      websocketUrl: "ws://127.0.0.1:4917/rpc",
      version: "1.2.3",
      pid: 4242,
      systemHostName: "physical-host-l",
      displayName: "This computer",
      availability: "available",
    };
    const physicalRunner = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "https://authn.traycer.invalid",
      localHost: physicalSnapshot,
      hosts: [PERSONAL_PHYSICAL_HOST],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: true,
      traycerCli: undefined,
    });
    const physicalDirectory = new HostDirectoryService({
      runnerHost: physicalRunner,
      remoteFetcher: () =>
        Promise.resolve({ kind: "hosts", entries: [PERSONAL_PHYSICAL_HOST] }),
      onRegistryPollTick: null,
      authContextId: null,
      credentialGeneration: null,
      localHostIdSeeder: () => Promise.resolve(null),
    });
    physicalHostDirectories.push(physicalDirectory);
    await physicalDirectory.start();
    expect(physicalDirectory.getLocalHostId()).toBe(mockLocalHostEntry.hostId);
    const remoteClient = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(harness.queryClient),
      findHostById: (hostId) =>
        hostId === PERSONAL_PHYSICAL_HOST.hostId
          ? PERSONAL_PHYSICAL_HOST
          : null,
      messenger: harness.messenger,
    });
    remoteClient.setRequestContext(
      createRequestContextFixture({ origin: "renderer" }),
    );
    teamHostBoundary.client = remoteClient.createRequester(
      PERSONAL_PHYSICAL_HOST,
    );
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-me", username: "user-me" },
    });
    expect(requireTeamHostClient().getActiveHostId()).toBe(
      PERSONAL_PHYSICAL_HOST.hostId,
    );
    const wrapper = (props: { readonly children: ReactNode }) => (
      <harness.Wrapper>
        <RunnerHostProvider runnerHost={physicalRunner}>
          <PhysicalHostDirectoryProvider directory={physicalDirectory}>
            {props.children}
          </PhysicalHostDirectoryProvider>
        </RunnerHostProvider>
      </harness.Wrapper>
    );
    render(
      <ConfigurationSourceBoundary
        target={{ kind: "personal" }}
        section="agent-memories"
      >
        <ConfigurationPermissionProbe />
      </ConfigurationSourceBoundary>,
      { wrapper },
    );

    const probe = await screen.findByTestId("configuration-permission-probe");
    await waitFor(() =>
      expect(probe.getAttribute("data-can-edit")).toBe("true"),
    );
    expect(requireTeamHostClient().getActiveHostId()).toBe(
      PERSONAL_PHYSICAL_HOST.hostId,
    );

    registeredHosts = { hosts: [] };
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: authQueryKeys.registeredHosts(harness.auth, "user-me"),
      });
    });

    await waitFor(() =>
      expect(
        harness.queryClient.getQueryData(
          authQueryKeys.registeredHosts(harness.auth, "user-me"),
        ),
      ).toEqual({ hosts: [] }),
    );
    expect(physicalDirectory.getLocalHostId()).toBe(mockLocalHostEntry.hostId);
    expect(requireTeamHostClient().getActiveHostId()).toBe(
      PERSONAL_PHYSICAL_HOST.hostId,
    );
    await waitFor(() =>
      expect(probe.getAttribute("data-can-edit")).toBe("false"),
    );
    expect(
      screen.getByText("You can see Personal's settings but not change them."),
    ).toBeTruthy();
  });
});
