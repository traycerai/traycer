/**
 * `/settings/mcp-servers?account=` and `#github` through the real router, tab
 * navigation controller, route bridge, system modal and Settings panel: the
 * address asks Connectors for an account and a row, and both leave it.
 */
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  useRouterState,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DESKTOP_WIDTH,
  PHONE_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import {
  creditsAuth,
  makeCreditsQueryClient,
  useCreditsAuthFixture,
} from "@/components/settings/panels/__tests__/credits-auth-fixture";
import {
  listCreditsEnvironments,
  pickPersonal,
  pickTeam,
  resetEnvironmentPick,
  type ListedTeam,
} from "@/components/settings/panels/__tests__/credits-environment-fixture";
import { SettingsPanelForSection } from "@/components/settings/settings-modal-content";
import { settingsEnvironmentListKey } from "@/hooks/environment/use-environment-list-query";
import { epicPathname } from "@/lib/routes";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import {
  __resetTabNavigationControllerForTesting,
  __resetTabNavigationHydrationForTesting,
} from "@/lib/tab-navigation";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  useSettingsScopeStore,
  useSettingsVisit,
} from "@/stores/settings/settings-scope-store";
import * as DesktopTabsPersistence from "@/stores/tabs/desktop-tabs-persistence";
import { tabItemId } from "@/stores/tabs/layout";
import { useSettingsSectionDeparture } from "@/stores/tabs/settings-open-intent-store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  setSystemModalsAvailable,
  setSystemTabModalApi,
} from "@/stores/tabs/system-tab-modal-bridge";
import {
  useSystemPageBecomesModal,
  useSystemTabModalController,
  type SystemTabModalApi,
} from "@/stores/tabs/use-system-tab-modal";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => useCreditsAuthFixture(),
  useHostBinding: () => ({ auth: useCreditsAuthFixture() }),
}));
// The page is a line that names the account it is drawn for.
vi.mock(
  "@/components/settings/environment/environment-mcp-servers",
  async () => {
    const { useEnvironmentPick } =
      await import("@/stores/settings/settings-environment-pick-store");
    const { environmentPickValue } =
      await import("@/lib/settings-environment-pages");
    return {
      McpServersSettingsPanel: function ConnectorsLine() {
        return (
          <p>Connectors of {environmentPickValue(useEnvironmentPick())}</p>
        );
      },
    };
  },
);
// The Personal page's source frame and the picker's upkeep read computers,
// which have their own suites; neither chooses the account asked for.
vi.mock("@/components/settings/personal/personal-page-frame", () => ({
  PersonalPageFrame: (props: { readonly children: ReactNode }): ReactNode =>
    props.children,
  PersonalPageHeaderStatus: () => null,
}));
vi.mock("@/components/settings/environment/environment-pick-upkeep", () => ({
  EnvironmentPickUpkeep: () => null,
}));
// What the move offer of a computer in no environment reads of that computer.
vi.mock("@/components/settings/host-scope/use-host-scope", async (original) => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    ...(await original<
      typeof import("@/components/settings/host-scope/use-host-scope")
    >()),
    usePersonalHostScope: () =>
      hostScopeFixture({ status: "following", hostId: "host-lab" }),
  };
});
vi.mock("@/hooks/host/use-host-lease", () => ({
  useHostLease: () => null,
}));
vi.mock("@/components/settings/move/use-move-progress", () => ({
  useMoveProgress: () => null,
}));
vi.mock(
  "@/components/settings/host-scope/host-scope-gate",
  async (original) => ({
    ...(await original<
      typeof import("@/components/settings/host-scope/host-scope-gate")
    >()),
    HostMinimumVersionGate: (props: {
      readonly children: ReactNode;
    }): ReactNode => props.children,
  }),
);

