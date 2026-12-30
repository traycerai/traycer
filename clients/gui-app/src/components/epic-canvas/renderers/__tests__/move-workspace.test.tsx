import { MoveFolderPairs } from "@/components/epic-canvas/renderers/move-folder-pairs";
import { MoveDialog } from "@/components/epic-canvas/renderers/move-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { useRemoteFolderPickerStore } from "@/stores/workspace/remote-folder-picker-store";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  renderHook,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  WorktreeBindingEntry,
  WorktreeWorkspaceSummaryV15,
} from "@traycer/protocol/host/worktree-schemas";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useMoveWorkspace } from "@/components/epic-canvas/renderers/use-move-workspace";
import { readLastLiveChat } from "@/stores/chats/last-live-chat";
import type { WorktreeGetBindingResponse } from "@traycer/protocol/host/worktree-schemas";

vi.mock("@/stores/chats/last-live-chat", () => ({ readLastLiveChat: vi.fn() }));

const SOURCE_HOST = mockRemoteHostEntry.hostId;
const TARGET_HOST = mockLocalHostEntry.hostId;
const REPO = { owner: "acme", repo: "app" };
const OTHER_REPO = { owner: "acme", repo: "other" };
const SOURCE_PATH = "/repos/app";
const TARGET_PATH = "/work/app";

const harness = vi.hoisted(() => ({
  clients: new Map<string, HostClient<HostRpcRegistry>>(),
  failTargetBinding: false,
  sourceBindingReads: 0,
  sourceReadGate: null as {
    started: () => void;
    release: Promise<void>;
  } | null,
  failBranches: false,
  absentPaths: new Set<string>(),
  repoByPath: new Map<string, typeof REPO>(),
  readTarget: vi.fn<() => Promise<WorktreeGetBindingResponse>>(),
  sourceEntries: [] as WorktreeBindingEntry[],
  targets: [] as string[],
  checkedOut: null as string | null,
  branch: null as string | null,
  git: true,
  prepareGate: null as { started: () => void; release: Promise<void> } | null,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : (harness.clients.get(hostId) ?? null),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "viewer-1",
}));

const sourceEntry: WorktreeBindingEntry = {
  workspacePath: SOURCE_PATH,
  mode: "worktree",
  repoIdentifier: REPO,
  worktreePath: "/worktrees/feature",
  branch: "old-branch",
  isPrimary: true,
  isImported: false,
  setupState: "succeeded",
  setupTerminalSessionId: null,
  setupExitCode: 0,
  setupFailedAt: null,
  createdAt: 1,
  ownedSubmodules: [],
};

function additionalCheckout(path: string) {
  const source = path === SOURCE_PATH;
  if (!source && harness.checkedOut === null) return [];
  return [
    {
      worktreePath: source ? "/worktrees/feature" : "/kept/tree",
      branch: source ? harness.branch : harness.checkedOut,
      head: "abc",
      isMain: false,
      isLocked: false,
    },
  ];
}

function summary(workspacePath: string): WorktreeWorkspaceSummaryV15 {
  const isGitRepo = workspacePath === SOURCE_PATH || harness.git;
  return {
    workspacePath,
    isGitRepo,
    repoIdentifier: isGitRepo
      ? (harness.repoByPath.get(workspacePath) ?? REPO)
      : null,
    mainBranch: "main",
    worktrees: [
      ...additionalCheckout(workspacePath),
      {
        worktreePath: workspacePath,
        branch: "main",
        sourceBranch: null,
        head: "abc",
        isMain: true,
        isLocked: false,
      },
    ],
    scripts: null,
    repoBranchPrefix: { status: "absent" },
    resolvedAt: 1,
    presence: harness.absentPaths.has(workspacePath) ? "absent" : "present",
  };
}

