import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CurrentDraftTarget } from "@/components/environments/draft-destination";
import {
  ActiveHostWorkspaceControls,
  HostWorkspaceSelector,
} from "@/components/home/host-workspace-selector/host-workspace-selector";
import {
  composerSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";

/**
 * The landing composer's host picker is a SURFACE PIN,
 * not the app-wide selection.
 *
 * A pick sets the composer's pin without changing the app-wide host.
 * The pin takes precedence over the effective host. Fixed scopes must
 * leave both selections unchanged.
 */

// The picker's sandbox staging reads the account and the catalogue; this suite
// stages nothing (`sandboxStaging={null}`) and has no auth runtime.
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: null }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({ data: undefined }),
}));

// Per-tab keys prevent same-origin tabs from sharing pins. Fix the tab id so
// assertions use the hook's storage key.
vi.mock("@/lib/browser-tab-identity", () => ({
  browserTabId: () => "tab-test",
  generateBrowserTabId: () => "page-test",
  // The hook SUBSCRIBES to identity regeneration; a wholesale mock that omits
  // this throws on import rather than failing an assertion. This tab's id
  // never changes here, so the subscription is inert - see
  // `composer-surface-key-per-tab.test.tsx` for the arm that drives it.
  subscribeBrowserTabId: () => () => {},
}));

const COMPOSER_KEY = composerSurfaceKey("tab-test");

const mocks = vi.hoisted(() => ({
  selectById: vi.fn(),
  effectiveHostId: { current: "host-home" },
  extraHosts: false,
  hostsLoading: false,
  hostsFailed: false,
}));

const HOST_ENTRIES = [
  {
    hostId: "host-home",
    label: "Home Mac",
    kind: "local",
    websocketUrl: "ws://127.0.0.1:4917/rpc",
    version: "0.0.0-test",
    transportDialability: "dialable",
  },
  {
    hostId: "host-build",
    label: "Build Box",
    kind: "remote",
    websocketUrl: "wss://build.example/rpc",
    version: "0.0.0-test",
    transportDialability: "dialable",
  },
];

// `selectById` is the ONLY thing this suite asserts about the binding: it must
// never be reached from a composer pick again.
vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({
    directory: {
      selectById: mocks.selectById,
      findById: (hostId: string) =>
        HOST_ENTRIES.find((row) => row.hostId === hostId) ?? null,
      getLocalHostId: () => null,
      onChange: () => ({ dispose: () => undefined }),
      isRefreshing: () => false,
      onRefreshStateChange: () => ({ dispose: () => undefined }),
    },
  }),
  useHostClient: () => null,
  // The SPINE, a separate export.
  useHostRuntimeClient: () => null,
}));

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => mocks.effectiveHostId.current,
  useDerivedEffectiveHostId: () => mocks.effectiveHostId.current,
}));

vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => null,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: HOST_ENTRIES }),
}));

vi.mock("@/hooks/host/use-refresh-host-directory-on-open", () => ({
  useRefreshHostDirectoryOnOpen: () => undefined,
}));

vi.mock("@/hooks/auth/use-registered-hosts-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/auth/use-registered-hosts-query")
  >()),
  useRegisteredHostsPollLiveness: () => undefined,
}));

vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({
    openSettings: vi.fn(),
    openHistory: vi.fn(),
    close: vi.fn(),
    setSection: vi.fn(),
  }),
}));

vi.mock("@/hooks/workspace/use-resolved-workspace-folders-query", () => ({
  useResolvedWorkspaceFolders: () => ({ folders: [], isLoading: false }),
}));

vi.mock("@/hooks/worktree/use-worktree-list-by-workspace-paths-query", () => ({
  useWorktreeListByWorkspacePathsForClient: () => ({
    data: { workspaces: [] },
    isFetching: false,
    isPending: false,
    isLoading: false,
  }),
}));

vi.mock("@/hooks/worktree/use-worktree-workspaces-refresh", () => ({
  useWorktreeWorkspacesRefresh: () => ({
    canRefresh: false,
    refresh: () => Promise.resolve(),
    isRefreshing: false,
  }),
}));

vi.mock("@/hooks/host/use-host-queries", () => ({
  useHostQueries: () => [],
  // The composer's sandbox defaults, combined by environment: none read yet.
  useHostQueriesWithResponseMap: () => new Map(),
}));

