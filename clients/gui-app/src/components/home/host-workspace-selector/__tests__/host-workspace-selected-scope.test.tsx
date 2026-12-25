import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActiveHostWorkspaceControls } from "../host-workspace-selector";
import { NO_HOST_OPTION_REFUSALS } from "@/components/settings/host-scope/host-option-model";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { HostWorkspaceControlsHostScope } from "../host-workspace-controls-scope";

const mocks = vi.hoisted(() => ({
  selectById: vi.fn<(hostId: string) => void>(),
  onSelect: vi.fn<(hostId: string) => void>(),
  pinSetSelection: vi.fn<(selection: string | null) => void>(),
  wakeSandboxOnPick: vi.fn(),
  extraHosts: [] as HostScopeOption[],
  clientFor: vi.fn<(hostId: string | null) => null>(() => null),
  /** The tier of `newBotHost` that answered the Start page's pin. */
  pinTier: "effective" as "effective" | "sandbox",
  pinHostId: "tab-host-id",
}));

vi.mock("@/lib/sandboxes/sandbox-wake", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sandboxes/sandbox-wake")>()),
  wakeSandboxOnPick: mocks.wakeSandboxOnPick,
}));

// The picker's sandbox staging reads the account and the catalogue; this suite
// stages nothing (`sandboxStaging={null}`) and has no auth runtime.
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: null }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({ data: undefined }),
}));

// Ours' pin arm resolves a per-host requester; `null` = follow the app-wide
// client, which is all these scope-routing cases need.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => mocks.clientFor(hostId),
}));

vi.mock("@/lib/host", () => ({
  // The merged selector resolves per-host requesters through the runtime
  // client seam; `null` keeps the pin arm on the app-wide client path.
  useHostRuntimeClient: () => null,
  useHostBinding: () => ({
    directory: {
      selectById: mocks.selectById,
      refresh: () => Promise.resolve([]),
      getLocalHostId: () => null,
      onChange: () => ({ dispose: () => undefined }),
      isRefreshing: () => false,
      onRefreshStateChange: () => ({ dispose: () => undefined }),
    },
  }),
  useHostClient: () => ({
    getActiveHostId: () => "tab-host-id",
    getActiveHost: () => ({
      hostId: "tab-host-id",
      label: "Tab host",
      kind: "local",
      websocketUrl: "ws://127.0.0.1:0/tab-host-id",
      version: "0.0.0-test",
      transportDialability: "dialable",
    }),
    getRequestContextUserId: () => "user-test",
    request: () => Promise.resolve({}),
    onChange: () => () => undefined,
  }),
}));

// A gesture reads the newly written pin before the next render.
vi.mock("@/hooks/host/use-composer-surface-host-pin", () => ({
  useComposerSurfaceHostPin: () => ({
    selection: null,
    honoredSelection: null,
    setSelection: mocks.pinSetSelection,
    resolvedHostId: mocks.pinHostId,
    resolvedFrom: mocks.pinTier,
    readResolvedHostId: () =>
      mocks.pinSetSelection.mock.lastCall?.[0] ?? mocks.pinHostId,
    isPinned: false,
    latchOnFirstUse: () => undefined,
  }),
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: [
      {
        hostId: "tab-host-id",
        label: "Tab host",
        kind: "local",
        websocketUrl: "ws://127.0.0.1:0/tab-host-id",
        version: "0.0.0-test",
        transportDialability: "dialable",
      },
      {
        hostId: "other-host-id",
        label: "Other host",
        kind: "local",
        websocketUrl: "ws://127.0.0.1:0/other-host-id",
        version: "0.0.0-test",
        transportDialability: "dialable",
      },
    ],
  }),
}));

vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const { sandboxSummaryFixture } =
    await import("@/hooks/sandboxes/__tests__/sandbox-fixtures");
  return {
    useHostOptions: () =>
      hostOptionsFixture({
        hosts: [
          hostScopeOptionFixture({ hostId: "tab-host-id", name: "Tab host" }),
          hostScopeOptionFixture({
            hostId: "other-host-id",
            name: "Other host",
            isLocalMachine: false,
            isActive: false,
          }),
          hostScopeOptionFixture({
            hostId: "selected-automation-id",
            name: "Selected automation",
            isLocalMachine: false,
            isActive: false,
            kind: "sandbox",
            sandbox: {
              state: "awake",
              registryState: "awake",
              frozen: false,
              ownerKind: "user",
              teamOwned: false,
              summary: sandboxSummaryFixture({
                id: "sbx-selected-automation",
                hostId: "selected-automation-id",
                kind: "automation",
                state: "awake",
              }),
            },
          }),
          ...mocks.extraHosts,
        ],
      }),
  };
});

vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({
    openSettings: vi.fn(),
    openHistory: vi.fn(),
    close: vi.fn(),
    setSection: vi.fn(),
  }),
}));

vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHostsPollLiveness: () => undefined,
}));

vi.mock("@/hooks/workspace/use-resolved-workspace-folders-query", () => ({
  useResolvedWorkspaceFolders: () => ({ folders: [] }),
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
  // The composer's sandbox defaults, combined by environment: none read yet.
  useHostQueriesWithResponseMap: () => new Map(),
}));

vi.mock("@/hooks/workspace/use-workspace-folder-actions", () => ({
  preparedWorkspaceFolderToWorkspaceFolderInfo: () => ({
    path: "",
    name: "",
    repoIdentifier: null,
    hostId: null,
  }),
  useWorkspaceFolderActions: () => ({
    pickAndPrepareFolders: () => Promise.resolve(null),
  }),
  useWorkspaceFolderActionsForClient: () => ({
    pickAndPrepareFolders: () => Promise.resolve(null),
  }),
}));

vi.mock("@/components/ui/select", () => ({
  Select: (props: { readonly children: ReactNode }) => (
    <div>{props.children}</div>
  ),
  SelectTrigger: (props: { readonly children: ReactNode }) => (
    <button type="button">{props.children}</button>
  ),
  SelectValue: () => null,
  SelectContent: (props: { readonly children: ReactNode }) => (
    <div>{props.children}</div>
  ),
  SelectItem: (props: { readonly children: ReactNode }) => (
    <div>{props.children}</div>
  ),
}));