const ACME: ListedTeam = {
  teamId: "abcdef11-1111-4111-8111-111111111111",
  environmentId: "env-acme",
  label: "acme",
};
const BETA: ListedTeam = {
  teamId: "22222222-2222-4222-8222-222222222222",
  environmentId: "env-beta",
  label: "beta",
};
const STRANGER: ListedTeam = {
  teamId: "33333333-3333-4333-8333-333333333333",
  environmentId: "env-gamma",
  label: "gamma",
};

const NO_ACCESS = "You don't have access to the requested team.";
const CONNECTORS = "/settings/mcp-servers";
const PAGE_LINE = /^Connectors of /;
const PERSONAL_LINE = "Connectors of personal";
const ACME_LINE = `Connectors of team:${ACME.environmentId}`;
const BETA_LINE = `Connectors of team:${BETA.environmentId}`;
const BETA_PICK = { kind: "team", environmentId: BETA.environmentId } as const;

const shell: { modal: SystemTabModalApi | null } = { modal: null };

function SettingsBody(props: {
  readonly section: SettingsSectionId;
}): ReactNode {
  return props.section === "mcp-servers" ? (
    <SettingsPanelForSection section="mcp-servers" />
  ) : (
    <p>Another settings page</p>
  );
}

function ModalBody(props: {
  readonly section: SettingsSectionId | null;
}): ReactNode {
  useSettingsSectionDeparture(props.section);
  return (
    <div data-testid="settings-modal">
      <SettingsBody section={props.section ?? "general"} />
    </div>
  );
}

const PHONE_SECTIONS: Readonly<Record<string, SettingsSectionId>> = {
  [CONNECTORS]: "mcp-servers",
  "/settings/usage": "usage",
  "/settings/credits": "credits",
};

/** The phone's Settings page, mounted only while a Settings route is shown. */
function PhoneSettings(props: {
  readonly section: SettingsSectionId;
}): ReactNode {
  useSettingsSectionDeparture(props.section);
  return <SettingsBody section={props.section} />;
}

function Shell(): ReactNode {
  useSystemPageBecomesModal();
  const modal = useSystemTabModalController();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  let surface: "modal" | "route" | null = null;
  if (modal.active?.kind === "settings") surface = "modal";
  else if (pathname.startsWith("/settings/")) surface = "route";
  useSettingsVisit(surface);
  useEffect(() => {
    shell.modal = modal;
    setSystemTabModalApi(modal);
    return () => setSystemTabModalApi(null);
  }, [modal]);
  const phoneSection =
    window.innerWidth === PHONE_WIDTH ? PHONE_SECTIONS[pathname] : undefined;
  return (
    <>
      <TabNavigationRouteBridge />
      {modal.active?.kind === "settings" ? (
        <ModalBody section={modal.active.section} />
      ) : null}
      {phoneSection === undefined ? null : (
        <PhoneSettings section={phoneSection} />
      )}
      <Outlet />
    </>
  );
}

function openRouter(entries: ReadonlyArray<string>) {
  const rootRoute = createRootRoute({
    validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
    component: Shell,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren(
      ["/task/$epicId/$tabId", ...Object.keys(PHONE_SECTIONS)].map((path) =>
        createRoute({ getParentRoute: () => rootRoute, path }),
      ),
    ),
    history: createMemoryHistory({
      initialEntries: [...entries],
      initialIndex: entries.length - 1,
    }),
  });
  const queryClient: QueryClient = makeCreditsQueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, queryClient };
}

function seedTask(): string {
  const tabId = useEpicCanvasStore.getState().openEpicTab("epic-a", "A");
  const ref = { kind: "epic" as const, id: tabId };
  useTabsStore.setState({
    version: 2,
    items: [{ kind: "tab", id: tabItemId(ref), ref }],
    activeItemId: tabItemId(ref),
    stripOrder: [ref],
    systemTabs: { history: null, settings: null },
  });
  return epicPathname({ epicId: "epic-a", tabId });
}

function connectorsAddress(account: string): string {
  return `${CONNECTORS}?account=${account}`;
}

