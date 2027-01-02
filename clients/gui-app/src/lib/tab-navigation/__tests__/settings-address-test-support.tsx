/**
 * What the suites of a Settings address that names an account share: the real
 * router, tab navigation controller, route bridge, system modal and Settings
 * panel. A suite mocks `@/lib/host` to the credits auth fixture itself.
 */
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  type RouterHistory,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { expect, vi } from "vitest";
import {
  DESKTOP_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";
import {
  creditsAuth,
  makeCreditsQueryClient,
} from "@/components/settings/panels/__tests__/credits-auth-fixture";
import {
  listCreditsEnvironments,
  resetEnvironmentPick,
  type ListedTeam,
} from "@/components/settings/panels/__tests__/credits-environment-fixture";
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
import { useSettingsScopeStore } from "@/stores/settings/settings-scope-store";
import * as DesktopTabsPersistence from "@/stores/tabs/desktop-tabs-persistence";
import { tabItemId } from "@/stores/tabs/layout";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  setSystemModalsAvailable,
  setSystemTabModalApi,
} from "@/stores/tabs/system-tab-modal-bridge";
import type { SystemTabModalApi } from "@/stores/tabs/use-system-tab-modal";
import { SettingsShell } from "./settings-address-test-shell";

export const ACME: ListedTeam = {
  teamId: "abcdef11-1111-4111-8111-111111111111",
  environmentId: "env-acme",
  label: "acme",
};
export const BETA: ListedTeam = {
  teamId: "22222222-2222-4222-8222-222222222222",
  environmentId: "env-beta",
  label: "beta",
};
export const STRANGER: ListedTeam = {
  teamId: "33333333-3333-4333-8333-333333333333",
  environmentId: "env-gamma",
  label: "gamma",
};

export const NO_ACCESS = "You don't have access to the requested team.";
export const BETA_PICK = {
  kind: "team",
  environmentId: BETA.environmentId,
} as const;

export const shell: {
  modal: SystemTabModalApi | null;
  promote: ((onRejected: () => void) => void) | null;
} = { modal: null, promote: null };

const PHONE_SECTIONS: Readonly<Record<string, SettingsSectionId>> = {
  "/settings/mcp-servers": "mcp-servers",
  "/settings/sandboxes": "sandboxes",
  "/settings/usage": "usage",
  "/settings/credits": "credits",
};

function holdModal(
  modal: SystemTabModalApi,
  promote: ((onRejected: () => void) => void) | null,
): void {
  shell.modal = modal;
  shell.promote = promote;
}

/**
 * The app's router over these addresses, where Settings draws the real page for
 * the sections in `draws` and one line for any other.
 */
export function addressRouter(draws: ReadonlySet<SettingsSectionId>) {
  function openRouterOn(history: RouterHistory) {
    const rootRoute = createRootRoute({
      validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
      component: () => (
        <SettingsShell
          draws={draws}
          pages={PHONE_SECTIONS}
          onModal={holdModal}
        />
      ),
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren(
        ["/task/$epicId/$tabId", ...Object.keys(PHONE_SECTIONS)].map((path) =>
          createRoute({ getParentRoute: () => rootRoute, path }),
        ),
      ),
      history,
    });
    const queryClient: QueryClient = makeCreditsQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    return { router, queryClient };
  }

  function openRouter(entries: ReadonlyArray<string>) {
    return openRouterOn(
      createMemoryHistory({
        initialEntries: [...entries],
        initialIndex: entries.length - 1,
      }),
    );
  }

  return { openRouter, openRouterOn };
}

export function seedTask(): string {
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

export function signInWith(teams: readonly ListedTeam[]): void {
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

export function pick() {
  return useSettingsEnvironmentPickStore.getState().pick;
}

/** Holds the environment list until the returned release. */
export function holdEnvironmentList(): () => void {
  const held = Promise.withResolvers<void>();
  const listed = creditsAuth.listEnvironments.getMockImplementation();
  if (listed === undefined) throw new Error("No environment list is set.");
  creditsAuth.listEnvironments.mockImplementation(async () => {
    await held.promise;
    return listed();
  });
  return () => held.resolve();
}

/** The account's teams become `teams`, and the environment list says so. */
export async function teamsBecome(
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

export function resetSettingsAddress(): void {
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
  shell.promote = null;
  creditsAuth.teamTransport.mockReset();
  creditsAuth.listEnvironments.mockReset();
  creditsAuth.summaryTransport.mockReset();
  listCreditsEnvironments(creditsAuth, [ACME, BETA]);
  resetEnvironmentPick();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  signInWith([ACME, BETA]);
}

export function endSettingsAddress(): void {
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
}
