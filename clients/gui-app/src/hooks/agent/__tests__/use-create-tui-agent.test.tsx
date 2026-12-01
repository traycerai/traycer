import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import type { TuiHarnessId } from "@traycer/protocol/persistence/epic/schemas";

const hookMocks = vi.hoisted(() => ({
  request: vi.fn<(method: string, payload: unknown) => Promise<unknown>>(),
  openTile: vi.fn(),
  /** The epic's nested-focus seam, as `useEpicTileNavigation` receives it. */
  navigateNested: vi.fn(),
  /** The seam each `openTileWithNavigation` call was handed. */
  navigationSeams: new Array<NavigateNestedFocus>(),
  markArtifactPendingCreate: vi.fn(),
  unmarkArtifactPendingCreate: vi.fn(),
}));

interface FakeHostClient {
  readonly request: typeof hookMocks.request;
  readonly getActiveHostId: () => string;
  readonly onChange: (cb: () => void) => () => void;
  /**
   * Production resolves the app-wide host through the spine's id-pinned
   * requester (redesign P4.2), and this fixture reaches that path
   * transitively - `useAddressableHostId` calls it on whatever client the
   * binding hands over. A stub missing it takes the subject down at first
   * render rather than failing an assertion. One host here means the
   * requester IS the client.
   */
  readonly createRequesterForHostId: (hostId: string | null) => FakeHostClient;
  /**
   * Read alongside the host id by `useReactiveHostReadiness`, which is what
   * `useAddressableHostId` projects through since P4.2. Adding only the
   * requester exposed this one: the two symbols are one shape, and a stub of
   * a typed surface has to carry the whole shape production calls.
   */
  readonly getRequestContextUserId: () => string | null;
}

const fakeHostClient: FakeHostClient = {
  request: hookMocks.request,
  getActiveHostId: () => "host-test",
  onChange: (_cb: () => void) => () => undefined,
  createRequesterForHostId: () => fakeHostClient,
  getRequestContextUserId: () => "user-test",
};

vi.mock("@/lib/host", () => ({
  useHostClient: () => fakeHostClient,
  // The SPINE, a separate export.
  useHostRuntimeClient: () => fakeHostClient,
  useHostBinding: () => ({ hostClient: fakeHostClient }),
}));

vi.mock("@/lib/host/runtime", () => ({
  useHostClient: () => fakeHostClient,
  // The SPINE, a separate export.
  useHostRuntimeClient: () => fakeHostClient,
  useHostBinding: () => ({ hostClient: fakeHostClient }),
}));

// The placeholder open goes through the one `openTile` seam, so the spy
// receives the whole intent (target tab, gesture, placement, dedupe) and the
// assertions below read the placement decision straight off it.
// Only the hook's selector reads are stubbed. The epic registry's own modules
// read and watch the real store outside React.
vi.mock("@/stores/epics/canvas/store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/epics/canvas/store")>();
  return {
    ...actual,
    useEpicCanvasStore: Object.assign(
      <T,>(selector: (s: unknown) => T): T =>
        selector({
          markArtifactPendingCreate: hookMocks.markArtifactPendingCreate,
          unmarkArtifactPendingCreate: hookMocks.unmarkArtifactPendingCreate,
        }),
      {
        getState: actual.useEpicCanvasStore.getState,
        subscribe: actual.useEpicCanvasStore.subscribe,
      },
    ),
  };
});

// `useEpicTileNavigation` itself stays REAL, so the test also proves the hook
// commits through the nested-focus route boundary rather than mutating
// the canvas behind it: the executor seam is captured and compared against the
// epic's own `navigateNestedFocus`.
vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation: () => hookMocks.navigateNested,
}));

vi.mock("@/lib/canvas/tile-open/open-tile", () => ({
  MANUAL_TILE_OPEN: { createTab: true, pipOrigin: "manual" },
  commitWithoutNavigation: (
    _epicId: string,
    _tabId: string,
    prepare: () => unknown,
  ) => prepare(),
  openTileWithNavigation: (
    intent: TileOpenIntent,
    navigateNested: NavigateNestedFocus,
  ) => {
    hookMocks.navigationSeams.push(navigateNested);
    hookMocks.openTile(intent);
    return null;
  },
}));

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

// Real `useHostSupportsMethod` fails closed (no negotiated manifest exists
// under jsdom), which would silently skip the preflight in every test here.
// Stubbed `true` by default so the ordering test below can actually exercise
// the preflight-before-worktree path. Individual tests can override via
// `useTuiForkProfileSupportedMock.mockReturnValue(false)` for the
// capability-unsupported case. The hook is read on every render, so a
// one-shot override would revert to `true` mid-test.
const useTuiForkProfileSupportedMock = vi.hoisted(() => vi.fn(() => true));
vi.mock("@/hooks/agent/use-tui-fork-profile-support", () => ({
  VALIDATE_TUI_FORK_PROFILE_METHOD: "agent.tui.validateForkProfile",
  useTuiForkProfileSupported: () => useTuiForkProfileSupportedMock(),
}));

import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { toast } from "sonner";
import {
  type CreateTuiAgentStatus,
  useCreateTuiAgent,
} from "@/hooks/agent/use-create-tui-agent";
import { TuiForkProfileRejectedError } from "@/lib/tui-fork-profile-rejection";
import { peekPreparedTerminalAgentLaunch } from "@/stores/terminals/prepared-terminal-agent-launch-store";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  mountEpicSession,
  openLoadedEpicSession,
  replaceMountedEpicSession,
  tuiAgentListRow,
} from "@/lib/registries/test-support/epic-session-swap-test-support";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";

const EPIC_ID = "epic-1";
const TAB_ID = "tab-1";
const WORKSPACE_PATH = "/tmp/workspace-a";
const SECOND_WORKSPACE_PATH = "/tmp/workspace-b";

function queryClientWrapper(
  queryClient: QueryClient,
): (props: { readonly children: ReactNode }) => ReactNode {
  return function QueryClientWrapper(props: { readonly children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
  };
}

interface CapturedCall {
  readonly method: string;
  readonly payload: unknown;
}

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
}

const startSessionResponse = {
  harnessSessionId: "harness-session-1",
  terminalShellCommand: "claude",
  terminalShellArgs: ["--resume", "harness-session-1"],
  hostId: "host-test",
  workingDirectory: "/tmp/worktree/feature-x",
  workspaceFolders: [WORKSPACE_PATH],
  worktreeBusyPaths: [],
  harnessId: "claude" as const,
};

// worktree.create resolves per-entry; echo an `ok` row for every requested
// entry so the dispatch's partial-failure gate sees a full success.
function worktreeCreateOkResponse(payload: unknown): unknown {
  const entries =
    (payload as { entries?: ReadonlyArray<{ workspacePath: string }> })
      .entries ?? [];
  return {
    binding: { entries: [] },
    perEntry: entries.map((entry) => ({
      workspacePath: entry.workspacePath,
      ok: true,
      worktreePath: null,
      branch: null,
      errorMessage: null,
    })),
  };
}