function makeClient(
  hostId: string,
  target: boolean,
  queryClient: QueryClient,
): HostClient<HostRpcRegistry> {
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `move-${hostId}`,
    handlers: {
      "workspace.prepareFolders": async ({ operation, folderPaths }) => {
        if (operation === "prepare" && harness.prepareGate !== null) {
          harness.prepareGate.started();
          await harness.prepareGate.release;
        }
        return {
          operation,
          folders: (folderPaths ?? []).map((workspacePath) => ({
            workspacePath,
            workspaceName: "located",
            repoIdentifier: REPO,
            repoUrl: null,
          })),
          repoIdentifiers: operation === "prepare" ? [REPO] : [],
          homeDir: null,
          validation: null,
          recentWorkspaces: [],
        };
      },
      "worktree.getBinding": async () => {
        if (target && harness.failTargetBinding)
          throw new Error("binding read failed");
        if (target) return harness.readTarget();
        harness.sourceBindingReads += 1;
        if (harness.sourceReadGate !== null) {
          harness.sourceReadGate.started();
          await harness.sourceReadGate.release;
        }
        return {
          binding: { entries: harness.sourceEntries },
          missingWorktreePaths: [],
        };
      },
      "worktree.listByWorkspacePaths": (params) =>
        Promise.resolve({
          workspaces: params.workspacePaths.map(summary),
          scriptsAtRefs: [],
        }),
      "workspace.resolvePathsByRepoIdentifiers": (params) =>
        Promise.resolve({
          mappings: params.repoIdentifiers.flatMap((repoIdentifier) =>
            harness.targets.map((workspacePath) => ({
              repoIdentifier,
              workspacePath,
            })),
          ),
        }),
      "worktree.listBranches": () => {
        if (harness.failBranches) throw new Error("branch read failed");
        return Promise.resolve({
          branches: [
            { name: "main", isRemoteOnly: false, isCurrent: true },
            { name: "feature", isRemoteOnly: false, isCurrent: false },
            { name: "upstream/team/fix", isRemoteOnly: true, isCurrent: false },
          ],
          uncommittedFileCount: 0,
        });
      },
    },
  });
  const hostEntry = target ? mockLocalHostEntry : mockRemoteHostEntry;
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) => (id === hostEntry.hostId ? hostEntry : null),
    messenger,
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return client.createRequester(hostEntry);
}

function setup(): {
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
} {
  movePressed.mockClear();
  harness.readTarget
    .mockReset()
    .mockResolvedValue({ binding: null, missingWorktreePaths: [] });
  harness.sourceEntries = [sourceEntry];
  harness.targets = [TARGET_PATH];
  harness.branch = "feature";
  harness.git = true;
  harness.sourceBindingReads = 0;
  harness.sourceReadGate = null;
  harness.prepareGate = null;
  harness.checkedOut = null;
  harness.absentPaths.clear();
  harness.failBranches = false;
  vi.mocked(readLastLiveChat).mockClear().mockReturnValue(null);
  recordNegotiatedHostManifest(TARGET_HOST, {
    "chat.continueHere": { major: 1, minor: 3 },
    "workspace.prepareFolders": { major: 1, minor: 4 },
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  harness.clients = new Map([
    [SOURCE_HOST, makeClient(SOURCE_HOST, false, queryClient)],
    [TARGET_HOST, makeClient(TARGET_HOST, true, queryClient)],
  ]);
  return {
    Wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  };
}

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  useRemoteFolderPickerStore.getState().settle(null);
  harness.clients.clear();
  harness.failTargetBinding = false;
  harness.failBranches = false;
  harness.absentPaths.clear();
  harness.repoByPath.clear();
});

const params = {
  epicId: "epic-1",
  chatId: "chat-1",
  sourceHostId: SOURCE_HOST,
  online: true,
  targetHostId: TARGET_HOST,
};
const kept = {
  ...sourceEntry,
  workspacePath: "/kept/app",
  worktreePath: "/kept/tree",
};
const keptLocal: WorktreeBindingEntry = {
  ...sourceEntry,
  workspacePath: TARGET_PATH,
  mode: "local",
  worktreePath: null,
  branch: null,
};
function mount(
  fixture: { Wrapper: (props: { children: ReactNode }) => ReactNode },
  online: boolean,
) {
  return renderHook(
    ({ host }: { host: string | null }) =>
      useMoveWorkspace({ ...params, online, targetHostId: host }),
    { wrapper: fixture.Wrapper, initialProps: { host: TARGET_HOST } },
  );
}