function signInWith(teams: readonly ListedTeam[]): void {
  useAuthStore.getState().setSignedIn(
    { userId: "u1", userName: "Ada", email: "ada@example.com" },
    { userId: "u1", username: "ada" },
    teams.map((team) => ({
      teamId: team.teamId,
      slug: team.label,
      avatarUrl: null,
    })),
  );
}

function pick() {
  return useSettingsEnvironmentPickStore.getState().pick;
}

/** The account's teams become `teams`, and the environment list says so. */
async function teamsBecome(
  queryClient: QueryClient,
  teams: readonly ListedTeam[],
): Promise<void> {
  listCreditsEnvironments(creditsAuth, teams);
  act(() => signInWith(teams));
  await waitFor(() => {
    expect(
      queryClient.getQueryData(
        settingsEnvironmentListKey(
          "u1",
          useAuthStore.getState().shareableTeams,
        ),
      ),
    ).toMatchObject({
      environments: [
        { environmentId: "env-personal" },
        ...teams.map((team) => ({ environmentId: team.environmentId })),
      ],
    });
    expect(queryClient.isFetching()).toBe(0);
  });
}

beforeEach(() => {
  window.localStorage.clear();
  setWindowWidth(DESKTOP_WIDTH);
  setSystemModalsAvailable(true);
  vi.spyOn(
    DesktopTabsPersistence,
    "consumeDesktopRestoredRoute",
  ).mockReturnValue(null);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsSectionStore.setState({ section: null });
  useSettingsScopeStore.getState().reset();
  __resetTabNavigationControllerForTesting();
  __resetTabNavigationHydrationForTesting();
  shell.modal = null;
  creditsAuth.teamTransport.mockReset();
  creditsAuth.listEnvironments.mockReset();
  creditsAuth.summaryTransport.mockReset();
  listCreditsEnvironments(creditsAuth, [ACME, BETA]);
  resetEnvironmentPick();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  signInWith([ACME, BETA]);
});

afterEach(() => {
  cleanup();
  setSystemTabModalApi(null);
  setSystemModalsAvailable(false);
  restoreWindowWidth();
  vi.restoreAllMocks();
  useSettingsScopeStore.getState().reset();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsSectionStore.setState({ section: null });
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  __resetTabNavigationControllerForTesting();
});

const WIDTHS = [
  { surface: "modal", width: DESKTOP_WIDTH },
  { surface: "page", width: PHONE_WIDTH },
] as const;

describe.each(WIDTHS)("a Connectors address as the $surface", ({ width }) => {
  beforeEach(() => setWindowWidth(width));

  it.each([
    {
      account: "personal",
      saved: ACME,
      line: PERSONAL_LINE,
      picked: { kind: "personal" },
    },
    {
      account: ACME.teamId,
      saved: null,
      line: ACME_LINE,
      picked: { kind: "team", environmentId: ACME.environmentId },
    },
  ])(
    "shows $account, moves the picker there and drops the parameter",
    async ({ account, saved, line, picked }) => {
      if (saved !== null) pickTeam(saved);
      const { router } = openRouter([seedTask(), connectorsAddress(account)]);

      expect(await screen.findByText(line)).toBeTruthy();
      expect(pick()).toEqual(picked);
      expect(router.state.location.search).not.toHaveProperty("account");
    },
  );

  it("says there is no access to a team the person is not in, and keeps the saved pick", async () => {
    pickTeam(BETA);
    const { router } = openRouter([
      seedTask(),
      connectorsAddress(STRANGER.teamId),
    ]);

    expect(await screen.findByText(NO_ACCESS)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText(PAGE_LINE)).toBeNull();
    expect(pick()).toEqual(BETA_PICK);
    expect(router.state.location.search).not.toHaveProperty("account");
  });
});