function setupSequencedMock(): {
  readonly calls: ReadonlyArray<CapturedCall>;
} {
  const calls: CapturedCall[] = [];
  hookMocks.request.mockImplementation((method, payload) => {
    calls.push({ method, payload });
    if (method === "agent.tui.prepareLaunch") {
      return Promise.resolve(startSessionResponse);
    }
    if (method === "epic.createTuiAgent") {
      return Promise.resolve({
        tuiAgentId:
          (payload as { tuiAgentId?: string | null }).tuiAgentId ?? "server-id",
      });
    }
    return Promise.resolve(worktreeCreateOkResponse(payload));
  });
  return { calls };
}

describe("useCreateTuiAgent", () => {
  beforeEach(() => {
    hookMocks.request.mockReset();
    hookMocks.openTile.mockReset();
    hookMocks.navigationSeams.length = 0;
    hookMocks.markArtifactPendingCreate.mockReset();
    hookMocks.unmarkArtifactPendingCreate.mockReset();
    useTuiForkProfileSupportedMock.mockReset();
    useTuiForkProfileSupportedMock.mockReturnValue(true);
  });

  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
  });

  it.each(["after", "before"] as const)(
    "finishes the launch when the agent lands only in a session swapped in during the wait, %s the swap",
    async (landed) => {
      setupSequencedMock();
      const outgoing = openLoadedEpicSession(EPIC_ID);
      mountEpicSession(outgoing);
      // Spied after the mount, so the next subscriber is the launch's own wait.
      const waitSubscribed = vi.spyOn(outgoing.store, "subscribe");
      const queryClient = makeQueryClient();
      const { result } = renderHook(() => useCreateTuiAgent(), {
        wrapper: queryClientWrapper(queryClient),
      });

      const created = result.current.create({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        parentId: null,
        title: "",
        placement: null,
        harnessId: "claude",
        model: null,
        reasoningEffort: null,
        forkSourceHarnessSessionId: null,
        sourceTuiAgentId: null,
        sourceProfileId: null,
        onStatusChange: null,
        workspaceMode: "inherit",
        worktreeIntent: null,
        terminalAgentArgs: null,
        profileId: null,
      });
      await waitFor(() => expect(waitSubscribed).toHaveBeenCalled());
      expect(hookMocks.markArtifactPendingCreate).toHaveBeenCalledTimes(1);
      expect(hookMocks.unmarkArtifactPendingCreate).not.toHaveBeenCalled();
      const tuiAgentId: unknown =
        hookMocks.markArtifactPendingCreate.mock.calls[0][0];
      if (typeof tuiAgentId !== "string") {
        throw new Error("expected the minted terminal agent id");
      }

      const successor = openLoadedEpicSession(EPIC_ID);
      const landInSuccessor = (): void => {
        successor.store
          .getState()
          .applyTuiAgentRecords([tuiAgentListRow(tuiAgentId, "")], null);
        expect(successor.store.getState().tuiAgents.allIds).toEqual([
          tuiAgentId,
        ]);
      };
      act(() => {
        if (landed === "before") landInSuccessor();
        replaceMountedEpicSession(outgoing, successor);
        if (landed === "after") landInSuccessor();
      });

      // This wait gives up long before the launch's own 30 s bound.
      await waitFor(() =>
        expect(hookMocks.unmarkArtifactPendingCreate).toHaveBeenCalledWith(
          tuiAgentId,
        ),
      );
      await expect(created).resolves.toBe(tuiAgentId);
    },
  );

  it("aborts the launch when worktree.create reports a per-entry failure", async () => {
    const calls: CapturedCall[] = [];
    hookMocks.request.mockImplementation((method, payload) => {
      calls.push({ method, payload });
      if (method === "worktree.create") {
        // RPC resolves, but the host failed the folder's worktree.
        return Promise.resolve({
          binding: { entries: [] },
          perEntry: [
            {
              workspacePath: WORKSPACE_PATH,
              ok: false,
              worktreePath: null,
              branch: null,
              errorMessage: "branch already exists",
            },
          ],
        });
      }
      if (method === "epic.createTuiAgent") {
        return Promise.resolve({ tuiAgentId: "server-id" });
      }
      return Promise.resolve(worktreeCreateOkResponse(payload));
    });
    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });

    const intent: WorktreeIntent = {
      entries: [
        {
          kind: "worktree",
          scripts: null,
          workspacePath: WORKSPACE_PATH,
          repoIdentifier: { owner: "traycerai", repo: "traycer" },
          isPrimary: true,
          branch: {
            type: "new",
            name: "traycer/fix-x",
            source: "main",
            carryUncommittedChanges: false,
          },
        },
      ],
    };

    await act(async () => {
      await expect(
        result.current.create({
          epicId: EPIC_ID,
          tabId: TAB_ID,
          parentId: null,
          title: "",
          placement: null,
          harnessId: "claude",
          model: null,
          reasoningEffort: null,
          forkSourceHarnessSessionId: null,
          sourceTuiAgentId: null,
          sourceProfileId: null,
          onStatusChange: null,
          workspaceMode: "inherit",
          worktreeIntent: intent,
          terminalAgentArgs: null,
          profileId: null,
        }),
      ).rejects.toThrow(/Couldn't prepare the folder .* branch already exists/);
    });

    // Launching against the partial binding never proceeds to harness work.
    const methodOrder = calls.map((call) => call.method);
    expect(methodOrder).toContain("worktree.create");
    expect(methodOrder).not.toContain("agent.tui.prepareLaunch");
    expect(methodOrder).not.toContain("epic.createTuiAgent");

    // The host's causal per-entry reason reaches the toast, not just the
    // folder-name headline.
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
      'Couldn\'t prepare the folder for "workspace-a". The terminal agent was not launched.',
      expect.objectContaining({ description: "branch already exists" }),
    );
  });

  it("does not borrow a later entry's reason for the folder the message names", async () => {
    vi.mocked(toast.error).mockClear();
    hookMocks.request.mockImplementation((method, payload) => {
      if (method === "worktree.create") {
        // Both entries failed, but only the SECOND carries a reason. The
        // headline names the first, so attributing the second's message to it
        // would misreport which folder hit what.
        return Promise.resolve({
          binding: { entries: [] },
          perEntry: [
            {
              workspacePath: WORKSPACE_PATH,
              ok: false,
              worktreePath: null,
              branch: null,
              errorMessage: null,
            },
            {
              workspacePath: SECOND_WORKSPACE_PATH,
              ok: false,
              worktreePath: null,
              branch: null,
              errorMessage: "branch already exists",
            },
          ],
        });
      }
      return Promise.resolve(worktreeCreateOkResponse(payload));
    });
    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });

    const worktreeEntry = (
      workspacePath: string,
    ): WorktreeIntent["entries"][number] => ({
      kind: "worktree",
      scripts: null,
      workspacePath,
      repoIdentifier: { owner: "traycerai", repo: "traycer" },
      isPrimary: workspacePath === WORKSPACE_PATH,
      branch: {
        type: "new",
        name: "traycer/fix-x",
        source: "main",
        carryUncommittedChanges: false,
      },
    });
    const intent: WorktreeIntent = {
      entries: [
        worktreeEntry(WORKSPACE_PATH),
        worktreeEntry(SECOND_WORKSPACE_PATH),
      ],
    };

    await act(async () => {
      await expect(
        result.current.create({
          epicId: EPIC_ID,
          tabId: TAB_ID,
          parentId: null,
          title: "",
          placement: null,
          harnessId: "claude",
          model: null,
          reasoningEffort: null,
          forkSourceHarnessSessionId: null,
          sourceTuiAgentId: null,
          sourceProfileId: null,
          onStatusChange: null,
          workspaceMode: "inherit",
          worktreeIntent: intent,
          terminalAgentArgs: null,
          profileId: null,
        }),
      ).rejects.toThrow(/^Couldn't prepare the folder for 2 folders/);
    });

    // Falls back to the folder-only headline: no description, and the other
    // folder's reason never rides along.
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
      'Couldn\'t prepare the folder for 2 folders, starting with "workspace-a". The terminal agent was not launched.',
    );
  });

  it("Worktree-mode (create) dispatches worktree.create BEFORE agent.tui.prepareLaunch", async () => {
    const { calls } = setupSequencedMock();
    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });

    const intent: WorktreeIntent = {
      entries: [
        {
          kind: "worktree",
          scripts: null,
          workspacePath: WORKSPACE_PATH,
          repoIdentifier: { owner: "traycerai", repo: "traycer" },
          isPrimary: true,
          branch: {
            type: "new",
            name: "traycer/fix-x",
            source: "main",
            carryUncommittedChanges: false,
          },
        },
      ],
    };

    await act(async () => {
      await result.current.create({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        parentId: null,
        title: "",
        placement: null,
        harnessId: "claude",
        model: null,
        reasoningEffort: null,
        forkSourceHarnessSessionId: null,
        sourceTuiAgentId: null,
        sourceProfileId: null,
        onStatusChange: null,
        workspaceMode: "inherit",
        worktreeIntent: intent,
        terminalAgentArgs: null,
        profileId: null,
      });
    });

    const methodOrder = calls.map((call) => call.method);
    const createIdx = methodOrder.indexOf("worktree.create");
    const startIdx = methodOrder.indexOf("agent.tui.prepareLaunch");
    const persistIdx = methodOrder.indexOf("epic.createTuiAgent");
    expect(createIdx).toBeGreaterThanOrEqual(0);
    expect(startIdx).toBeGreaterThan(createIdx);
    expect(persistIdx).toBeGreaterThan(startIdx);

    // The same client-minted id is plumbed through every call so the
    // host's binding row, the harness preparation, and the persisted
    // record all reference one terminal-agent identity.
    const createPayload = calls[createIdx].payload as { ownerId: string };
    const startPayload = calls[startIdx].payload as {
      tuiAgentId: string | null;
      agentMode: string;
    };
    const persistPayload = calls[persistIdx].payload as {
      tuiAgentId: string | null | undefined;
      agentMode: string;
    };
    expect(createPayload.ownerId).toBeTruthy();
    expect(startPayload.tuiAgentId).toBe(createPayload.ownerId);
    expect(persistPayload.tuiAgentId).toBe(createPayload.ownerId);
    expect(startPayload.agentMode).toBe("regular");
    expect(persistPayload.agentMode).toBe("regular");

    queryClient.clear();
  });

  it("forwards edited landing terminal-agent args to prepare and persisted record", async () => {
    const { calls } = setupSequencedMock();
    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });

    const intent: WorktreeIntent = {
      entries: [
        {
          kind: "worktree",
          scripts: null,
          workspacePath: WORKSPACE_PATH,
          repoIdentifier: null,
          isPrimary: true,
          branch: {
            type: "new",
            name: "traycer/args-x",
            source: "main",
            carryUncommittedChanges: false,
          },
        },
      ],
    };

    await act(async () => {
      await result.current.create({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        parentId: null,
        title: "",
        placement: null,
        harnessId: "claude",
        model: null,
        reasoningEffort: null,
        forkSourceHarnessSessionId: null,
        sourceTuiAgentId: null,
        sourceProfileId: null,
        onStatusChange: null,
        workspaceMode: "inherit",
        worktreeIntent: intent,
        terminalAgentArgs: "--dangerously-skip-permissions",
        profileId: null,
      });
    });

    const prepareCall = calls.find(
      (c) => c.method === "agent.tui.prepareLaunch",
    );
    const persistCall = calls.find((c) => c.method === "epic.createTuiAgent");
    expect(prepareCall).toBeDefined();
    expect(persistCall).toBeDefined();
    expect(
      (
        prepareCall?.payload as {
          readonly terminalAgentArgs: string | null;
        }
      ).terminalAgentArgs,
    ).toBe("--dangerously-skip-permissions");
    expect(
      (
        persistCall?.payload as {
          readonly terminalAgentArgs: string | null;
        }
      ).terminalAgentArgs,
    ).toBe("--dangerously-skip-permissions");

    queryClient.clear();
  });

  it("fork launches wait for the forked session before opening the canvas placeholder", async () => {
    const calls: CapturedCall[] = [];
    const statuses: CreateTuiAgentStatus[] = [];
    const startState: {
      resolve: ((value: unknown) => void) | null;
    } = { resolve: null };
    hookMocks.request.mockImplementation((method, payload) => {
      calls.push({ method, payload });
      if (method === "agent.tui.prepareLaunch") {
        return new Promise<unknown>((resolve) => {
          startState.resolve = resolve;
        });
      }
      if (method === "epic.createTuiAgent") {
        return Promise.resolve({
          tuiAgentId:
            (payload as { tuiAgentId?: string | null }).tuiAgentId ??
            "server-id",
        });
      }
      return Promise.resolve(worktreeCreateOkResponse(payload));
    });
    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });

    const createState: {
      promise: Promise<string | null> | null;
    } = { promise: null };
    act(() => {
      createState.promise = result.current.create({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        parentId: "source-parent",
        title: "Fork - Source terminal",
        placement: null,
        harnessId: "claude",
        model: "claude-sonnet-4",
        reasoningEffort: "high",
        forkSourceHarnessSessionId: "source-harness-session",
        sourceTuiAgentId: "source-tui-agent-id",
        sourceProfileId: null,
        onStatusChange: (nextStatus) => statuses.push(nextStatus),
        workspaceMode: "inherit",
        worktreeIntent: null,
        terminalAgentArgs: "--allowedTools Edit",
        profileId: null,
      });
    });

    await waitFor(() => {
      expect(startState.resolve).not.toBeNull();
    });
    expect(statuses).toEqual(["forking-session"]);
    expect(hookMocks.openTile).not.toHaveBeenCalled();
    expect(hookMocks.markArtifactPendingCreate).not.toHaveBeenCalled();
    expect(calls.some((c) => c.method === "epic.createTuiAgent")).toBe(false);

    const resolveStartSession = startState.resolve;
    const pendingCreate = createState.promise;
    if (resolveStartSession === null || pendingCreate === null) {
      throw new Error("fork launch did not start");
    }
    await act(async () => {
      resolveStartSession({
        ...startSessionResponse,
        terminalShellArgs: [
          "--resume",
          "source-harness-session",
          "--fork-session",
          "--session-id",
          "harness-session-1",
        ],
      });
      await pendingCreate;
    });

    const prepareCall = calls.find(
      (c) => c.method === "agent.tui.prepareLaunch",
    );
    const persistCall = calls.find((c) => c.method === "epic.createTuiAgent");
    expect(prepareCall).toBeDefined();
    expect(persistCall).toBeDefined();
    const preparePayload = prepareCall?.payload as {
      readonly forkSourceHarnessSessionId: string | null;
      readonly forkSourceTuiAgentId: string | null;
      readonly harnessSessionId: string | null;
      readonly terminalAgentArgs: string | null;
    };
    const persistPayload = persistCall?.payload as {
      readonly tuiAgentId: string | null;
      readonly parentId: string | null;
      readonly title: string;
      readonly harnessSessionId: string | null;
      readonly terminalAgentArgs: string | null;
      readonly forkSourceHarnessSessionId: string | null;
    };
    expect(preparePayload.forkSourceHarnessSessionId).toBe(
      "source-harness-session",
    );
    expect(preparePayload.forkSourceTuiAgentId).toBe("source-tui-agent-id");
    expect(preparePayload.harnessSessionId).toBeNull();
    expect(preparePayload.terminalAgentArgs).toBe("--allowedTools Edit");
    expect(persistPayload.parentId).toBe("source-parent");
    expect(persistPayload.title).toBe("Fork - Source terminal");
    expect(persistPayload.harnessSessionId).toBe("harness-session-1");
    expect(persistPayload.terminalAgentArgs).toBe("--allowedTools Edit");
    // Renderer must thread the source into BOTH prepare and create - the
    // host persists this create-side field as durable retry provenance
    // (pendingForkSourceHarnessSessionId); if only prepare carried it, the
    // direct-GUI fork would silently lose retry provenance again.
    expect(persistPayload.forkSourceHarnessSessionId).toBe(
      "source-harness-session",
    );
    if (persistPayload.tuiAgentId === null) {
      throw new Error("fork create did not pass a client-minted tuiAgentId");
    }
    expect(
      peekPreparedTerminalAgentLaunch(persistPayload.tuiAgentId),
    ).toStrictEqual({
      cwd: "/tmp/worktree/feature-x",
      shellCommand: "claude",
      shellArgs: [
        "--resume",
        "source-harness-session",
        "--fork-session",
        "--session-id",
        "harness-session-1",
      ],
      worktreeBusyPaths: [],
    });
    expect(statuses).toEqual(["forking-session", "starting-terminal"]);
    expect(hookMocks.openTile).toHaveBeenCalledTimes(1);
    expect(hookMocks.openTile).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { tabId: TAB_ID },
        gesture: "explicit",
        node: expect.objectContaining({
          type: "terminal-agent",
          name: "Fork - Source terminal",
          pendingTuiHarnessId: "claude",
        }) as EpicCanvasTileRef,
      }),
    );

    queryClient.clear();
  });

  it("cross-profile fork preflight rejection dispatches NOTHING - no worktree.create, no prepareLaunch, no createTuiAgent, no placeholder", async () => {
    const calls: CapturedCall[] = [];
    hookMocks.request.mockImplementation((method, payload) => {
      calls.push({ method, payload });
      if (method === "agent.tui.validateForkProfile") {
        return Promise.resolve({
          verdicts: [
            {
              targetProfileId: "profile-a",
              admitted: true,
              subcode: null,
              message: null,
            },
            {
              targetProfileId: "profile-b",
              admitted: false,
              subcode: "SCOPE_MISMATCH",
              message:
                "harness 'claude' source profile 'profile-a' and target profile 'profile-b' do not share a continuation scope.",
            },
          ],
        });
      }
      // Every other method is a bug if reached from this test - a rejected
      // preflight must short-circuit BEFORE any of them dispatch.
      return Promise.reject(
        new Error(`unexpected call to ${method} after preflight rejection`),
      );
    });

    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });

    // An explicit worktree intent is present precisely to prove it is never
    // dispatched - the preflight must reject BEFORE `dispatchWorktreeIntent`
    // (client-side ordering).
    const intent: WorktreeIntent = {
      entries: [
        {
          kind: "worktree",
          scripts: null,
          workspacePath: WORKSPACE_PATH,
          repoIdentifier: null,
          isPrimary: true,
          branch: {
            type: "new",
            name: "traycer/cross-profile-fork",
            source: "main",
            carryUncommittedChanges: false,
          },
        },
      ],
    };

    let caught: unknown = null;
    await act(async () => {
      try {
        await result.current.create({
          epicId: EPIC_ID,
          tabId: TAB_ID,
          parentId: "source-parent",
          title: "Continue - profile-b",
          placement: null,
          harnessId: "claude",
          model: null,
          reasoningEffort: null,
          forkSourceHarnessSessionId: "source-harness-session",
          sourceTuiAgentId: "source-tui-agent-id",
          sourceProfileId: "profile-a",
          onStatusChange: null,
          workspaceMode: "inherit",
          worktreeIntent: intent,
          terminalAgentArgs: null,
          profileId: "profile-b",
        });
      } catch (error) {
        caught = error;
      }
    });

    expect(caught).toBeInstanceOf(TuiForkProfileRejectedError);
    expect((caught as TuiForkProfileRejectedError).subcode).toBe(
      "SCOPE_MISMATCH",
    );

    const methodOrder = calls.map((call) => call.method);
    expect(methodOrder).toEqual(["agent.tui.validateForkProfile"]);
    expect(methodOrder).not.toContain("worktree.create");
    expect(methodOrder).not.toContain("agent.tui.prepareLaunch");
    expect(methodOrder).not.toContain("epic.createTuiAgent");
    // Nothing created: no placeholder tab, no pending-create mark.
    expect(hookMocks.openTile).not.toHaveBeenCalled();
    expect(hookMocks.markArtifactPendingCreate).not.toHaveBeenCalled();
    expect(hookMocks.unmarkArtifactPendingCreate).not.toHaveBeenCalled();

    queryClient.clear();
  });

  it("amend-02: a tombstoned-source fork to ambient is ADMITTED by the real preflight and proceeds through the full create sequence", async () => {
    // Host-verdict-driven, not a mocked-create-only assertion (amend-02
    // requirement #4): `sourceProfileId` is a raw, no-longer-live managed
    // profile and `profileId` (the target) is ambient (`null`) - genuinely
    // different, so `resolveForkProfilePreflightTarget` must NOT skip the
    // preflight (unlike the same-profile case below). The mocked verdict
    // mirrors exactly what `tui-fork-scope-guard-tombstoned-source-
    // exemption.test.ts` proves the REAL host now returns for
    // source=tombstoned-partial-overlay, target=ambient: `admitted: true`.
    const calls: CapturedCall[] = [];
    hookMocks.request.mockImplementation((method, payload) => {
      calls.push({ method, payload });
      if (method === "agent.tui.validateForkProfile") {
        return Promise.resolve({
          verdicts: [
            {
              targetProfileId: null,
              admitted: true,
              subcode: null,
              message: null,
            },
          ],
        });
      }
      if (method === "agent.tui.prepareLaunch") {
        return Promise.resolve(startSessionResponse);
      }
      if (method === "epic.createTuiAgent") {
        return Promise.resolve({
          tuiAgentId:
            (payload as { tuiAgentId?: string | null }).tuiAgentId ??
            "server-id",
        });
      }
      return Promise.resolve(worktreeCreateOkResponse(payload));
    });

    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });

    await act(async () => {
      await result.current.create({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        parentId: "source-parent",
        title: "Continue - ambient",
        placement: null,
        harnessId: "claude",
        model: null,
        reasoningEffort: null,
        forkSourceHarnessSessionId: "source-harness-session",
        sourceTuiAgentId: "source-tui-agent-id",
        sourceProfileId: "tombstoned-uuid",
        onStatusChange: null,
        workspaceMode: "inherit",
        worktreeIntent: null,
        terminalAgentArgs: null,
        profileId: null,
      });
    });

    const methodOrder = calls.map((c) => c.method);
    // Preflight was genuinely engaged (proves the source identity is not
    // mistaken for a trivial same-profile skip)...
    expect(methodOrder).toContain("agent.tui.validateForkProfile");
    // ...and, admitted, the full sequence actually completes.
    expect(methodOrder).toContain("agent.tui.prepareLaunch");
    expect(methodOrder).toContain("epic.createTuiAgent");

    queryClient.clear();
  });

  it("same-profile fork skips the preflight round trip entirely (no agent.tui.validateForkProfile call)", async () => {
    const { calls } = setupSequencedMock();

    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });

    await act(async () => {
      await result.current.create({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        parentId: "source-parent",
        title: "Fork - same profile",
        placement: null,
        harnessId: "claude",
        model: null,
        reasoningEffort: null,
        forkSourceHarnessSessionId: "source-harness-session",
        sourceTuiAgentId: "source-tui-agent-id",
        sourceProfileId: "profile-a",
        onStatusChange: null,
        workspaceMode: "inherit",
        worktreeIntent: null,
        terminalAgentArgs: null,
        profileId: "profile-a",
      });
    });

    expect(calls.map((c) => c.method)).not.toContain(
      "agent.tui.validateForkProfile",
    );

    queryClient.clear();
  });

  it("capability-unsupported host skips preflight on cross-profile fork but still threads forkSourceTuiAgentId onto prepareLaunch", async () => {
    // Host does not advertise agent.tui.validateForkProfile - client must
    // fail closed (skip preflight) and defer entirely to prepareLaunch's
    // authoritative guard. forkSourceTuiAgentId is still sent so the host
    // can take the exact-id path.
    useTuiForkProfileSupportedMock.mockReturnValue(false);
    const { calls } = setupSequencedMock();

    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });

    await act(async () => {
      await result.current.create({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        parentId: "source-parent",
        title: "Continue - profile-b (unsupported host)",
        placement: null,
        harnessId: "claude",
        model: null,
        reasoningEffort: null,
        forkSourceHarnessSessionId: "source-harness-session",
        sourceTuiAgentId: "source-tui-agent-id",
        sourceProfileId: "profile-a",
        onStatusChange: null,
        workspaceMode: "inherit",
        worktreeIntent: null,
        terminalAgentArgs: null,
        // Genuinely cross-profile - would preflight if supported.
        profileId: "profile-b",
      });
    });

    const methodOrder = calls.map((c) => c.method);
    expect(methodOrder).not.toContain("agent.tui.validateForkProfile");
    expect(methodOrder).toContain("agent.tui.prepareLaunch");
    const prepareCall = calls.find(
      (c) => c.method === "agent.tui.prepareLaunch",
    );
    expect(prepareCall).toBeDefined();
    const preparePayload = prepareCall?.payload as {
      readonly forkSourceTuiAgentId: string | null;
      readonly profileId: string | null;
    };
    expect(preparePayload.forkSourceTuiAgentId).toBe("source-tui-agent-id");
    expect(preparePayload.profileId).toBe("profile-b");

    queryClient.clear();
  });

  it("composite isPending is true while the preflight is held, and settles false once the whole create resolves (amend-01 P2)", async () => {
    const calls: CapturedCall[] = [];
    const preflightState: {
      resolve: ((value: unknown) => void) | null;
    } = { resolve: null };
    hookMocks.request.mockImplementation((method, payload) => {
      calls.push({ method, payload });
      if (method === "agent.tui.validateForkProfile") {
        return new Promise<unknown>((resolve) => {
          preflightState.resolve = resolve;
        });
      }
      if (method === "agent.tui.prepareLaunch") {
        return Promise.resolve(startSessionResponse);
      }
      if (method === "epic.createTuiAgent") {
        return Promise.resolve({
          tuiAgentId:
            (payload as { tuiAgentId?: string | null }).tuiAgentId ??
            "server-id",
        });
      }
      return Promise.resolve(worktreeCreateOkResponse(payload));
    });

    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });
    expect(result.current.isPending).toBe(false);

    const createState: {
      promise: Promise<string | null> | null;
    } = { promise: null };
    act(() => {
      createState.promise = result.current.create({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        parentId: "source-parent",
        title: "Continue - profile-b",
        placement: null,
        harnessId: "claude",
        model: null,
        reasoningEffort: null,
        forkSourceHarnessSessionId: "source-harness-session",
        sourceTuiAgentId: "source-tui-agent-id",
        sourceProfileId: "profile-a",
        onStatusChange: null,
        workspaceMode: "inherit",
        worktreeIntent: null,
        terminalAgentArgs: null,
        // Genuinely cross-profile so the preflight actually fires and holds.
        profileId: "profile-b",
      });
    });

    await waitFor(() => {
      expect(preflightState.resolve).not.toBeNull();
    });
    // The preflight mutation is the ONLY one in flight at this point - if the
    // composite excluded it, isPending would read false here even though a
    // resubmission mid-preflight is exactly what the composite exists to
    // prevent.
    expect(result.current.isPending).toBe(true);
    expect(calls.map((c) => c.method)).toEqual([
      "agent.tui.validateForkProfile",
    ]);

    const resolvePreflight = preflightState.resolve;
    const pendingCreate = createState.promise;
    if (resolvePreflight === null || pendingCreate === null) {
      throw new Error("preflight did not start");
    }
    await act(async () => {
      resolvePreflight({
        verdicts: [
          {
            targetProfileId: "profile-b",
            admitted: true,
            subcode: null,
            message: null,
          },
        ],
      });
      await pendingCreate;
    });

    // The underlying mutations' own `isPending` flags settle on their own
    // subsequent render tick after their promises resolve.
    await waitFor(() => {
      expect(result.current.isPending).toBe(false);
    });

    queryClient.clear();
  });

  it("opens the canvas tab placeholder BEFORE agent.tui.prepareLaunch blocks on setup", async () => {
    // Acceptance: "landing Worktree-mode terminal-agent navigates and
    // opens/persists a terminal-agent placeholder before setup
    // completion." The hook must call `openTile` before
    // `agent.tui.prepareLaunch` resolves so the user has a visible
    // terminal-agent canvas tab inside the Epic for the entire setup
    // wait. We block `agent.tui.prepareLaunch` on a manual resolver
    // and assert the placeholder is already open at that point.
    const calls: CapturedCall[] = [];
    const startResolvers: Array<(value: unknown) => void> = [];
    hookMocks.request.mockImplementation((method, payload) => {
      calls.push({ method, payload });
      if (method === "agent.tui.prepareLaunch") {
        return new Promise<unknown>((resolve) => {
          startResolvers.push(resolve);
        });
      }
      if (method === "epic.createTuiAgent") {
        return Promise.resolve({
          tuiAgentId:
            (payload as { tuiAgentId?: string | null }).tuiAgentId ??
            "server-id",
        });
      }
      return Promise.resolve(worktreeCreateOkResponse(payload));
    });

    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });

    const intent: WorktreeIntent = {
      entries: [
        {
          kind: "worktree",
          scripts: null,
          workspacePath: WORKSPACE_PATH,
          repoIdentifier: null,
          isPrimary: true,
          branch: {
            type: "new",
            name: "traycer/fix-x",
            source: "main",
            carryUncommittedChanges: false,
          },
        },
      ],
    };

    let createPromise: Promise<string | null> | null = null;
    act(() => {
      createPromise = result.current.create({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        parentId: null,
        title: "",
        placement: null,
        harnessId: "claude",
        model: null,
        reasoningEffort: null,
        forkSourceHarnessSessionId: null,
        sourceTuiAgentId: null,
        sourceProfileId: null,
        onStatusChange: null,
        workspaceMode: "inherit",
        worktreeIntent: intent,
        terminalAgentArgs: null,
        profileId: null,
      });
    });

    // While `agent.tui.prepareLaunch` is still pending the placeholder
    // canvas tab is already opened with the same id we will eventually
    // persist. The harness has not started - `epic.createTuiAgent`
    // is not yet on the wire.
    await waitFor(() => {
      expect(startResolvers.length).toBe(1);
    });
    expect(hookMocks.openTile).toHaveBeenCalledTimes(1);
    const placeholderCall = hookMocks.openTile.mock.calls[0] as [
      {
        target: { tabId: string };
        node: {
          id: string;
          type: string;
          name: string;
          pendingTuiHarnessId: TuiHarnessId | undefined;
        };
      },
    ];
    const placeholderTabId = placeholderCall[0].target.tabId;
    const placeholderNode = placeholderCall[0].node;
    expect(placeholderTabId).toBe(TAB_ID);
    expect(placeholderNode.type).toBe("terminal-agent");
    expect(placeholderNode.pendingTuiHarnessId).toBe("claude");
    const bindingCall = calls.find((c) => c.method === "worktree.create");
    expect(bindingCall).toBeDefined();
    const worktreeRequestIndex = hookMocks.request.mock.calls.findIndex(
      ([method]) => method === "worktree.create",
    );
    expect(worktreeRequestIndex).toBeGreaterThanOrEqual(0);
    expect(hookMocks.openTile.mock.invocationCallOrder[0]).toBeLessThan(
      hookMocks.request.mock.invocationCallOrder[worktreeRequestIndex],
    );
    const ownerId = (bindingCall?.payload as { ownerId: string }).ownerId;
    expect(placeholderNode.id).toBe(ownerId);
    expect(calls.some((c) => c.method === "epic.createTuiAgent")).toBe(false);

    // Resolve the in-flight setup wait so the create call doesn't leak.
    await act(async () => {
      startResolvers[0](startSessionResponse);
      await createPromise;
    });

    queryClient.clear();
  });

  it("Worktree-mode (import) routes the import entry through one worktree.create BEFORE agent.tui.prepareLaunch", async () => {
    const { calls } = setupSequencedMock();
    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });

    const intent: WorktreeIntent = {
      entries: [
        {
          kind: "import",
          workspacePath: WORKSPACE_PATH,
          repoIdentifier: { owner: "traycerai", repo: "traycer" },
          isPrimary: true,
          worktreePath: "/tmp/worktrees/feature-x",
        },
      ],
    };

    await act(async () => {
      await result.current.create({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        parentId: null,
        title: "",
        placement: null,
        harnessId: "claude",
        model: null,
        reasoningEffort: null,
        forkSourceHarnessSessionId: null,
        sourceTuiAgentId: null,
        sourceProfileId: null,
        onStatusChange: null,
        workspaceMode: "inherit",
        worktreeIntent: intent,
        terminalAgentArgs: null,
        profileId: null,
      });
    });

    const methodOrder = calls.map((call) => call.method);
    // The initial dispatch collapses to a single `worktree.create`; the
    // host's `resolveIntent` routes the `import` entry. No separate
    // `worktree.import` RPC is issued from the initial dispatch.
    expect(methodOrder).not.toContain("worktree.import");
    const createIdx = methodOrder.indexOf("worktree.create");
    expect(createIdx).toBeGreaterThanOrEqual(0);
    expect(createIdx).toBeLessThan(
      methodOrder.indexOf("agent.tui.prepareLaunch"),
    );
    const createCall = calls[createIdx];
    const createEntries = (
      createCall.payload as { entries: ReadonlyArray<{ kind: string }> }
    ).entries;
    expect(createEntries).toHaveLength(1);
    expect(createEntries[0].kind).toBe("import");

    queryClient.clear();
  });

  it("prepareLaunch rejection prevents epic.createTuiAgent", async () => {
    const calls: CapturedCall[] = [];
    hookMocks.request.mockImplementation((method, payload) => {
      calls.push({ method, payload });
      if (method === "agent.tui.prepareLaunch") {
        return Promise.reject(new Error("launch preparation failed"));
      }
      if (method === "epic.createTuiAgent") {
        return Promise.resolve({ tuiAgentId: "server-id" });
      }
      return Promise.resolve(worktreeCreateOkResponse(payload));
    });

    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });

    const intent: WorktreeIntent = {
      entries: [
        {
          kind: "worktree",
          scripts: null,
          workspacePath: WORKSPACE_PATH,
          repoIdentifier: null,
          isPrimary: true,
          branch: {
            type: "new",
            name: "traycer/fix-x",
            source: "main",
            carryUncommittedChanges: false,
          },
        },
      ],
    };

    let caught: unknown = null;
    await act(async () => {
      try {
        await result.current.create({
          epicId: EPIC_ID,
          tabId: TAB_ID,
          parentId: null,
          title: "",
          placement: null,
          harnessId: "claude",
          model: null,
          reasoningEffort: null,
          forkSourceHarnessSessionId: null,
          sourceTuiAgentId: null,
          sourceProfileId: null,
          onStatusChange: null,
          workspaceMode: "inherit",
          worktreeIntent: intent,
          terminalAgentArgs: null,
          profileId: null,
        });
      } catch (error) {
        caught = error;
      }
    });

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toMatch(/launch preparation failed/);

    const methodOrder = calls.map((call) => call.method);
    expect(methodOrder).toContain("worktree.create");
    expect(methodOrder).toContain("agent.tui.prepareLaunch");
    // Harness never starts: the persisted record is never written when
    // prepareLaunch rejects.
    expect(methodOrder).not.toContain("epic.createTuiAgent");
    // Placeholder canvas tab IS opened before launch preparation so the
    // user is not stranded outside the Epic context on failure. The
    // recovery surface is the placeholder + toast - no hidden
    // unrecoverable owner state is created.
    expect(hookMocks.openTile).toHaveBeenCalledTimes(1);
    const createCall = calls.find((c) => c.method === "worktree.create");
    expect(createCall).toBeDefined();
    const placeholderNode = (
      hookMocks.openTile.mock.calls[0][0] as {
        node: { id: string; type: string };
      }
    ).node;
    expect(placeholderNode.id).toBe(
      (createCall?.payload as { ownerId: string }).ownerId,
    );
    expect(placeholderNode.type).toBe("terminal-agent");

    queryClient.clear();
  });

  it("a removed-by-person refusal on the staged create path toasts Was removed", async () => {
    vi.mocked(toast.error).mockClear();
    hookMocks.request.mockImplementation((method, payload) => {
      if (method === "agent.tui.prepareLaunch") {
        return Promise.reject(
          new HostRpcError({
            code: "removed-by-person",
            message: "The send was refused.",
            requestId: "req-1",
            method: "agent.tui.prepareLaunch",
            fatalDetails: null,
          }),
        );
      }
      if (method === "epic.createTuiAgent") {
        return Promise.resolve({ tuiAgentId: "server-id" });
      }
      return Promise.resolve(worktreeCreateOkResponse(payload));
    });

    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });

    await act(async () => {
      await result.current
        .create({
          epicId: EPIC_ID,
          tabId: TAB_ID,
          parentId: null,
          title: "",
          placement: null,
          harnessId: "claude",
          model: null,
          reasoningEffort: null,
          forkSourceHarnessSessionId: null,
          sourceTuiAgentId: null,
          sourceProfileId: null,
          onStatusChange: null,
          workspaceMode: "inherit",
          worktreeIntent: null,
          terminalAgentArgs: null,
          profileId: null,
        })
        .catch(() => undefined);
    });

    await waitFor(() => {
      expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe("Was removed");
    });
    queryClient.clear();
  });

  it("Local mode (intent === null) launches normally without worktree.* dispatch", async () => {
    const { calls } = setupSequencedMock();
    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });

    await act(async () => {
      await result.current.create({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        parentId: null,
        title: "",
        placement: null,
        harnessId: "claude",
        model: null,
        reasoningEffort: null,
        forkSourceHarnessSessionId: null,
        sourceTuiAgentId: null,
        sourceProfileId: null,
        onStatusChange: null,
        workspaceMode: "inherit",
        worktreeIntent: null,
        terminalAgentArgs: null,
        profileId: null,
      });
    });

    const methodOrder = calls.map((call) => call.method);
    expect(methodOrder).not.toContain("worktree.create");
    expect(methodOrder).not.toContain("worktree.import");
    expect(methodOrder).not.toContain("worktree.setLocal");
    // Existing two-step launch path still runs in order.
    expect(methodOrder.indexOf("agent.tui.prepareLaunch")).toBeLessThan(
      methodOrder.indexOf("epic.createTuiAgent"),
    );
    expect(hookMocks.openTile).toHaveBeenCalledTimes(1);

    queryClient.clear();
  });

  it("threads a non-ambient profileId onto both agent.tui.prepareLaunch and the persisted epic.createTuiAgent record", async () => {
    const { calls } = setupSequencedMock();
    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });

    await act(async () => {
      await result.current.create({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        parentId: null,
        title: "",
        placement: null,
        harnessId: "claude",
        model: null,
        reasoningEffort: null,
        forkSourceHarnessSessionId: null,
        sourceTuiAgentId: null,
        sourceProfileId: null,
        onStatusChange: null,
        workspaceMode: "inherit",
        worktreeIntent: null,
        terminalAgentArgs: null,
        profileId: "work-profile",
      });
    });

    const prepareLaunchCall = calls.find(
      (call) => call.method === "agent.tui.prepareLaunch",
    );
    const createCall = calls.find(
      (call) => call.method === "epic.createTuiAgent",
    );
    // A brand-new agent's first launch fires before `epic.createTuiAgent`
    // persists the record, so the resolver has nothing to look up yet -
    // the selected profile must ride on the prepareLaunch wire request itself.
    expect(prepareLaunchCall?.payload).toMatchObject({
      profileId: "work-profile",
    });
    expect(createCall?.payload).toMatchObject({ profileId: "work-profile" });

    queryClient.clear();
  });

  it("Local-intent with empty entries skips host worktree calls (the prepare-launch seam seeds the default binding)", async () => {
    const { calls } = setupSequencedMock();
    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });

    // Mode-only intent with no entries - prepareLaunch's host seam
    // (`materializeDefaultBinding`) seeds the default owner-scoped Local binding
    // from the epic's folders when it sees no row, so no per-entry worktree call
    // needs to fire here.
    const intent: WorktreeIntent = {
      entries: [],
    };

    await act(async () => {
      await result.current.create({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        parentId: null,
        title: "",
        placement: null,
        harnessId: "claude",
        model: null,
        reasoningEffort: null,
        forkSourceHarnessSessionId: null,
        sourceTuiAgentId: null,
        sourceProfileId: null,
        onStatusChange: null,
        workspaceMode: "inherit",
        worktreeIntent: intent,
        terminalAgentArgs: null,
        profileId: null,
      });
    });

    const methodOrder = calls.map((call) => call.method);
    expect(methodOrder).not.toContain("worktree.setLocal");
    expect(methodOrder).not.toContain("worktree.setEntryMode");
    expect(methodOrder).not.toContain("worktree.create");
    expect(methodOrder).not.toContain("worktree.import");
    expect(methodOrder).toContain("agent.tui.prepareLaunch");

    queryClient.clear();
  });

  it("Local-intent with entries routes the local entry through one worktree.create BEFORE agent.tui.prepareLaunch", async () => {
    const { calls } = setupSequencedMock();
    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });

    const intent: WorktreeIntent = {
      entries: [
        {
          kind: "local",
          workspacePath: "/workspace/app",
          repoIdentifier: null,
          isPrimary: true,
        },
      ],
    };

    await act(async () => {
      await result.current.create({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        parentId: null,
        title: "",
        placement: null,
        harnessId: "claude",
        model: null,
        reasoningEffort: null,
        forkSourceHarnessSessionId: null,
        sourceTuiAgentId: null,
        sourceProfileId: null,
        onStatusChange: null,
        workspaceMode: "inherit",
        worktreeIntent: intent,
        terminalAgentArgs: null,
        profileId: null,
      });
    });

    const methodOrder = calls.map((call) => call.method);
    // The initial dispatch no longer fans `local` out to `worktree.setEntryMode`;
    // it sends one `worktree.create` carrying the local entry for the host to
    // route.
    expect(methodOrder).not.toContain("worktree.setEntryMode");
    const createIdx = methodOrder.indexOf("worktree.create");
    expect(createIdx).toBeGreaterThanOrEqual(0);
    expect(createIdx).toBeLessThan(
      methodOrder.indexOf("agent.tui.prepareLaunch"),
    );
    const createEntries = (
      calls[createIdx].payload as { entries: ReadonlyArray<{ kind: string }> }
    ).entries;
    expect(createEntries).toHaveLength(1);
    expect(createEntries[0].kind).toBe("local");

    queryClient.clear();
  });

  it("mixed intent issues a SINGLE worktree.create carrying all entries (no separate import / setEntryMode calls)", async () => {
    const { calls } = setupSequencedMock();
    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });

    const intent: WorktreeIntent = {
      entries: [
        {
          kind: "worktree",
          scripts: null,
          workspacePath: "/workspace/app",
          repoIdentifier: { owner: "traycerai", repo: "traycer" },
          isPrimary: true,
          branch: {
            type: "new",
            name: "traycer/mixed-x",
            source: "main",
            carryUncommittedChanges: false,
          },
        },
        {
          kind: "local",
          workspacePath: "/workspace/docs",
          repoIdentifier: null,
          isPrimary: false,
        },
        {
          kind: "import",
          workspacePath: "/workspace/lib",
          repoIdentifier: { owner: "traycerai", repo: "lib" },
          isPrimary: false,
          worktreePath: "/tmp/worktrees/lib-x",
        },
      ],
    };

    await act(async () => {
      await result.current.create({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        parentId: null,
        title: "",
        placement: null,
        harnessId: "claude",
        model: null,
        reasoningEffort: null,
        forkSourceHarnessSessionId: null,
        sourceTuiAgentId: null,
        sourceProfileId: null,
        onStatusChange: null,
        workspaceMode: "inherit",
        worktreeIntent: intent,
        terminalAgentArgs: null,
        profileId: null,
      });
    });

    const createCalls = calls.filter((c) => c.method === "worktree.create");
    expect(createCalls).toHaveLength(1);
    expect(calls.some((c) => c.method === "worktree.import")).toBe(false);
    expect(calls.some((c) => c.method === "worktree.setEntryMode")).toBe(false);
    const createEntries = (
      createCalls[0].payload as {
        entries: ReadonlyArray<{ kind: string; workspacePath: string }>;
      }
    ).entries;
    expect(createEntries.map((entry) => entry.kind)).toEqual([
      "worktree",
      "local",
      "import",
    ]);

    queryClient.clear();
  });

  it("persists binding-derived workspaceFolders (primary first) onto the terminal-agent record", async () => {
    // Host has already projected the binding entries into the
    // `agent.tui.prepareLaunch` response with the primary worktree
    // path at index 0. The hook must forward that array verbatim to
    // `epic.createTuiAgent` so reopen and workspace-folder detection both
    // run from the bound worktree path.
    const calls: CapturedCall[] = [];
    hookMocks.request.mockImplementation((method, payload) => {
      calls.push({ method, payload });
      if (method === "agent.tui.prepareLaunch") {
        return Promise.resolve({
          ...startSessionResponse,
          workingDirectory: "/tmp/worktrees/feature-x",
          workspaceFolders: [
            "/tmp/worktrees/feature-x",
            "/tmp/worktrees/sibling-y",
          ],
        });
      }
      if (method === "epic.createTuiAgent") {
        return Promise.resolve({
          tuiAgentId:
            (payload as { tuiAgentId?: string | null }).tuiAgentId ??
            "server-id",
        });
      }
      return Promise.resolve(worktreeCreateOkResponse(payload));
    });

    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });

    const intent: WorktreeIntent = {
      entries: [
        {
          kind: "worktree",
          scripts: null,
          workspacePath: WORKSPACE_PATH,
          repoIdentifier: null,
          isPrimary: true,
          branch: {
            type: "new",
            name: "feature/x",
            source: "main",
            carryUncommittedChanges: false,
          },
        },
      ],
    };

    await act(async () => {
      await result.current.create({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        parentId: null,
        title: "",
        placement: null,
        harnessId: "claude",
        model: null,
        reasoningEffort: null,
        forkSourceHarnessSessionId: null,
        sourceTuiAgentId: null,
        sourceProfileId: null,
        onStatusChange: null,
        workspaceMode: "inherit",
        worktreeIntent: intent,
        terminalAgentArgs: null,
        profileId: null,
      });
    });

    const persistCall = calls.find((c) => c.method === "epic.createTuiAgent");
    expect(persistCall).toBeDefined();
    const persistPayload = persistCall?.payload as {
      readonly workspaceFolders: readonly string[];
    };
    expect([...persistPayload.workspaceFolders]).toEqual([
      "/tmp/worktrees/feature-x",
      "/tmp/worktrees/sibling-y",
    ]);

    queryClient.clear();
  });

  it("successful binding: persisted record uses the same id as the binding RPC", async () => {
    const { calls } = setupSequencedMock();
    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });

    const intent: WorktreeIntent = {
      entries: [
        {
          kind: "worktree",
          scripts: null,
          workspacePath: WORKSPACE_PATH,
          repoIdentifier: null,
          isPrimary: true,
          branch: {
            type: "new",
            name: "traycer/launch-x",
            source: "main",
            carryUncommittedChanges: false,
          },
        },
      ],
    };

    let returned: string | null = null;
    await act(async () => {
      returned = await result.current.create({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        parentId: null,
        title: "",
        placement: null,
        harnessId: "claude",
        model: null,
        reasoningEffort: null,
        forkSourceHarnessSessionId: null,
        sourceTuiAgentId: null,
        sourceProfileId: null,
        onStatusChange: null,
        workspaceMode: "inherit",
        worktreeIntent: intent,
        terminalAgentArgs: null,
        profileId: null,
      });
    });

    const createCall = calls.find((c) => c.method === "worktree.create");
    const persistCall = calls.find((c) => c.method === "epic.createTuiAgent");
    expect(createCall).toBeDefined();
    expect(persistCall).toBeDefined();
    const ownerId = (createCall?.payload as { ownerId: string }).ownerId;
    const persistedId = (
      persistCall?.payload as { tuiAgentId: string | null | undefined }
    ).tuiAgentId;
    expect(persistedId).toBe(ownerId);
    expect(returned).toBe(ownerId);
    expect(hookMocks.openTile).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { tabId: TAB_ID },
        gesture: "explicit",
        node: expect.objectContaining({
          id: ownerId,
          type: "terminal-agent",
        }) as EpicCanvasTileRef,
      }),
    );

    queryClient.clear();
  });

  it("opens the active-tile placeholder with no explicit placement so the setting decides", async () => {
    const { calls } = setupSequencedMock();
    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });

    await act(async () => {
      await result.current.create({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        parentId: null,
        title: "",
        placement: null,
        harnessId: "claude",
        model: null,
        reasoningEffort: null,
        forkSourceHarnessSessionId: null,
        sourceTuiAgentId: null,
        sourceProfileId: null,
        onStatusChange: null,
        workspaceMode: "inherit",
        worktreeIntent: null,
        terminalAgentArgs: null,
        profileId: null,
      });
    });

    expect(calls.length).toBeGreaterThan(0);
    // Placement stays `null` on the intent: the resolver reads the
    // conversation tile-placement setting rather than the hook picking a pane.
    expect(hookMocks.openTile).toHaveBeenCalledTimes(1);
    expect(hookMocks.openTile).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { tabId: TAB_ID },
        gesture: "explicit",
        placement: null,
        node: expect.objectContaining({
          type: "terminal-agent",
        }) as EpicCanvasTileRef,
      }),
    );
    // ...and the open is COMMITTED through the epic's nested-focus seam, so it
    // writes the route params instead of only mutating the canvas.
    expect(hookMocks.navigationSeams).toEqual([hookMocks.navigateNested]);

    queryClient.clear();
  });

  it("carries a target-group placement through to the open intent", async () => {
    const { calls } = setupSequencedMock();
    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useCreateTuiAgent(), {
      wrapper: queryClientWrapper(queryClient),
    });
    const groupId = "group-1";

    await act(async () => {
      await result.current.create({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        parentId: null,
        title: "",
        placement: { kind: "tab", paneId: groupId, index: null },
        harnessId: "claude",
        model: null,
        reasoningEffort: null,
        forkSourceHarnessSessionId: null,
        sourceTuiAgentId: null,
        sourceProfileId: null,
        onStatusChange: null,
        workspaceMode: "inherit",
        worktreeIntent: null,
        terminalAgentArgs: null,
        profileId: null,
      });
    });

    expect(calls.length).toBeGreaterThan(0);
    expect(hookMocks.openTile).toHaveBeenCalledTimes(1);
    expect(hookMocks.openTile).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { tabId: TAB_ID },
        gesture: "explicit",
        placement: { kind: "tab", paneId: groupId, index: null },
        node: expect.objectContaining({
          type: "terminal-agent",
        }) as EpicCanvasTileRef,
      }),
    );

    queryClient.clear();
  });
});
