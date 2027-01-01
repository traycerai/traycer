/**
 * The computer, account and usage reads that the real Settings rail and the
 * Appearance page make, each answered as "nothing yet", for a suite
 * about where Settings opens. Imported first by each such suite, before
 * anything that loads the page, so the mocks are in place when it loads.
 */
import type { ReactNode } from "react";
import { vi } from "vitest";
import {
  DESKTOP_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";
import { epicPathname } from "@/lib/routes";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useAppearancePageStore } from "@/stores/settings/appearance-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { tabItemId } from "@/stores/tabs/layout";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { useTabsStore } from "@/stores/tabs/store";

vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const useHostScope = () => hostScopeFixture({ client: null });
  return {
    useHostScope,
    useHostScopeFor: useHostScope,
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
    },
    usePersonalHostScope: useHostScope,
  };
});
vi.mock("@/hooks/environment/use-registered-host-environment-statuses", () => ({
  useRegisteredHostEnvironmentStatuses: () => ({
    statuses: new Map(),
    failedHostIds: new Set(),
  }),
}));
vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersions: () => new Map(),
}));
vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => ({
    useHostsRunningPersonal: () => ({
      hosts: [],
      state: "ready",
      retry: () => undefined,
    }),
    useHostsRunningConfiguration: () => ({
      hosts: [],
      state: "loading",
      retry: () => undefined,
    }),
    useHostsRunningConfigurationRead: () => ({
      membership: {
        hosts: [],
        state: "loading",
        retry: () => undefined,
      },
      listed: undefined,
      listEntryHash: null,
    }),
  }),
);
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({ data: undefined }),
}));
vi.mock("@/components/settings/move-sheet", () => ({ MoveSheet: () => null }));
vi.mock("@/components/settings/environment/team-pick-label", () => ({
  usePickedTeamLabel: () => null,
  usePickedTeam: () => null,
}));
vi.mock("@/components/settings/skill-store/skills-sidebar-count", () => ({
  SkillsSidebarCount: () => null,
}));
vi.mock("@/components/settings/host-scope/add-host-dialog", () => ({
  AddHostDialog: () => null,
}));
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHostsPollLiveness: () => undefined,
}));
vi.mock("@/hooks/environment/use-host-environment-labels", () => ({
  useHostEnvironmentLabelResolver: () => () => null,
}));
vi.mock("@/hooks/host/use-fleet-update-views", async () => {
  const { UNKNOWN_FLEET_UPDATE_VIEW } =
    await import("@/lib/host/fleet-update/fleet-update-view");
  return { useFleetUpdateViews: () => () => UNKNOWN_FLEET_UPDATE_VIEW };
});
vi.mock("@/components/hosts/sandbox-balance-banner", () => ({
  SandboxBalanceBanner: () => null,
}));
vi.mock("@/components/settings/environment/environment-pick-upkeep", () => ({
  EnvironmentPickUpkeep: () => null,
}));
vi.mock("@/components/settings/environment/local-move-page", () => ({
  LocalMovePageOr: (props: { readonly children: ReactNode }) => props.children,
}));
vi.mock("@/lib/appearance/curated-wallpapers", () => ({
  fetchCuratedWallpaperManifest: () => Promise.resolve([]),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => null,
}));
vi.mock(
  "@/components/layout-editor/inspector/provider-limit-windows",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/layout-editor/inspector/provider-limit-windows")
    >()),
    ProviderLimitWindowsReader: (props: {
      readonly children: (limits: {
        windows: ReadonlyArray<never>;
        drawnKeys: ReadonlyArray<never>;
      }) => ReactNode;
    }) => props.children({ windows: [], drawnKeys: [] }),
    LayoutUsageProvider: (props: { readonly children: ReactNode }) =>
      props.children,
  }),
);

/** A desktop-wide window with nothing saved or open: for `beforeEach`. */
export function resetSettingsPage(): void {
  window.localStorage.clear();
  setWindowWidth(DESKTOP_WIDTH);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useSettingsSectionStore.setState({ section: null });
  useAppearancePageStore.getState().reset();
  useSettingsSearchStore.setState({
    pendingReveal: null,
    handoffPending: false,
    query: "",
  });
}

/** For `afterEach`, once the page is unmounted. */
export function restoreSettingsPage(): void {
  restoreWindowWidth();
  Reflect.deleteProperty(Element.prototype, "checkVisibility");
}

/** Opens one task in the strip and answers its path. */
export function openTaskTab(): string {
  const { ref, path } = addTask("epic-a");
  useTabsStore.setState({
    version: 2,
    items: [{ kind: "tab", id: tabItemId(ref), ref }],
    activeItemId: tabItemId(ref),
    stripOrder: [ref],
    systemTabs: { history: null, settings: null },
  });
  return path;
}

/** A task the canvas knows, for a suite that lays the strip out itself. */
export function addTask(epicId: string): {
  readonly ref: { readonly kind: "epic"; readonly id: string };
  readonly path: string;
} {
  const tabId = useEpicCanvasStore.getState().openEpicTab(epicId, epicId);
  return {
    ref: { kind: "epic", id: tabId },
    path: epicPathname({ epicId, tabId }),
  };
}