describe("a Connectors address", () => {
  it("opens the team it names in capitals", async () => {
    openRouter([seedTask(), connectorsAddress(ACME.teamId.toUpperCase())]);

    expect(await screen.findByText(ACME_LINE)).toBeTruthy();
    expect(pick()).toEqual({
      kind: "team",
      environmentId: ACME.environmentId,
    });
  });

  it("says a team that goes away was left, and shows no other account's page", async () => {
    const { queryClient } = openRouter([
      seedTask(),
      connectorsAddress(ACME.teamId),
    ]);
    expect(await screen.findByText(ACME_LINE)).toBeTruthy();

    await teamsBecome(queryClient, [BETA]);

    expect(await screen.findByText("You're no longer in acme.")).toBeTruthy();
    expect(screen.queryByText(PAGE_LINE)).toBeNull();
  });

  it.each([
    { team: ACME, name: "acme", line: ACME_LINE },
    { team: STRANGER, name: "the requested team", line: null },
  ])(
    "says $name's connectors can't be read when the list fails, and reads again on Retry",
    async ({ team, name, line }) => {
      pickTeam(BETA);
      creditsAuth.listEnvironments.mockResolvedValue({ kind: "no_response" });
      openRouter([seedTask(), connectorsAddress(team.teamId)]);

      expect(
        await screen.findByText(`Couldn't read ${name}'s connectors.`),
      ).toBeTruthy();
      expect(screen.queryByText(PAGE_LINE)).toBeNull();
      expect(pick()).toEqual(BETA_PICK);

      listCreditsEnvironments(creditsAuth, [ACME, BETA]);
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));

      expect(await screen.findByText(line ?? NO_ACCESS)).toBeTruthy();
    },
  );

  it("drops a value that names no account and shows the saved pick's page", async () => {
    pickTeam(BETA);
    const { router } = openRouter([seedTask(), connectorsAddress("acme")]);

    expect(await screen.findByText(BETA_LINE)).toBeTruthy();
    expect(pick()).toEqual(BETA_PICK);
    expect(router.state.location.search).not.toHaveProperty("account");
    expect(useSettingsScopeStore.getState().connectors).toBeNull();
  });

  it("lets a later pick win, and Back and Forward do not ask again", async () => {
    setWindowWidth(PHONE_WIDTH);
    const taskPath = seedTask();
    const { router } = openRouter([taskPath, connectorsAddress(ACME.teamId)]);
    expect(await screen.findByText(ACME_LINE)).toBeTruthy();

    act(() => pickPersonal());
    expect(await screen.findByText(PERSONAL_LINE)).toBeTruthy();
    act(() => router.history.back());
    await waitFor(() => expect(router.state.location.pathname).toBe(taskPath));
    act(() => router.history.forward());

    expect(await screen.findByText(PERSONAL_LINE)).toBeTruthy();
    expect(pick()).toEqual({ kind: "personal" });
    expect(screen.queryByText(ACME_LINE)).toBeNull();
  });
});

describe.each(WIDTHS)(
  "after no access was said, as the $surface",
  ({ width }) => {
    beforeEach(() => {
      setWindowWidth(width);
      pickTeam(BETA);
    });

    async function openRefused() {
      const taskPath = seedTask();
      const opened = openRouter([taskPath, connectorsAddress(STRANGER.teamId)]);
      expect(await screen.findByText(NO_ACCESS)).toBeTruthy();
      return { ...opened, taskPath };
    }

    async function showSection(
      navigate: (href: string) => Promise<void>,
      section: "usage" | "mcp-servers",
    ): Promise<void> {
      if (width === PHONE_WIDTH) {
        await act(() => navigate(`/settings/${section}`));
      } else {
        act(() => shell.modal?.setSection(section));
      }
    }

    async function expectSavedPage(queryClient: QueryClient): Promise<void> {
      expect(await screen.findByText(BETA_LINE)).toBeTruthy();
      expect(screen.queryByText(NO_ACCESS)).toBeNull();
      // The team turns up in the list: nothing may move the picker to it.
      await teamsBecome(queryClient, [ACME, BETA, STRANGER]);
      expect(screen.getByText(BETA_LINE)).toBeTruthy();
      expect(pick()).toEqual(BETA_PICK);
    }

    it("shows the saved pick's page after another section and back", async () => {
      const { router, queryClient } = await openRefused();
      const navigate = (href: string) => router.navigate({ href });

      await showSection(navigate, "usage");
      expect(await screen.findByText("Another settings page")).toBeTruthy();
      await showSection(navigate, "mcp-servers");

      await expectSavedPage(queryClient);
    });

    it("shows the saved pick's page after Settings is closed and opened again", async () => {
      const { router, queryClient, taskPath } = await openRefused();

      if (width === PHONE_WIDTH) {
        await act(() => router.navigate({ href: taskPath }));
      } else {
        act(() => shell.modal?.close());
      }
      await waitFor(() => expect(screen.queryByText(NO_ACCESS)).toBeNull());
      await act(() => router.navigate({ href: CONNECTORS }));

      await expectSavedPage(queryClient);
    });

    it("shows the saved pick's page on a plain open of Connectors", async () => {
      const { queryClient } = await openRefused();

      act(() =>
        shell.modal?.openSettings({
          section: "mcp-servers",
          resetToGeneral: false,
          tab: null,
          draft: null,
          hostId: null,
        }),
      );

      await expectSavedPage(queryClient);
    });
  },
);

