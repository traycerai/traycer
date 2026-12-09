/**
 * The Start page's workspace row browses and prepares folders on its host, so
 * it waits while the host is still starting (`startPageAwaitingHost`).
 */
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HostReadinessControllerContext,
  useHostReadinessController,
} from "@/components/layout/host-readiness-controller-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { HOST_PROGRESS_IDLE_HEADING } from "@/lib/host/host-progress-copy";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import {
  DEFAULT_WORKTREE_BRANCH_PREFIX,
  useSettingsStore,
} from "@/stores/settings/settings-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";
import { useWorktreeIntentMemoryStore } from "@/stores/worktree/worktree-intent-memory-store";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";

interface TestHostClient {
  getActiveHost(): {
    readonly hostId: string;
    readonly label: string;
    readonly kind: "local";
    readonly websocketUrl: string;
    readonly version: string;
    readonly transportDialability: "dialable";
  };
  getActiveHostId(): string;
  getRequestContextUserId(): string;
  getRequestContext(): object;
  request(method: string, payload: unknown): Promise<unknown>;
  requestWithOptions(method: string, payload: unknown): Promise<unknown>;
  onChange(): () => void;
}

const mocks = vi.hoisted(() => {
  const request = vi.fn<(method: string, payload: unknown) => Promise<unknown>>(
    () => Promise.resolve({}),
  );
  const hostClient: TestHostClient = {
    getActiveHost: () => ({
      hostId: "host-home",
      label: "Home Mac",
      kind: "local",
      websocketUrl: "ws://127.0.0.1:4917/rpc",
      version: "0.0.0-test",
      transportDialability: "dialable",
    }),
    getActiveHostId: () => "host-home",
    getRequestContextUserId: () => "user-home",
    getRequestContext: () => ({}),
    request,
    requestWithOptions: (method: string, payload: unknown) =>
      request(method, payload),
    onChange: () => () => undefined,
  };
  return { hostClient, request };
});

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useNavigate: () => () => undefined,
    useRouter: () => ({ state: { location: { pathname: "/" } } }),
    useRouterState: ({
      select,
    }: {
      select: (state: {
        location: { search: Record<string, unknown> };
      }) => unknown;
    }) => select({ location: { search: {} } }),
  };
});

vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({
    openSettings: () => undefined,
    openHistory: () => undefined,
    close: () => undefined,
    setSection: () => undefined,
  }),
}));

vi.mock("@/components/home/home-hero", () => ({
  HomeHero: () => null,
}));

vi.mock("@/components/home/composer/landing-composer", () => ({
  LandingComposer: ({
    workspaceControls,
  }: {
    workspaceControls: (disabled: boolean) => ReactNode;
  }) => <div>{workspaceControls(false)}</div>,
}));

vi.mock("@/components/home/current-tasks-section", () => ({
  CurrentTasksSection: () => null,
}));

vi.mock("@/components/home/host-update-banner", () => ({
  HostUpdateBanner: () => null,
}));

vi.mock("@/components/home/landing-appearance-wallpaper", () => ({
  LandingAppearanceWallpaper: () => null,
}));

vi.mock("@/components/onboarding/first-task-guide", () => ({
  FirstTaskLandingGuide: () => null,
}));

vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => null,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mocks.hostClient,
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-home",
}));

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-home",
  useDerivedEffectiveHostId: () => "host-home",
}));

vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersion: () => null,
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: [
      {
        hostId: "host-home",
        label: "Home Mac",
        kind: "local",
        websocketUrl: "ws://127.0.0.1:4917/rpc",
        version: "0.0.0-test",
        transportDialability: "dialable",
      },
    ],
  }),
}));

vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    useHostOptions: () =>
      hostOptionsFixture({
        hosts: [
          hostScopeOptionFixture({ hostId: "host-home", name: "Home Mac" }),
        ],
        activeHostId: "host-home",
      }),
  };
});

vi.mock("@/lib/host", () => {
  const reads = {
    findById: () => null,
    onChange: () => ({ dispose: () => undefined }),
    getLocalHostId: () => null,
  } satisfies Pick<
    HostDirectoryService,
    "findById" | "onChange" | "getLocalHostId"
  >;
  return {
    useHostBinding: () => ({
      directory: { selectById: vi.fn(), ...reads },
    }),
    useHostClient: () => mocks.hostClient,
    useHostRuntimeClient: () => mocks.hostClient,
  };
});

vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: null }),
}));

vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({ data: undefined }),
}));

vi.mock("@/hooks/workspace/use-workspace-list-recent-workspaces-query", () => ({
  useWorkspaceListRecentWorkspaces: () => ({
    data: { recentWorkspaces: [] },
  }),
  recentWorkspacesQueryKey: (hostId: string | null) => [
    "recent-workspaces",
    hostId,
  ],
}));

vi.mock("@/hooks/worktree/use-worktree-list-by-workspace-paths-query", () => ({
  useWorktreeListByWorkspacePaths: () => ({
    data: { workspaces: [] },
    isFetching: false,
  }),
  useWorktreeListByWorkspacePathsForClient: () => ({
    data: { workspaces: [] },
    isFetching: false,
    isPending: false,
    isLoading: false,
  }),
}));

vi.mock("@/hooks/host/use-host-queries", () => ({
  useHostQueries: () => [],
  useHostQueriesWithResponseMap: () => new Map(),
}));