vi.mock("@/hooks/workspace/use-workspace-folder-actions", () => ({
  useWorkspaceFolderActionsForClient: () => ({
    pickAndPrepareFolders: () => Promise.resolve(null),
  }),
}));

vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    useHostOptions: () =>
      hostOptionsFixture({
        isLoading: mocks.hostsLoading,
        listsResolved: !mocks.hostsLoading,
        listsFailed: mocks.hostsFailed,
        directoryResolved: !mocks.hostsLoading,
        hosts: mocks.hostsLoading
          ? []
          : [
              hostScopeOptionFixture({ hostId: "host-home", name: "Home Mac" }),
              hostScopeOptionFixture({
                hostId: "host-build",
                name: "Build Box",
                isLocalMachine: false,
              }),
              ...(mocks.extraHosts
                ? [
                    hostScopeOptionFixture({
                      hostId: "team-default",
                      name: "Team Default",
                      isLocalMachine: false,
                    }),
                    hostScopeOptionFixture({
                      hostId: "prod-two",
                      name: "Production Two",
                      isLocalMachine: false,
                    }),
                  ]
                : []),
            ],
      }),
  };
});

function renderComposerPicker(
  hostScope:
    | { readonly kind: "active" }
    | {
        readonly kind: "fixed";
        readonly hostId: string;
        readonly hostClient: null;
      },
  draftId: string | null,
): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ActiveHostWorkspaceControls
          folderless={false}
          sandboxStaging={null}
          disabled={false}
          stagingKey={{ surface: "landing", hostId: null, draftId }}
          workspaceSeed={null}
          seedIntent={null}
          layout="inline"
          hostScope={hostScope}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function pinnedHostId(): string | undefined {
  return useSurfaceHostSelectionStore.getState().selections[COMPOSER_KEY];
}

function pickBuildHost(): void {
  fireEvent.click(screen.getByRole("button", { name: /^Host:/ }));
  fireEvent.click(screen.getByRole("option", { name: /Build Box/ }));
}

function pickHomeHost(): void {
  fireEvent.click(screen.getByRole("button", { name: /^Host:/ }));
  fireEvent.click(screen.getByRole("option", { name: /Home Mac/ }));
}

beforeEach(() => {
  useSurfaceHostSelectionStore.getState().resetForTests();
  useWorkspaceFoldersStore.setState({ byHost: {} });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  mocks.selectById.mockClear();
  mocks.effectiveHostId.current = "host-home";
  mocks.extraHosts = false;
  mocks.hostsLoading = false;
  mocks.hostsFailed = false;
});

afterEach(cleanup);