function renderStacked(hostScope: HostWorkspaceControlsHostScope): void {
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
          // Scaffolding only — these cases assert on `hostScope`, never on
          // staged state, so the slot sits in the unresolved-host bucket
          // rather than claiming a host the assertions do not check.
          stagingKey={{ surface: "landing", hostId: null, draftId: null }}
          workspaceSeed={{
            folders: [],
            folderInfoByPath: {},
            primaryPath: null,
          }}
          seedIntent={null}
          seedIntentOverride={null}
          layout="stacked"
          hostScope={hostScope}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function browseHosts(): HostScopeOption[] {
  return Array.from({ length: 5 }, (_, index) =>
    hostScopeOptionFixture({
      hostId: `browse-host-${index}`,
      name: `Browse host ${index}`,
      isLocalMachine: false,
      isActive: false,
    }),
  );
}

describe("ActiveHostWorkspaceControls selected scope", () => {
  afterEach(() => {
    mocks.selectById.mockReset();
    mocks.onSelect.mockReset();
    mocks.pinSetSelection.mockReset();
    mocks.wakeSandboxOnPick.mockReset();
    mocks.extraHosts = [];
    mocks.clientFor.mockClear();
    mocks.pinTier = "effective";
    mocks.pinHostId = "tab-host-id";
    cleanup();
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  });

  it.each(["tab-host-id", null])(
    "routes a dialog pick from %s to its own selection",
    (hostId) => {
      renderStacked({
        kind: "selected",
        hostId,
        hostClient: null,
        onSelect: mocks.onSelect,
        refusalByHostId: NO_HOST_OPTION_REFUSALS,
        unselectableExceptHostId: null,
        onlyHostIds: null,
      });

      const trigger = screen.getByTestId("settings-host-switcher");
      if (hostId === null)
        expect(trigger.textContent).not.toContain("Tab host");
      fireEvent.click(trigger);
      const browse = screen.queryByRole("button", { name: "Browse all hosts" });
      if (browse !== null) fireEvent.click(browse);
      fireEvent.click(
        screen.getByTestId("settings-host-switcher-option-other-host-id"),
      );

      expect(mocks.onSelect).toHaveBeenCalledWith("other-host-id");
      expect(mocks.pinSetSelection).not.toHaveBeenCalled();
      expect(mocks.selectById).not.toHaveBeenCalled();
    },
  );

  it("records an accepted composer pin in recents without moving the app-wide directory", () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-test", username: "viewer" },
    });
    mocks.extraHosts = browseHosts();
    renderStacked({ kind: "active" });

    const picker = screen.getByTestId("settings-host-switcher");
    fireEvent.click(picker);
    expect(screen.queryByRole("option", { name: /Other host/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Browse all hosts" }));
    fireEvent.click(screen.getByRole("option", { name: /Other host/ }));

    expect(mocks.pinSetSelection).toHaveBeenCalledWith("other-host-id");
    fireEvent.click(picker);
    expect(screen.getByRole("option", { name: /Other host/ })).toBeDefined();
    expect(mocks.selectById).not.toHaveBeenCalled();
    expect(mocks.onSelect).not.toHaveBeenCalled();
  });

  it("reads the folders of the host the order chose, not of the one that serves the app", () => {
    mocks.pinTier = "sandbox";
    mocks.pinHostId = "other-host-id";

    renderStacked({ kind: "active" });

    expect(mocks.clientFor).toHaveBeenCalledWith("other-host-id");
  });

  it("reads through the following client only when the serving computer answered", () => {
    renderStacked({ kind: "active" });

    expect(mocks.clientFor).not.toHaveBeenCalledWith("tab-host-id");
  });

  it("unselectableExceptHostId makes every other row inert with no word", () => {
    renderStacked({
      kind: "selected",
      hostId: "tab-host-id",
      hostClient: null,
      onSelect: mocks.onSelect,
      refusalByHostId: NO_HOST_OPTION_REFUSALS,
      unselectableExceptHostId: "tab-host-id",
      onlyHostIds: null,
    });

    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    const browse = screen.queryByRole("button", { name: "Browse all hosts" });
    if (browse !== null) fireEvent.click(browse);

    const otherRow = screen.getByTestId(
      "settings-host-switcher-option-other-host-id",
    );
    expect(otherRow.getAttribute("aria-disabled")).toBe("true");
    expect(otherRow.textContent).not.toContain("needs update");
    expect(mocks.onSelect).not.toHaveBeenCalled();
  });

  it("keeps a selected-only computer inert outside onlyHostIds", () => {
    renderStacked({
      kind: "selected",
      hostId: "tab-host-id",
      hostClient: null,
      onSelect: mocks.onSelect,
      refusalByHostId: NO_HOST_OPTION_REFUSALS,
      unselectableExceptHostId: null,
      onlyHostIds: new Set(["other-host-id"]),
    });

    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    const selectedOnly = screen.getByTestId(
      "settings-host-switcher-option-tab-host-id",
    );
    expect(selectedOnly.getAttribute("aria-current")).toBe("true");
    expect(selectedOnly.getAttribute("aria-disabled")).toBe("true");
    expect(selectedOnly.textContent).toContain("Current host only");
    fireEvent.click(selectedOnly);

    expect(mocks.onSelect).not.toHaveBeenCalled();
    expect(mocks.selectById).not.toHaveBeenCalled();
    expect(mocks.wakeSandboxOnPick).not.toHaveBeenCalled();
  });

  it("does not expose a selected Automation host in search or Browse", () => {
    mocks.extraHosts = browseHosts();
    renderStacked({
      kind: "selected",
      hostId: "selected-automation-id",
      hostClient: null,
      onSelect: mocks.onSelect,
      refusalByHostId: NO_HOST_OPTION_REFUSALS,
      unselectableExceptHostId: null,
      onlyHostIds: new Set([
        "other-host-id",
        ...mocks.extraHosts.map((host) => host.hostId),
      ]),
    });

    fireEvent.click(screen.getByTestId("settings-host-switcher"));
    expect(
      screen.queryByTestId(
        "settings-host-switcher-option-selected-automation-id",
      ),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Browse all hosts" }));
    expect(
      screen.queryByTestId(
        "settings-host-switcher-option-selected-automation-id",
      ),
    ).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Search hosts" }), {
      target: { value: "Selected automation" },
    });

    expect(
      screen.queryByTestId(
        "settings-host-switcher-option-selected-automation-id",
      ),
    ).toBeNull();
    expect(mocks.onSelect).not.toHaveBeenCalled();
    expect(mocks.wakeSandboxOnPick).not.toHaveBeenCalled();
  });
});