vi.mock("@/hooks/workspace/use-workspace-folder-actions", () => ({
  preparedWorkspaceFolderToWorkspaceFolderInfo: (
    folder: {
      readonly workspacePath: string;
      readonly workspaceName: string;
      readonly repoIdentifier: null;
    },
    hostId: string | null,
  ) => ({
    path: folder.workspacePath,
    name: folder.workspaceName,
    repoIdentifier: folder.repoIdentifier,
    hostId,
  }),
  useWorkspaceFolderActions: () => ({
    pickAndPrepareFolders: () => Promise.resolve(null),
  }),
  useWorkspaceFolderActionsForClient: () => ({
    pickAndPrepareFolders: () => Promise.resolve(null),
  }),
}));

import { LandingDraftSurface } from "@/components/home/landing-draft-surface";

function WindowHostLatches(props: {
  readonly startPageAwaitingHost: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const base = useHostReadinessController();
  return (
    <HostReadinessControllerContext.Provider
      value={{
        ...base,
        startPageAwaitingHost: props.startPageAwaitingHost,
        hasBeenDefaultHostReady: !props.startPageAwaitingHost,
      }}
    >
      {props.children}
    </HostReadinessControllerContext.Provider>
  );
}

function surfaceScene(
  queryClient: QueryClient,
  startPageAwaitingHost: boolean,
): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={0}>
        <WindowHostLatches startPageAwaitingHost={startPageAwaitingHost}>
          <LandingDraftSurface />
        </WindowHostLatches>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

let activeQueryClient: QueryClient | null = null;

function createTestQueryClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  activeQueryClient = client;
  return client;
}

function disabledTooltipTarget(button: HTMLElement): HTMLElement {
  const wrapper = button.parentElement;
  if (wrapper === null) throw new Error("expected tooltip wrapper span");
  return wrapper;
}

function resetStores(): void {
  useAuthStore.getState().setSignedOut();
  useInitialChatHandoffStore.getState().resetForTests();
  useComposerRunSettingsStore.getState().resetForTests();
  draftRuntimeRegistry.resetForTesting();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useLandingPanelStore.getState().resetForTests();
  useWorkspaceFoldersStore.setState({ byHost: {} });
  useWorktreeIntentMemoryStore.getState().resetForTests();
  useWorktreeIntentStagingStore.getState().resetForTests();
  useSettingsStore.setState({
    worktreeBranchPrefix: DEFAULT_WORKTREE_BRANCH_PREFIX,
  });
  window.localStorage.clear();
}

beforeEach(() => {
  resetStores();
});

afterEach(() => {
  cleanup();
  activeQueryClient?.clear();
  activeQueryClient = null;
  resetStores();
  mocks.request.mockReset();
  mocks.request.mockImplementation(() => Promise.resolve({}));
});

describe("LandingDraftSurface real HostWorkspaceSelector while the Start page waits", () => {
  it("disables the host switcher and Add folder with the starting tooltip when 0 folders exist, then enables both once ready", async () => {
    const user = userEvent.setup();
    const queryClient = createTestQueryClient();
    const rendered = render(surfaceScene(queryClient, true));

    const hostSwitcher = screen.getByTestId<HTMLButtonElement>(
      "settings-host-switcher",
    );
    const addFolder = screen.getByTestId<HTMLButtonElement>("folder-add");
    expect(hostSwitcher.disabled).toBe(true);
    expect(addFolder.disabled).toBe(true);

    await user.hover(disabledTooltipTarget(hostSwitcher));
    expect((await screen.findByRole("tooltip")).textContent).toContain(
      HOST_PROGRESS_IDLE_HEADING,
    );
    await user.unhover(disabledTooltipTarget(hostSwitcher));

    await user.hover(disabledTooltipTarget(addFolder));
    expect((await screen.findByRole("tooltip")).textContent).toContain(
      HOST_PROGRESS_IDLE_HEADING,
    );

    rendered.rerender(surfaceScene(queryClient, false));

    expect(
      screen.getByTestId<HTMLButtonElement>("settings-host-switcher").disabled,
    ).toBe(false);
    expect(screen.getByTestId<HTMLButtonElement>("folder-add").disabled).toBe(
      false,
    );
  });

  it("disables workspace-summary-trigger with the starting tooltip and blocks opening home-workspace-rows-popover when remembered folders exist, then opens once ready", async () => {
    const user = userEvent.setup();
    act(() => {
      useWorkspaceFoldersStore.getState().addResolvedFolders("host-home", [
        {
          path: "/workspace/app",
          name: "app",
          repoIdentifier: null,
          hostId: "host-home",
        },
      ]);
    });

    const queryClient = createTestQueryClient();
    const rendered = render(surfaceScene(queryClient, true));

    const summaryTrigger = screen.getByTestId<HTMLButtonElement>(
      "workspace-summary-trigger",
    );
    expect(summaryTrigger.disabled).toBe(true);

    await user.hover(screen.getByTestId("workspace-summary-disabled-reason"));
    expect((await screen.findByRole("tooltip")).textContent).toContain(
      HOST_PROGRESS_IDLE_HEADING,
    );

    await user.click(summaryTrigger);
    expect(screen.queryByTestId("home-workspace-rows-popover")).toBeNull();

    rendered.rerender(surfaceScene(queryClient, false));

    const enabledTrigger = screen.getByTestId<HTMLButtonElement>(
      "workspace-summary-trigger",
    );
    expect(enabledTrigger.disabled).toBe(false);
    await user.click(enabledTrigger);
    expect(
      await screen.findByTestId("home-workspace-rows-popover"),
    ).toBeTruthy();
  });
});