describe("composer host picker writes a surface pin", () => {
  it("offers just the two computers in the chosen environment and waits for a pick", () => {
    mocks.extraHosts = true;
    const home = {
      id: "prod",
      name: "Production",
      owner: "Acme",
      ownerId: "acme",
      personal: false,
      isDefault: false,
      ownerCount: 2,
      everyone: true,
      role: "Editor",
      generation: "1",
      capabilities: ["createWork"],
    } as const;
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <CurrentDraftTarget
            value={{
              candidateHostIds: new Set(["host-build", "prod-two"]),
              choices: [home],
              preview: {
                home,
                computer: "",
                payer: null,
                previous: null,
                readers: "everyone",
                sandbox: null,
                refusal: null,
              },
              choose: vi.fn(),
            }}
          >
            <HostWorkspaceSelector
              surface={{ kind: "home", draftId: null }}
              disabled={false}
            />
          </CurrentDraftTarget>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("task-destination").textContent).toBe(
      "Acme / Production",
    );
    expect(pinnedHostId()).toBeUndefined();
    fireEvent.click(
      screen.getByRole("button", { name: "Host: none selected" }),
    );
    expect(
      screen.queryByRole("option", { name: /Home Mac|Team Default/ }),
    ).toBeNull();
    expect(screen.getByRole("option", { name: /Production Two/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: /Build Box/ }));
    expect(pinnedHostId()).toBe("host-build");
    expect(
      screen.getByRole("button", { name: "Host: Build Box" }),
    ).toBeTruthy();
  });

  it("pins the picked host instead of moving the app-wide selection", () => {
    renderComposerPicker({ kind: "active" }, null);

    pickBuildHost();

    expect(pinnedHostId()).toBe("host-build");
    // The whole point of the row: placing one chat elsewhere must not move
    // the window. `selectById` belongs to the selection-authority bridge now.
    expect(mocks.selectById).not.toHaveBeenCalled();
  });

  it("restores the picked host's folders before publishing the new pin", () => {
    useWorkspaceFoldersStore.getState().addResolvedFolders("host-home", [
      {
        path: "/home/project",
        name: "project",
        repoIdentifier: null,
        hostId: "host-home",
      },
    ]);
    useWorkspaceFoldersStore.getState().addResolvedFolders("host-build", [
      {
        path: "/build/project",
        name: "project",
        repoIdentifier: null,
        hostId: "host-build",
      },
    ]);
    const draftId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore
      .getState()
      .restoreDraftWorkspaceForHost(draftId, "host-home");
    renderComposerPicker({ kind: "active" }, draftId);

    pickBuildHost();

    expect(
      useLandingDraftStore.getState().drafts[0]?.workspace.folders,
    ).toEqual(["/build/project"]);
    expect(pinnedHostId()).toBe("host-build");
  });

  it("keeps a chosen folder on its computer until the person changes computers", () => {
    useWorkspaceFoldersStore.getState().addResolvedFolders("host-build", [
      {
        path: "/build/fallback-project",
        name: "fallback-project",
        repoIdentifier: null,
        hostId: "host-build",
      },
    ]);
    const draftId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().addDraftResolvedFolders(draftId, [
      {
        path: "/home/draft-only",
        name: "draft-only",
        repoIdentifier: null,
        hostId: "host-home",
      },
    ]);
    renderComposerPicker({ kind: "active" }, draftId);

    cleanup();
    mocks.effectiveHostId.current = "host-build";
    renderComposerPicker({ kind: "active" }, draftId);
    expect(
      screen.getByRole("button", { name: /^Host: Home Mac/ }),
    ).toBeTruthy();

    expect(
      useLandingDraftStore.getState().drafts[0]?.workspace.folders,
    ).toEqual(["/home/draft-only"]);

    pickBuildHost();

    expect(
      useLandingDraftStore.getState().drafts[0]?.workspace.folders,
    ).toEqual(["/build/fallback-project"]);
    expect(pinnedHostId()).toBe("host-build");
  });

  it("does not replace a draft workspace when reselecting its current host", () => {
    useWorkspaceFoldersStore.getState().addResolvedFolders("host-home", [
      {
        path: "/home/global-from-another-draft",
        name: "global-from-another-draft",
        repoIdentifier: null,
        hostId: "host-home",
      },
    ]);
    const draftId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().addDraftResolvedFolders(draftId, [
      {
        path: "/home/this-draft",
        name: "this-draft",
        repoIdentifier: null,
        hostId: "host-home",
      },
    ]);
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(COMPOSER_KEY, "host-home");
    renderComposerPicker({ kind: "active" }, draftId);

    pickHomeHost();

    expect(
      useLandingDraftStore.getState().drafts[0]?.workspace.folders,
    ).toEqual(["/home/this-draft"]);
    expect(pinnedHostId()).toBe("host-home");
  });

  it("restores remembered folders when an unpinned follower pins its displayed host", () => {
    useWorkspaceFoldersStore.getState().addResolvedFolders("host-home", [
      {
        path: "/home/remembered",
        name: "remembered",
        repoIdentifier: null,
        hostId: "host-home",
      },
    ]);
    const draftId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore
      .getState()
      .restoreDraftWorkspaceForHost(draftId, "host-with-empty-bucket");
    renderComposerPicker({ kind: "active" }, draftId);

    pickHomeHost();

    expect(
      useLandingDraftStore.getState().drafts[0]?.workspace.folders,
    ).toEqual(["/home/remembered"]);
    expect(pinnedHostId()).toBe("host-home");
  });

  it("restores the fallback host when replacing a deposed pin", () => {
    useWorkspaceFoldersStore.getState().addResolvedFolders("host-home", [
      {
        path: "/home/fallback-project",
        name: "fallback-project",
        repoIdentifier: null,
        hostId: "host-home",
      },
    ]);
    const draftId = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().addDraftResolvedFolders(draftId, [
      {
        path: "/retired-host/project",
        name: "project",
        repoIdentifier: null,
        hostId: "host-retired",
      },
    ]);
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(COMPOSER_KEY, "host-retired");
    renderComposerPicker({ kind: "active" }, draftId);

    pickHomeHost();

    expect(
      useLandingDraftStore.getState().drafts[0]?.workspace.folders,
    ).toEqual(["/home/fallback-project"]);
    expect(pinnedHostId()).toBe("host-home");
  });

  it("keys the pin per WINDOW, so both composer instances agree", () => {
    renderComposerPicker({ kind: "active" }, null);
    pickBuildHost();

    // ONE key for this window, whichever composer instance wrote it: a
    // per-component key would let the app-wide new-conversation modal
    // contradict the landing chip behind it. Outside desktop the "window" is
    // the browser tab, which is why the key carries a tab identity rather
    // than a constant.
    expect(
      Object.keys(useSurfaceHostSelectionStore.getState().selections),
    ).toEqual([COMPOSER_KEY]);
  });

  it("follows the effective host until a pick, then holds the pin through a failover", () => {
    renderComposerPicker({ kind: "active" }, null);
    expect(
      screen.getByRole("button", { name: "Host: Home Mac" }).textContent,
    ).toBe("Home Mac");

    pickBuildHost();
    expect(
      screen.getByRole("button", { name: "Host: Build Box" }).textContent,
    ).toBe("Build Box");

    // Derivation moves the effective host; a PINNED surface keeps its own.
    cleanup();
    mocks.effectiveHostId.current = "host-home";
    renderComposerPicker({ kind: "active" }, null);
    expect(
      screen.getByRole("button", { name: "Host: Build Box" }).textContent,
    ).toBe("Build Box");
  });

  it("re-points a FOLLOWING chip when the effective host moves", () => {
    renderComposerPicker({ kind: "active" }, null);
    expect(
      screen.getByRole("button", { name: "Host: Home Mac" }).textContent,
    ).toBe("Home Mac");

    cleanup();
    mocks.effectiveHostId.current = "host-build";
    renderComposerPicker({ kind: "active" }, null);

    expect(
      screen.getByRole("button", { name: "Host: Build Box" }).textContent,
    ).toBe("Build Box");
    expect(pinnedHostId()).toBeUndefined();
  });

  it("shows a following host as connecting while its picker row loads", () => {
    mocks.hostsLoading = true;
    renderComposerPicker({ kind: "active" }, null);

    expect(
      screen.getByRole("button", { name: "Host: Connecting…" }),
    ).toBeTruthy();
  });

  it("keeps a draft's pinned computer connecting in the open picker too", () => {
    mocks.hostsLoading = true;
    const draftId = useLandingDraftStore.getState().createDraft(null);
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(COMPOSER_KEY, "host-build");
    renderComposerPicker({ kind: "active" }, draftId);
    fireEvent.click(screen.getByRole("button", { name: "Host: Connecting…" }));
    const row = screen.getByRole("option", { name: /Connecting…/ });
    expect(row.textContent).not.toContain("offline");
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(pinnedHostId()).toBe("host-build");
  });

  it("does not claim a missing pin is offline when a list failed", () => {
    mocks.hostsFailed = true;
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(COMPOSER_KEY, "host-missing");
    renderComposerPicker({ kind: "active" }, null);
    expect(
      screen.getByRole("button", { name: "Host: Unavailable" }),
    ).toBeTruthy();
  });

  it("names a pinned host that left the directory rather than reading as Local", () => {
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(COMPOSER_KEY, "host-retired");
    renderComposerPicker({ kind: "active" }, null);

    // "Local" is the pre-directory default for a FOLLOWING surface. The
    // shared picker keeps identity and status separate, then combines both in
    // the accessible name.
    expect(
      within(screen.getByRole("button", { name: /^Host:/ })).getByText(
        "Unavailable",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Host: Unavailable, offline" }),
    ).toBeTruthy();
  });

  it("writes nothing from the FIXED arm (§55: fork dialogs are inert)", () => {
    renderComposerPicker(
      {
        kind: "fixed",
        hostId: "host-home",
        hostClient: null,
      },
      null,
    );

    const trigger = screen.getByRole("button", { name: /^Host:/ });
    fireEvent.click(trigger);
    expect(screen.queryByRole("option", { name: /Build Box/ })).toBeNull();

    expect(pinnedHostId()).toBeUndefined();
    expect(mocks.selectById).not.toHaveBeenCalled();
  });
});