function PairChoices() {
  const workspace = useMoveWorkspace(params);
  if (workspace.pairs === null) return null;
  return (
    <TooltipProvider>
      <MoveFolderPairs
        workspace={workspace}
        pairs={workspace.pairs}
        boundary={null}
        hostId={TARGET_HOST}
        name="Office Linux"
      />
      <output>{JSON.stringify(workspace.intent)}</output>
    </TooltipProvider>
  );
}

const targetOption = hostScopeOptionFixture({
  hostId: TARGET_HOST,
  name: "Office Linux",
});
const movePressed = vi.fn<(intent: unknown) => void>();

function MoveSurface(props: {
  readonly target?: HostScopeOption;
  readonly unavailable?: boolean;
  readonly online?: boolean;
}) {
  const target = props.target ?? targetOption;
  const workspace = useMoveWorkspace({
    ...params,
    online: props.online ?? true,
    targetHostId: target.hostId,
    unavailable: props.unavailable ?? false,
  });
  return (
    <TooltipProvider>
      <MoveDialog
        title="Move agent"
        description="Choose where to move this agent."
        source={null}
        target={target}
        hosts={[target]}
        showPicker
        checking={workspace.checking}
        note={null}
        onChoose={vi.fn()}
        workspace={workspace}
        rejectedFolders={false}
        moving={false}
        busy={false}
        move={() => movePressed(workspace.intent)}
        onClose={vi.fn()}
        actions={null}
      />
    </TooltipProvider>
  );
}