describe("a Connectors address with a # part", () => {
  it.each(WIDTHS)(
    "takes the account and GitHub's row out of the address ($surface)",
    async ({ width }) => {
      setWindowWidth(width);
      const { router } = openRouter([
        seedTask(),
        `${connectorsAddress(ACME.teamId)}#github`,
      ]);

      expect(await screen.findByText(ACME_LINE)).toBeTruthy();
      expect(router.state.location.search).not.toHaveProperty("account");
      expect(router.state.location.hash).toBe("");
      expect(useSettingsScopeStore.getState().connectors?.catalogueId).toBe(
        "github",
      );
    },
  );

  it.each(WIDTHS)(
    "takes GitHub's row alone and leaves the pick ($surface)",
    async ({ width }) => {
      setWindowWidth(width);
      pickTeam(BETA);
      const { router } = openRouter([seedTask(), `${CONNECTORS}#github`]);

      expect(await screen.findByText(BETA_LINE)).toBeTruthy();
      expect(router.state.location.hash).toBe("");
      expect(useSettingsScopeStore.getState().connectors?.catalogueId).toBe(
        "github",
      );
      expect(pick()).toEqual(BETA_PICK);
    },
  );

  it("takes the account and keeps another # part", async () => {
    setWindowWidth(PHONE_WIDTH);
    const { router } = openRouter([
      seedTask(),
      `${connectorsAddress(ACME.teamId)}#other`,
    ]);

    expect(await screen.findByText(ACME_LINE)).toBeTruthy();
    expect(router.state.location.search).not.toHaveProperty("account");
    expect(router.state.location.hash).toBe("other");
    expect(useSettingsScopeStore.getState().connectors?.catalogueId).toBeNull();
  });

  it("takes nothing from Billing's address", async () => {
    setWindowWidth(PHONE_WIDTH);
    const { router } = openRouter([seedTask(), "/settings/credits#github"]);

    expect(await screen.findByText("Another settings page")).toBeTruthy();
    expect(router.state.location.hash).toBe("github");
    expect(useSettingsScopeStore.getState().connectors).toBeNull();
  });
});

describe("a computer in no environment", () => {
  beforeEach(() => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "host-lab", hostName: "Lab" },
    });
  });

  it("keeps the move offer, and shows Personal's page when an address asks for it", async () => {
    setWindowWidth(PHONE_WIDTH);
    const { router } = openRouter([seedTask(), CONNECTORS]);

    expect(
      await screen.findByRole("button", { name: "Move to Personal" }),
    ).toBeTruthy();
    expect(useSettingsScopeStore.getState().connectors).toBeNull();

    await act(() => router.navigate({ href: connectorsAddress("personal") }));

    expect(await screen.findByText(PERSONAL_LINE)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Move to Personal" }),
    ).toBeNull();
  });
});