describe("move worktree pairing", () => {
  it("blocks an explicit import missing after retry until the choice is removed", async () => {
    const fixture = setup();
    harness.checkedOut = "other";
    const { result } = mount(fixture, true);
    const key = "source:" + SOURCE_PATH;
    const folder = { workspacePath: TARGET_PATH, repoIdentifier: REPO };
    const choice = {
      ...folder,
      kind: "import" as const,
      isPrimary: false,
      worktreePath: kept.worktreePath,
    };
    await waitFor(() =>
      expect(result.current.intent?.entries[0].kind).toBe("worktree"),
    );
    act(() => result.current.update(new Map([[key, { folder, choice }]])));
    expect(result.current.intent?.entries[0]).toMatchObject({
      kind: "import",
      worktreePath: kept.worktreePath,
    });

    harness.failBranches = true;
    const extra = { workspacePath: "/work/extra", repoIdentifier: OTHER_REPO };
    harness.repoByPath.set(extra.workspacePath, OTHER_REPO);
    act(() =>
      result.current.update(
        new Map([["added:extra", { folder: extra, choice: null }]]),
      ),
    );
    await waitFor(() => expect(result.current.retry).not.toBeNull());
    harness.failBranches = false;
    harness.checkedOut = null;
    act(() => result.current.retry?.());
    await waitFor(() => expect(result.current.pairs).toHaveLength(2));
    expect(result.current.pairs?.[0].intent).toBeNull();
    expect(result.current.blocked).toBe(true);
    expect(result.current.intent).toBeUndefined();
    act(() => result.current.update(new Map([[key, null]])));
    await waitFor(() =>
      expect(result.current.intent).toEqual({
        entries: [{ ...extra, kind: "local", isPrimary: true }],
      }),
    );
    expect(result.current.blocked).toBe(false);
  });

  it.each(["replacement", "remove", "restored path"])(
    "blocks a missing added folder until resolved by %s",
    async (resolution) => {
      const fixture = setup();
      harness.sourceEntries = [];
      harness.absentPaths.add("/work/extra");
      render(<MoveSurface />, { wrapper: fixture.Wrapper });
      fireEvent.click(
        await screen.findByRole("button", { name: "Add folder" }),
      );
      act(() =>
        useRemoteFolderPickerStore
          .getState()
          .settle({ kind: "prepare", folderPaths: ["/work/extra"] }),
      );
      await screen.findByText("Not available on Office Linux");
      expect(
        screen.getByRole("button", { name: "Move" }).matches(":disabled"),
      ).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Move" }));
      expect(movePressed).not.toHaveBeenCalled();
      const workspacePath =
        resolution === "replacement" ? "/work/replacement" : "/work/extra";
      if (resolution === "remove") {
        fireEvent.click(
          screen.getByRole("button", { name: "Move without extra" }),
        );
      } else {
        if (resolution === "restored path")
          harness.absentPaths.delete(workspacePath);
        fireEvent.click(
          screen.getByRole("button", { name: "Locate on this host…" }),
        );
        act(() =>
          useRemoteFolderPickerStore
            .getState()
            .settle({ kind: "prepare", folderPaths: [workspacePath] }),
        );
      }
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Move" }).matches(":disabled"),
        ).toBe(false),
      );
      fireEvent.click(screen.getByRole("button", { name: "Move" }));
      expect(movePressed).toHaveBeenCalledWith({
        entries:
          resolution === "remove"
            ? []
            : [expect.objectContaining({ workspacePath, isPrimary: true })],
      });
    },
  );

  it.each(["paired", "target-only"])(
    "keeps a %s destination primary through branch, Local and Locate edits until removed",
    async (pairing) => {
      const fixture = setup();
      const folder = {
        workspacePath: "/work/other",
        repoIdentifier: OTHER_REPO,
      };
      const replacement = { ...folder, workspacePath: "/work/replacement" };
      const secondary = {
        ...keptLocal,
        repoIdentifier: OTHER_REPO,
        workspacePath: "/repos/other",
        isPrimary: false,
      };
      if (pairing === "paired") harness.sourceEntries.push(secondary);
      for (const row of [folder, replacement, secondary])
        harness.repoByPath.set(row.workspacePath, OTHER_REPO);
      harness.readTarget.mockResolvedValue({
        binding: {
          entries: [
            { ...keptLocal, isPrimary: false },
            { ...keptLocal, ...folder },
          ],
        },
        missingWorktreePaths: [],
      });

      const { result } = mount(fixture, true);
      const key =
        pairing === "paired"
          ? "source:" + secondary.workspacePath
          : "kept:" + folder.workspacePath;
      const expectPrimary = (workspacePath: string, kind: string) =>
        expect(result.current.intent?.entries).toMatchObject([
          { workspacePath: TARGET_PATH, isPrimary: false },
          { workspacePath, kind, isPrimary: true },
        ]);
      await waitFor(() => expectPrimary(folder.workspacePath, "local"));

      const worktree = {
        ...folder,
        kind: "worktree" as const,
        isPrimary: false,
        scripts: null,
        branch: { type: "existing" as const, name: "feature" },
      };
      act(() =>
        result.current.update(new Map([[key, { folder, choice: worktree }]])),
      );
      expectPrimary(folder.workspacePath, "worktree");

      const local = { ...folder, kind: "local" as const, isPrimary: false };
      act(() =>
        result.current.update(new Map([[key, { folder, choice: local }]])),
      );
      expectPrimary(folder.workspacePath, "local");

      act(() =>
        result.current.update(
          new Map([[key, { folder: replacement, choice: null }]]),
        ),
      );
      await waitFor(() => expectPrimary(replacement.workspacePath, "local"));
      act(() => result.current.update(new Map([[key, null]])));
      await waitFor(() =>
        expect(result.current.intent?.entries).toMatchObject([
          { workspacePath: TARGET_PATH, isPrimary: true },
        ]),
      );
    },
  );

  it("replaces all folder controls on a 1.2 computer and never carries edits across computers", async () => {
    const fixture = setup();
    const older = hostScopeOptionFixture({ hostId: "older", name: "Home Mac" });
    recordNegotiatedHostManifest(older.hostId, {
      "chat.continueHere": { major: 1, minor: 2 },
    });
    const view = render(<MoveSurface target={older} />, {
      wrapper: fixture.Wrapper,
    });
    const notice = "Update Traycer on Home Mac to choose its folders.";
    await screen.findByText(notice);
    expect(screen.queryByRole("button", { name: "Add folder" })).toBeNull();
    expect(harness.sourceBindingReads).toBe(0);
    expect(readLastLiveChat).not.toHaveBeenCalled();

    view.rerender(<MoveSurface />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Move without app" }),
    );
    await screen.findByText("Move without this folder");
    expect(screen.queryByText(notice)).toBeNull();
    expect(screen.getByText(SOURCE_PATH)).toBeTruthy();

    view.rerender(<MoveSurface target={older} />);
    expect(screen.getByText(notice)).toBeTruthy();
    expect(screen.queryByText(SOURCE_PATH)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Locate on this host…" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Add folder" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Move" }));
    expect(movePressed).toHaveBeenCalledWith(undefined);

    view.rerender(<MoveSurface />);
    await screen.findByRole("button", { name: "Move without app" });
    expect(screen.queryByText(notice)).toBeNull();
  });

  it("does not ask for an update when the target is unavailable or its version is unknown", async () => {
    const fixture = setup();
    recordNegotiatedHostManifest(TARGET_HOST, {
      "chat.continueHere": { major: 1, minor: 2 },
    });
    const view = render(<MoveSurface unavailable />, {
      wrapper: fixture.Wrapper,
    });
    const notice = "Update Traycer on Office Linux to choose its folders.";
    expect(screen.queryByText(notice)).toBeNull();

    act(() => recordNegotiatedHostMethods(TARGET_HOST, ["chat.continueHere"]));
    view.rerender(<MoveSurface />);
    await waitFor(() => expect(harness.readTarget).toHaveBeenCalled());
    expect(screen.queryByText(notice)).toBeNull();
    expect(screen.queryByRole("button", { name: "Add folder" })).toBeNull();
  });

  it("pairs a kept Local folder without a saved repository ID exactly once using its live identity", async () => {
    const fixture = setup();
    harness.readTarget.mockResolvedValue({
      binding: { entries: [{ ...keptLocal, repoIdentifier: null }] },
      missingWorktreePaths: [],
    });

    const rendered = mount(fixture, true);
    await waitFor(() => expect(rendered.result.current.pairs).toHaveLength(1));
    expect(rendered.result.current.pairs?.[0].row.source).toEqual(
      expect.objectContaining({ repoIdentifier: REPO, mode: "worktree" }),
    );
    expect(rendered.result.current.intent).toEqual({
      entries: [
        {
          workspacePath: TARGET_PATH,
          repoIdentifier: REPO,
          isPrimary: true,
          kind: "local",
        },
      ],
    });
  });

  it("drops a kept primary folder replaced by another owner's repository and uses the valid clone", async () => {
    const fixture = setup();
    harness.readTarget.mockResolvedValue({
      binding: { entries: [keptLocal] },
      missingWorktreePaths: [],
    });
    harness.repoByPath.set(TARGET_PATH, { owner: "other", repo: "app" });
    harness.targets = ["/work/new"];

    const rendered = mount(fixture, true);
    await waitFor(() => expect(rendered.result.current.intent).toBeDefined());
    expect(rendered.result.current.intent?.entries).toMatchObject([
      { workspacePath: "/work/new", repoIdentifier: REPO, isPrimary: true },
    ]);
  });

  it("chooses the sole live clone when another mapping is stale, and leaves two live clones ambiguous", async () => {
    const fixture = setup();
    harness.targets = ["/stale/app", TARGET_PATH, TARGET_PATH];
    harness.absentPaths.add("/stale/app");
    const rendered = mount(fixture, true);

    await waitFor(() =>
      expect(rendered.result.current.intent?.entries).toHaveLength(1),
    );
    expect(rendered.result.current.intent?.entries[0].workspacePath).toBe(
      TARGET_PATH,
    );

    rendered.unmount();
    harness.absentPaths.clear();
    const ambiguous = mount(fixture, true);
    await waitFor(() => expect(ambiguous.result.current.pairs).not.toBeNull());
    expect(ambiguous.result.current.pairs?.[0].row.folder).toBeNull();
    expect(ambiguous.result.current.intent).toEqual({ entries: [] });
  });

  it("ignores a stale mapping to a plain directory but accepts an explicit choice of it", async () => {
    const fixture = setup();
    harness.git = false;
    const { result } = mount(fixture, true);
    await waitFor(() => expect(result.current.intent).toEqual({ entries: [] }));
    expect(result.current.pairs?.[0].row.folder).toBeNull();
    const folder = { workspacePath: TARGET_PATH, repoIdentifier: null };
    act(() =>
      result.current.update(
        new Map([["source:" + SOURCE_PATH, { folder, choice: null }]]),
      ),
    );
    expect(result.current.intent).toEqual({
      entries: [{ ...folder, kind: "local", isPrimary: true }],
    });
  });

  it.each([
    {
      branch: "feature",
      checkedOut: null,
      choice: {
        kind: "worktree",
        scripts: null,
        branch: { type: "existing", name: "feature" },
      },
    },
    {
      branch: "team/fix",
      checkedOut: null,
      choice: {
        kind: "worktree",
        scripts: null,
        branch: {
          type: "new",
          name: "team/fix",
          source: "upstream/team/fix",
          carryUncommittedChanges: false,
          collision: "fail",
        },
      },
    },
    {
      branch: "feature",
      checkedOut: "feature",
      choice: { kind: "import", worktreePath: "/kept/tree" },
    },
    { branch: "main", checkedOut: null, choice: { kind: "local" } },
    {
      branch: "absent",
      checkedOut: null,
      choice: { kind: "local" },
    },
    { branch: null, checkedOut: null, choice: { kind: "local" } },
  ])(
    "uses the current checkout $branch with $checkedOut already in a worktree",
    async ({ branch, checkedOut, choice }) => {
      const fixture = setup();
      harness.branch = branch;
      harness.checkedOut = checkedOut;
      const { result } = mount(fixture, true);
      await waitFor(() =>
        expect(result.current.intent).toEqual({
          entries: [
            {
              workspacePath: TARGET_PATH,
              repoIdentifier: REPO,
              isPrimary: true,
              ...choice,
            },
          ],
        }),
      );
      expect(result.current.pairs?.[0].row.source?.branch).toBe(branch);
    },
  );

  it("prefers the kept worktree even with two mapped clones, unless it disappeared", async () => {
    const fixture = setup();
    harness.checkedOut = "other";
    harness.targets.push(kept.workspacePath);
    harness.readTarget
      .mockResolvedValueOnce({
        binding: { entries: [kept] },
        missingWorktreePaths: [],
      })
      .mockResolvedValue({
        binding: { entries: [kept] },
        missingWorktreePaths: [kept.workspacePath],
      });
    const view = mount(fixture, true);
    await waitFor(() =>
      expect(view.result.current.intent?.entries).toEqual([
        {
          workspacePath: kept.workspacePath,
          repoIdentifier: REPO,
          isPrimary: true,
          kind: "import",
          worktreePath: kept.worktreePath,
        },
      ]),
    );
    view.unmount();
    const second = mount(fixture, true);
    await waitFor(() =>
      expect(second.result.current.intent).toEqual({ entries: [] }),
    );
    expect(second.result.current.pairs?.[0].row.folder).toBeNull();
  });

  it("locates a missing folder on the picked host and removes it without retaining edits across openings", async () => {
    const fixture = setup();
    harness.targets = [];
    const view = render(<PairChoices />, { wrapper: fixture.Wrapper });
    await screen.findByText("Not available on Office Linux");
    fireEvent.click(
      screen.getByRole("button", { name: "Locate on this host…" }),
    );
    const picker = useRemoteFolderPickerStore.getState();
    expect(picker.client?.getActiveHostId()).toBe(TARGET_HOST);
    act(() => picker.settle({ kind: "prepare", folderPaths: ["/located"] }));
    await screen.findByText("/located");
    expect(screen.getByRole("status").textContent).toContain(
      '"workspacePath":"/located"',
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Move without located" }),
    );
    await screen.findByText("Move without this folder");
    expect(screen.getByRole("status").textContent).toBe('{"entries":[]}');
    view.unmount();
    render(<PairChoices />, { wrapper: fixture.Wrapper });
    await screen.findByText("Not available on Office Linux");
  });

  it("holds Move while a located folder is still being prepared, then submits the edited intent", async () => {
    const fixture = setup();
    harness.targets = [];
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    harness.prepareGate = {
      started: started.resolve,
      release: release.promise,
    };
    render(<MoveSurface />, { wrapper: fixture.Wrapper });
    fireEvent.click(
      await screen.findByRole("button", { name: "Locate on this host…" }),
    );
    const picker = useRemoteFolderPickerStore.getState();
    expect(picker.client?.getActiveHostId()).toBe(TARGET_HOST);

    await act(async () => {
      picker.settle({ kind: "prepare", folderPaths: ["/located"] });
      await started.promise;
    });
    expect(useRemoteFolderPickerStore.getState().open).toBe(false);
    expect(
      screen.getByRole("button", { name: "Move" }).matches(":disabled"),
    ).toBe(true);
    expect(
      screen.getByRole("button", { name: "Add folder" }).matches(":disabled"),
    ).toBe(true);
    expect(
      screen.getByRole("button", { name: "Move to" }).matches(":disabled"),
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Move" }));
    expect(movePressed).not.toHaveBeenCalled();

    release.resolve();
    await screen.findByRole("button", { name: "Move without located" });
    fireEvent.click(screen.getByRole("button", { name: "Move" }));
    expect(movePressed).toHaveBeenCalledWith({
      entries: [
        expect.objectContaining({
          workspacePath: "/located",
          kind: "worktree",
        }),
      ],
    });
  });

  it("retains a target-only folder for an unbound bot and lets it be removed", async () => {
    const fixture = setup();
    harness.sourceEntries = [];
    harness.git = false;
    harness.readTarget.mockResolvedValue({
      binding: { entries: [{ ...kept, mode: "local", worktreePath: null }] },
      missingWorktreePaths: [],
    });
    const { result } = mount(fixture, true);
    await waitFor(() =>
      expect(result.current.pairs?.[0].row.source).toBeNull(),
    );
    expect(result.current.intent?.entries).toMatchObject([
      {
        workspacePath: kept.workspacePath,
        kind: "local",
        repoIdentifier: null,
      },
    ]);
    act(() =>
      result.current.update(new Map([["kept:" + kept.workspacePath, null]])),
    );
    await waitFor(() => expect(result.current.intent).toEqual({ entries: [] }));
    expect(result.current.pairs).toEqual([]);
  });

  function cacheSourceFolder() {
    vi.mocked(readLastLiveChat).mockReturnValue({
      folders: [
        { entry: sourceEntry, summary: summary(SOURCE_PATH), missing: false },
      ],
      usage: null,
    });
  }

  it("keeps an edit made offline while the source reconnects", async () => {
    const fixture = setup();
    cacheSourceFolder();
    const view = render(<MoveSurface online={false} />, {
      wrapper: fixture.Wrapper,
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Move without app" }),
    );
    await screen.findByText("Move without this folder");

    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    harness.sourceReadGate = {
      started: started.resolve,
      release: release.promise,
    };
    view.rerender(<MoveSurface online />);
    await started.promise;
    const move = screen.getByRole<HTMLButtonElement>("button", {
      name: "Move",
    });
    expect(move.disabled).toBe(true);
    fireEvent.click(move);
    expect(movePressed).not.toHaveBeenCalled();

    release.resolve();
    await screen.findByText("Move without this folder");
    fireEvent.click(screen.getByRole("button", { name: "Move" }));
    expect(movePressed).toHaveBeenCalledWith({ entries: [] });
  });

  it("uses last live folders offline and omits the intent if they were never known", async () => {
    const fixture = setup();
    const unknown = mount(fixture, false);
    await waitFor(() => expect(harness.readTarget).toHaveBeenCalledTimes(1));
    expect(unknown.result.current.intent).toBeUndefined();
    unknown.unmount();
    cacheSourceFolder();
    const known = mount(fixture, false);
    await waitFor(() =>
      expect(known.result.current.intent?.entries[0]).toMatchObject({
        kind: "worktree",
        branch: { name: "feature" },
      }),
    );
    expect(readLastLiveChat).toHaveBeenCalledWith("viewer-1", {
      epicId: params.epicId,
      chatId: params.chatId,
      hostId: SOURCE_HOST,
    });
  });

  it("discards a late target read after switching away and back", async () => {
    const fixture = setup();
    const late = Promise.withResolvers<WorktreeGetBindingResponse>();
    harness.readTarget.mockReturnValueOnce(late.promise);
    const view = mount(fixture, true);
    await waitFor(() => expect(harness.readTarget).toHaveBeenCalledTimes(1));
    expect(view.result.current.checking).toBe(true);
    view.rerender({ host: SOURCE_HOST });
    view.rerender({ host: TARGET_HOST });
    await waitFor(() =>
      expect(view.result.current.intent?.entries[0].workspacePath).toBe(
        TARGET_PATH,
      ),
    );
    await act(async () => {
      late.resolve({ binding: { entries: [kept] }, missingWorktreePaths: [] });
      await late.promise;
    });
    expect(view.result.current.intent?.entries[0].workspacePath).toBe(
      TARGET_PATH,
    );
  });

  it("discards a prepared selection from a previous visit to the same computer", async () => {
    const view = mount(setup(), true);
    await waitFor(() =>
      expect(view.result.current.intent?.entries).toHaveLength(1),
    );
    const late = Promise.withResolvers<void>();
    let done: Promise<void>;
    act(() => {
      done = view.result.current.prepare(async () => {
        await late.promise;
        return new Map([["source:" + SOURCE_PATH, null]]);
      });
    });
    view.rerender({ host: SOURCE_HOST });
    view.rerender({ host: TARGET_HOST });
    await waitFor(() =>
      expect(view.result.current.intent?.entries).toHaveLength(1),
    );
    await act(async () => {
      late.resolve();
      await done;
    });
    expect(view.result.current.intent?.entries[0].workspacePath).toBe(
      TARGET_PATH,
    );
  });

  it("offers a retry after the target binding read fails and recovers on retry", async () => {
    const fixture = setup();
    harness.failTargetBinding = true;
    const rendered = mount(fixture, true);
    await waitFor(() => expect(rendered.result.current.retry).not.toBeNull());
    expect(rendered.result.current.intent).toBeUndefined();
    expect(rendered.result.current.blocked).toBe(false);

    harness.failTargetBinding = false;
    act(() => rendered.result.current.retry?.());
    await waitFor(() =>
      expect(rendered.result.current.intent?.entries).toHaveLength(1),
    );
    expect(rendered.result.current.retry).toBeNull();
  });

  it("keeps a removal and an added folder when a branch read fails, blocking Move until retry succeeds", async () => {
    const fixture = setup();
    render(<MoveSurface />, { wrapper: fixture.Wrapper });
    fireEvent.click(
      await screen.findByRole("button", { name: "Move without app" }),
    );
    harness.failBranches = true;
    fireEvent.click(screen.getByRole("button", { name: "Add folder" }));
    act(() =>
      useRemoteFolderPickerStore
        .getState()
        .settle({ kind: "prepare", folderPaths: ["/work/extra"] }),
    );
    const retry = await screen.findByRole("button", { name: "Try again" });
    fireEvent.click(screen.getByRole("button", { name: "Move" }));
    expect(movePressed).not.toHaveBeenCalled();

    harness.failBranches = false;
    fireEvent.click(retry);
    await screen.findByRole("button", { name: "Move without extra" });
    fireEvent.click(screen.getByRole("button", { name: "Move" }));
    expect(movePressed).toHaveBeenCalledWith({
      entries: [
        {
          workspacePath: "/work/extra",
          repoIdentifier: REPO,
          kind: "local",
          isPrimary: true,
        },
      ],
    });
  });

  it("keeps edited intent unavailable when the target no longer supports 1.3", async () => {
    const fixture = setup();
    const rendered = mount(fixture, true);
    await waitFor(() =>
      expect(rendered.result.current.intent?.entries).toHaveLength(1),
    );
    act(() =>
      rendered.result.current.update(
        new Map([
          [
            `source:${SOURCE_PATH}`,
            {
              folder: { workspacePath: TARGET_PATH, repoIdentifier: REPO },
              choice: {
                workspacePath: TARGET_PATH,
                repoIdentifier: REPO,
                isPrimary: true,
                kind: "local",
              },
            },
          ],
        ]),
      ),
    );

    act(() =>
      recordNegotiatedHostManifest(TARGET_HOST, {
        "chat.continueHere": { major: 1, minor: 2 },
      }),
    );

    await waitFor(() => expect(rendered.result.current.intent).toBeUndefined());
    expect(rendered.result.current.pairs).toBeNull();
    expect(rendered.result.current.blocked).toBe(true);
    expect(rendered.result.current.retry).not.toBeNull();

    act(() =>
      recordNegotiatedHostManifest(TARGET_HOST, {
        "chat.continueHere": { major: 1, minor: 3 },
        "workspace.prepareFolders": { major: 1, minor: 4 },
      }),
    );
    await waitFor(() =>
      expect(rendered.result.current.intent?.entries).toHaveLength(1),
    );
    expect(rendered.result.current.intent?.entries[0].kind).toBe("local");
  });
});
