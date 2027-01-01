import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode, type ReactNode } from "react";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatProjection } from "@/components/chat/__tests__/agent-reference-chip-support";
import { sideChatSlashCommands } from "@/lib/chats/side-chat-command";
import type { WorkspaceEntry } from "@/lib/composer/types";
import { createAppQueryClient } from "@/lib/query-client";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import type { MentionFlowStep } from "@/lib/composer/mentions";
import type { UseEpicMentionEntriesParams } from "@/hooks/composer/use-epic-mention-entries";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { EMPTY_CHAT_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import {
  EMPTY_PROJECTED_SLICES,
  type ArtifactProjection,
  type ChatProjection,
} from "@/stores/epics/open-epic/types";
import {
  createComposerPickerStore,
  type ComposerPickerStore,
} from "../composer-picker-store";
import {
  useMentionItems,
  type UseMentionItemsParams,
} from "../use-mention-items";
import { ComposerPickerItems } from "../composer-picker-items";

interface WorkspaceResult {
  readonly data: ReadonlyArray<WorkspaceEntry>;
  readonly isLoading: boolean;
  readonly isFetching: boolean;
  readonly error: null;
}

const workspaceMock = vi.hoisted((): { result: WorkspaceResult } => ({
  result: {
    data: [],
    isLoading: false,
    isFetching: false,
    error: null,
  },
}));

const mentionDirectory = vi.hoisted(() => ({
  data: [] as Array<{ hostId: string; label: string; kind: string }>,
  subscribed: false,
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryListQuery: (active: boolean) => {
    mentionDirectory.subscribed = active;
    return { data: mentionDirectory.data, isPending: false, isError: false };
  },
}));

const hostSupportMock = vi.hoisted(() => ({ supportsArtifactIndex: false }));

// The picker reads `handle.store.getState()` and nothing else of the handle,
// so the fixture carries just the store.
type OpenEpicStoreOnlyHandle = Pick<OpenEpicStoreHandle, "store">;

const epicHandleMock = vi.hoisted(
  (): { handle: OpenEpicStoreOnlyHandle | null } => ({ handle: null }),
);

const stableMocks = vi.hoisted(() => {
  const githubContext = {
    pullRequests: { rows: [], rowsHeld: false, repositories: null },
    issues: { rows: [], rowsHeld: false, repositories: null },
    supported: false,
    now: 0,
  };
  return {
    epicMentionResult: {
      data: [],
      isLoading: false,
      isFetching: false,
      error: null,
      refetch: (): Promise<void> => Promise.resolve(),
    },
    epicMentionRequests: [] as UseEpicMentionEntriesParams["requests"][],
    githubResult: {
      context: githubContext,
      chrome: null,
      loading: false,
      checking: false,
      errored: false,
    },
    cloudTasksResult: {
      tasks: [],
      refetchOnScreen: () => Promise.resolve(undefined),
    },
    worktreeResult: { rows: [] },
    terminalResult: {
      data: undefined,
      isLoading: false,
      isFetching: false,
      error: null,
    },
    hostReadiness: {
      hostId: null,
      requestContextUserId: null,
      isReady: false,
      hasRpcEndpoint: false,
      canExecute: false,
    },
    hostDirectory: { findById: (): null => null },
    browserCoordinators: [],
    unsubscribeBrowserSessions: (): void => undefined,
    authState: { status: "signed-out" },
  };
});

// A terminal's task directory is named by its host's directory row; this
// suite has no host directory and no task terminal in the task's own folder.
vi.mock("@/hooks/terminal/use-task-home-directory", () => ({
  useTaskHomeDirectory: () => null,
  useTaskHomeDirectoryFor: () => () => null,
}));
vi.mock("@/hooks/composer/use-workspace-entries", () => ({
  useWorkspaceEntries: (): WorkspaceResult => workspaceMock.result,
}));

vi.mock("@/hooks/composer/use-epic-mention-entries", () => ({
  useEpicMentionEntries: (params: UseEpicMentionEntriesParams) => {
    stableMocks.epicMentionRequests.push(params.requests);
    return stableMocks.epicMentionResult;
  },
}));

vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: (): boolean => hostSupportMock.supportsArtifactIndex,
}));

vi.mock("../use-github-mention-sections", () => ({
  useGithubMentionSections: () => stableMocks.githubResult,
}));

const teamLookup = vi.hoisted((): { error: Error | null } => ({ error: null }));

const team = vi.hoisted(() => ({
  ownerTeam: {
    members: [
      {
        userId: "ada",
        displayName: "Ada Lee",
        handle: "analyst",
        email: "ada@example.org",
      },
    ],
  },
  flatRows: [
    {
      userId: "guest",
      displayName: "Ada Guest",
      handle: "guest",
      email: "guest@example.org",
    },
  ],
}));

vi.mock("@/hooks/epics/use-epic-collaborators-query", () => ({
  useEpicCollaboratorsQuery: (
    epicId: string,
    options: { enabled: boolean },
  ) => ({
    data:
      options.enabled && epicId === "team-task" && teamLookup.error === null
        ? team
        : undefined,
    error: teamLookup.error,
    isError: teamLookup.error !== null,
    isFetching: false,
    isLoading: false,
  }),
}));

vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => stableMocks.cloudTasksResult,
}));

vi.mock("@/hooks/worktree/use-worktree-list-bindings-for-epic-query", () => ({
  useWorktreeListBindingsForEpicForClient: () => stableMocks.worktreeResult,
}));

vi.mock("@/hooks/terminal/use-terminal-list-for-query", () => ({
  useTerminalListFor: () => stableMocks.terminalResult,
}));

vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => stableMocks.hostReadiness,
}));

vi.mock("@/hooks/ui/use-debounced-value", () => ({
  useDebouncedValue: <T,>(value: T): T => value,
}));

vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => epicHandleMock.handle,
}));

vi.mock("@/stores/auth/auth-store", () => ({
  authorizesCloudCapability: (status: string): boolean =>
    status === "signed-in",
  useAuthStore: Object.assign(
    <T,>(selector: (state: { status: string }) => T): T =>
      selector(stableMocks.authState),
    {
      getState: () => stableMocks.authState,
      subscribe: () => () => undefined,
    },
  ),
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useHostDirectory: () => stableMocks.hostDirectory,
}));

vi.mock("@/lib/browser-view/sessions/browser-sessions-coordinator", () => ({
  browserSessionsCoordinatorsForEpic: () => stableMocks.browserCoordinators,
  subscribeToBrowserSessionsCoordinators: () =>
    stableMocks.unsubscribeBrowserSessions,
}));

function fileEntry(id: string, label: string, root: string): WorkspaceEntry {
  return {
    kind: "file",
    id,
    label,
    relPath: label,
    absolutePath: `${root}/${label}`,
    workspacePath: root,
    description: "",
  };
}

function setWorkspaceResult(
  data: ReadonlyArray<WorkspaceEntry>,
  flags: { readonly isLoading: boolean; readonly isFetching: boolean },
): void {
  workspaceMock.result = {
    data,
    isLoading: flags.isLoading,
    isFetching: flags.isFetching,
    error: null,
  };
}

function openMention(
  store: ComposerPickerStore,
  sessionId: number,
  query: string,
): void {
  store.getState().openPicker({
    sessionId,
    kind: "mention",
    slashScope: null,
    slashTrigger: null,
    range: { from: 0, to: query.length + 1 },
    query,
    commit: vi.fn(),
    dismiss: null,
    focusEditor: null,
    clientRect: null,
  });
}

const ARTIFACTS_STEP: MentionFlowStep = {
  kind: "provider",
  providerId: "artifacts",
  stepId: "root",
  workspacePath: null,
};

const MARKDOWN_ARTIFACT_METHODS = [
  "epic.mentionSpecs",
  "epic.mentionTickets",
  "epic.mentionStories",
  "epic.mentionReviews",
];

const WORKERS_STEP: MentionFlowStep = {
  kind: "provider",
  providerId: "workers",
  stepId: "root",
  workspacePath: null,
};

const FILE_STEP: MentionFlowStep = {
  kind: "provider",
  providerId: "files",
  stepId: "root",
  workspacePath: null,
};

const queryClient = createAppQueryClient();

function StrictWrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    </StrictMode>
  );
}

function renderMentionItems(
  pickerStore: ComposerPickerStore,
  currentEpicId: string | null,
) {
  const params: UseMentionItemsParams = {
    pickerStore,
    hostClient: null,
    mentionRoots: ["/repo"],
    currentEpicId,
    currentChatId: null,
  };
  return renderHook(() => useMentionItems(params), {
    wrapper: StrictWrapper,
  });
}

function localArtifact(
  id: string,
  kind: ArtifactProjection["kind"],
): ArtifactProjection {
  return {
    id,
    kind,
    title: id,
    folderName: id,
    parentId: null,
    artifactRoomId: null,
    createdAt: 1,
    updatedAt: 1,
    status: null,
    createdManually: false,
  };
}

function localChat(
  id: string,
  title: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return { ...chatProjection(id, title), ...overrides };
}

function openEpicHandleHolding(
  chats: ReadonlyArray<ChatProjection>,
  artifacts: ReadonlyArray<ArtifactProjection>,
): OpenEpicStoreOnlyHandle {
  const state = {
    chats: {
      byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
      allIds: chats.map((chat) => chat.id),
    },
    artifacts: {
      byId: Object.fromEntries(
        artifacts.map((artifact) => [artifact.id, artifact]),
      ),
      allIds: artifacts.map((artifact) => artifact.id),
    },
    deletedArtifacts: EMPTY_PROJECTED_SLICES.deletedArtifacts,
    chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
    epic: { title: "Epic" },
  };
  // Same shape `tab-strip.test.tsx` gives its handle stores: the slice of the
  // Zustand store API the consumer reads, typed through `unknown`.
  const storeBase: unknown = {
    getState: () => state,
    subscribe: () => () => undefined,
  };
  return { store: storeBase as OpenEpicStoreHandle["store"] };
}

afterEach(() => {
  cleanup();
  __resetAgentActivityStoreForTests();
  queryClient.clear();
  mentionDirectory.data = [];
  stableMocks.epicMentionRequests.length = 0;
  teamLookup.error = null;
  stableMocks.authState.status = "signed-out";
  hostSupportMock.supportsArtifactIndex = false;
  epicHandleMock.handle = null;
  setWorkspaceResult([], { isLoading: false, isFetching: false });
});

describe("useMentionItems mounted publication", () => {
  it("offers only the owning team's members and removes them on loss of authorization", () => {
    stableMocks.authState.status = "signed-in";
    const pickerStore = createComposerPickerStore();
    openMention(pickerStore, 1, "");
    const { rerender } = renderMentionItems(pickerStore, "team-task");
    const ids = () => pickerStore.getState().items.map((item) => item.id);
    expect(ids()).toContain("provider:members");
    act(() =>
      pickerStore.getState().setStep({
        kind: "provider",
        providerId: "members",
        stepId: "root",
        workspacePath: null,
      }),
    );
    expect(ids()).toEqual(["mention-back", "user:ada"]);
    stableMocks.authState.status = "signed-out";
    rerender();
    expect(ids()).toEqual(["mention-back"]);
  });

  it("withdraws a teammate even while a workspace refresh holds the root results", () => {
    stableMocks.authState.status = "signed-in";
    const pickerStore = createComposerPickerStore();
    openMention(pickerStore, 1, "ada");
    const { rerender } = renderMentionItems(pickerStore, "team-task");
    expect(pickerStore.getState().items.map((item) => item.id)).toContain(
      "user:ada",
    );
    setWorkspaceResult([], { isLoading: false, isFetching: true });
    stableMocks.authState.status = "signed-out";
    rerender();
    expect(pickerStore.getState().items).toEqual([]);
  });

  it("keeps the picker open when the team roster failed to load", () => {
    stableMocks.authState.status = "signed-in";
    teamLookup.error = new Error("Team roster unavailable");
    const pickerStore = createComposerPickerStore();
    openMention(pickerStore, 1, "analyst");
    renderMentionItems(pickerStore, "team-task");
    expect(pickerStore.getState()).toMatchObject({ open: true, items: [] });
  });

  it("subscribes to the host directory only while the picker is active", async () => {
    const pickerStore = createComposerPickerStore();
    renderMentionItems(pickerStore, null);
    expect(mentionDirectory.subscribed).toBe(false);
    act(() => openMention(pickerStore, 1, ""));
    await waitFor(() => expect(mentionDirectory.subscribed).toBe(true));
    act(() => pickerStore.getState().closeSession(1));
    await waitFor(() => expect(mentionDirectory.subscribed).toBe(false));
  });

  it("lists Hosts once, after Artifacts and Task and before the workspace categories", async () => {
    mentionDirectory.data = [
      { hostId: "studio-1", label: "Studio", kind: "personal" },
    ];
    const pickerStore = createComposerPickerStore();
    openMention(pickerStore, 1, "");
    renderMentionItems(pickerStore, null);
    await waitFor(() => {
      expect(pickerStore.getState().items.map((item) => item.id)).toEqual([
        "provider:artifacts",
        "provider:epic",
        "provider:hosts",
        "provider:files",
        "provider:folders",
        "provider:worktree",
        "provider:git",
      ]);
    });
  });

  it("omits pool entries while retaining an unavailable host", async () => {
    mentionDirectory.data = [
      { hostId: "offline-1", label: "Studio Offline", kind: "personal" },
      { hostId: "pool-1", label: "Studio Pool", kind: "pool" },
    ];
    const pickerStore = createComposerPickerStore();
    openMention(pickerStore, 1, "studio");
    renderMentionItems(pickerStore, null);
    await waitFor(() => {
      expect(pickerStore.getState().items.map((item) => item.id)).toEqual([
        "host:offline-1",
      ]);
    });
    act(() =>
      pickerStore.getState().setStep({
        kind: "provider",
        providerId: "hosts",
        stepId: "root",
        workspacePath: null,
      }),
    );
    await waitFor(() =>
      expect(pickerStore.getState().items.map((item) => item.id)).toEqual([
        "mention-back",
        "host:offline-1",
      ]),
    );
    expect(pickerStore.getState().items[1]).toMatchObject({
      entry: { action: { kind: "complete", mention: { hostId: "offline-1" } } },
    });
  });

  it("publishes a fresh non-empty @config result during a background refetch, including StrictMode", async () => {
    const rows = [fileEntry("file:config", "config.ts", "/repo")];
    setWorkspaceResult(rows, { isLoading: false, isFetching: true });
    const pickerStore = createComposerPickerStore();
    openMention(pickerStore, 1, "config");

    renderMentionItems(pickerStore, null);

    await waitFor(() => {
      expect(pickerStore.getState().items.map((item) => item.id)).toEqual([
        "file:config",
      ]);
    });
    expect(pickerStore.getState().itemsForQuery).toBe("config");
    expect(pickerStore.getState().itemsForStepId).toBe("root");
  });

  it("keeps the prior query visible but uncommittable until settled rows publish, then commits the new query", async () => {
    const firstRows = [fileEntry("file:config", "config.ts", "/repo")];
    const settledRows = [
      fileEntry("file:configuration", "configuration.ts", "/repo"),
    ];
    setWorkspaceResult(firstRows, { isLoading: false, isFetching: false });
    const pickerStore = createComposerPickerStore();
    openMention(pickerStore, 1, "config");
    const mounted = renderMentionItems(pickerStore, null);

    await waitFor(() => {
      expect(pickerStore.getState().itemsForQuery).toBe("config");
    });

    const commit = pickerStore.getState().commit;
    if (commit === null) throw new Error("expected a picker commit callback");
    const commitSpy = vi.fn(commit);
    pickerStore.setState({ commit: commitSpy });

    act(() => {
      setWorkspaceResult(firstRows, { isLoading: false, isFetching: true });
      pickerStore.getState().updateRange({
        sessionId: 1,
        range: { from: 0, to: 6 },
        query: "configu",
        slashScope: null,
        clientRect: null,
      });
      mounted.rerender();
    });

    expect(pickerStore.getState().items.map((item) => item.id)).toEqual([
      "file:config",
    ]);
    expect(pickerStore.getState().itemsForQuery).toBe("config");
    expect(pickerStore.getState().commitActiveItem()).toBe(false);
    expect(commitSpy).not.toHaveBeenCalled();

    act(() => {
      setWorkspaceResult(settledRows, { isLoading: false, isFetching: false });
      mounted.rerender();
    });

    await waitFor(() => {
      expect(pickerStore.getState().items.map((item) => item.id)).toEqual([
        "file:configuration",
      ]);
    });
    expect(pickerStore.getState().itemsForQuery).toBe("configu");
    expect(pickerStore.getState().commitActiveItem()).toBe(true);
    expect(commitSpy).toHaveBeenCalledTimes(1);
  });

  it("publishes fresh rows after a session reset and after a step reset", async () => {
    const sessionOneRows = [fileEntry("file:one", "config.one.ts", "/repo")];
    const providerRows = [
      fileEntry("file:provider", "config.provider.ts", "/repo"),
    ];
    const sessionTwoRows = [fileEntry("file:two", "config.two.ts", "/repo")];
    setWorkspaceResult(sessionOneRows, { isLoading: false, isFetching: true });
    const pickerStore = createComposerPickerStore();
    openMention(pickerStore, 1, "config");
    const mounted = renderMentionItems(pickerStore, null);

    await waitFor(() => {
      expect(pickerStore.getState().items.map((item) => item.id)).toEqual([
        "file:one",
      ]);
    });

    act(() => {
      setWorkspaceResult(providerRows, {
        isLoading: false,
        isFetching: true,
      });
      pickerStore.getState().setStep(FILE_STEP);
      mounted.rerender();
    });

    await waitFor(() => {
      expect(pickerStore.getState().items.map((item) => item.id)).toEqual([
        "mention-back",
        "file:provider",
      ]);
    });

    act(() => {
      setWorkspaceResult([fileEntry("file:root", "config.root.ts", "/repo")], {
        isLoading: false,
        isFetching: true,
      });
      pickerStore.getState().setStep({ kind: "root" });
      mounted.rerender();
    });
    expect(pickerStore.getState().items.map((item) => item.id)).toEqual([
      "file:root",
    ]);
    expect(pickerStore.getState().itemsForStepId).toBe("root");

    act(() => {
      setWorkspaceResult(sessionTwoRows, {
        isLoading: false,
        isFetching: true,
      });
      openMention(pickerStore, 2, "config");
      mounted.rerender();
    });

    expect(pickerStore.getState().items.map((item) => item.id)).toEqual([
      "file:two",
    ]);
    expect(pickerStore.getState().itemsForQuery).toBe("config");
    expect(pickerStore.getState().itemsForStepId).toBe("root");
  });

  it("asks for html, canvas and file rows only when the host advertises epic.mentionArtifacts", () => {
    stableMocks.authState.status = "signed-in";

    function requestedMethodsOnArtifactsStep(
      supportsArtifactIndex: boolean,
    ): ReadonlyArray<string> {
      stableMocks.epicMentionRequests.length = 0;
      teamLookup.error = null;
      hostSupportMock.supportsArtifactIndex = supportsArtifactIndex;
      const pickerStore = createComposerPickerStore();
      openMention(pickerStore, 1, "");
      pickerStore.getState().setStep(ARTIFACTS_STEP);
      renderMentionItems(pickerStore, null);
      cleanup();
      const latestRequests = stableMocks.epicMentionRequests.at(-1);
      if (latestRequests === undefined) throw new Error("no epic requests");
      return latestRequests.map((request) => request.method);
    }

    expect(requestedMethodsOnArtifactsStep(false)).toEqual(
      MARKDOWN_ARTIFACT_METHODS,
    );
    expect(requestedMethodsOnArtifactsStep(true)).toEqual([
      ...MARKDOWN_ARTIFACT_METHODS,
      "epic.mentionArtifacts",
    ]);
  });

  it.each(["workers", "artifacts"])(
    "reads newly added %s on the next opening with the same query",
    (kind) => {
      stableMocks.authState.status = "signed-in";
      const epicId = "epic-1";
      const handle = openStoreForTest({
        epicId,
        userId: null,
        factories: silentLaneFactories(),
        writeCommand: null,
      });
      epicHandleMock.handle = handle;
      const picker = createComposerPickerStore();
      const step = kind === "workers" ? WORKERS_STEP : ARTIFACTS_STEP;
      function open(sessionId: number) {
        openMention(picker, sessionId, "");
        picker.getState().setStep(step);
      }
      open(1);
      const mounted = renderMentionItems(picker, epicId);
      const id = kind === "workers" ? "chat:epic-1:worker" : "spec:epic-1:doc";
      const ids = () => picker.getState().items.map((item) => item.id);
      expect(ids()).not.toContain(id);
      act(() => picker.getState().closeSession(1));
      __setAgentActivityStateForTests(
        { [epicId]: { working: ["worker"], turn: ["worker"] } },
        "cloud",
        "connected",
      );
      const bot = localChat("bot", "Bot", { chatKind: "bot" });
      const worker = localChat("worker", "Worker", {
        chatKind: "agent",
        parentId: "bot",
      });
      act(() =>
        handle.store.setState({
          chats: { byId: { bot, worker }, allIds: ["bot", "worker"] },
          artifacts: {
            byId: { doc: localArtifact("doc", "spec") },
            allIds: ["doc"],
          },
        }),
      );
      act(() => open(2));
      expect(ids()).toContain(id);
      mounted.unmount();
      handle.dispose();
    },
  );

  it("offers the current epic's html, canvas and file artifacts only when the host advertises epic.mentionArtifacts", async () => {
    stableMocks.authState.status = "signed-in";
    const epicId = "epic-1";
    epicHandleMock.handle = openEpicHandleHolding(
      [],
      [localArtifact("spec-1", "spec"), localArtifact("canvas-1", "canvas")],
    );

    async function offeredArtifactIds(
      supportsArtifactIndex: boolean,
    ): Promise<ReadonlyArray<string>> {
      hostSupportMock.supportsArtifactIndex = supportsArtifactIndex;
      const pickerStore = createComposerPickerStore();
      openMention(pickerStore, 1, "");
      pickerStore.getState().setStep(ARTIFACTS_STEP);
      renderMentionItems(pickerStore, epicId);
      await waitFor(() => {
        expect(pickerStore.getState().itemsForStepId).toBe("artifacts:root:");
      });
      const offered = pickerStore
        .getState()
        .items.map((item) => item.id)
        .filter((id) => id !== "mention-back");
      cleanup();
      return offered;
    }

    expect(await offeredArtifactIds(false)).toEqual(["spec:epic-1:spec-1"]);
    expect(await offeredArtifactIds(true)).toEqual([
      "spec:epic-1:spec-1",
      "canvas:epic-1:canvas-1",
    ]);
  });

  describe("a task's bots and workers", () => {
    const TASK_CHATS = [
      localChat("bot-a", "Build bot", { chatKind: "bot", createdAt: 1 }),
      localChat("bot-z", "Zeta bot", {
        chatKind: "bot",
        createdAt: 2,
        archivedAt: 50,
      }),
      localChat("worker-1", "Review worker", {
        chatKind: "agent",
        parentId: "bot-a",
        createdAt: 3,
      }),
      localChat("worker-idle", "Idle worker", {
        chatKind: "agent",
        parentId: "bot-a",
      }),
      localChat("worker-archived", "Archived worker", {
        chatKind: "agent",
        parentId: "bot-a",
        archivedAt: 40,
      }),
    ];

    it("offers the task's active workers as a group", async () => {
      epicHandleMock.handle = openEpicHandleHolding(TASK_CHATS, []);
      __setAgentActivityStateForTests(
        { "epic-1": { working: ["worker-1"], turn: ["worker-1"] } },
        "cloud",
        "connected",
      );
      const pickerStore = createComposerPickerStore();
      openMention(pickerStore, 1, "");
      renderMentionItems(pickerStore, "epic-1");
      await waitFor(() => {
        expect(pickerStore.getState().items.map((item) => item.id)).toContain(
          "provider:workers",
        );
      });

      act(() => pickerStore.getState().setStep(WORKERS_STEP));
      await waitFor(() => {
        expect(pickerStore.getState().items.map((item) => item.id)).toEqual([
          "mention-back",
          "chat:epic-1:worker-1",
        ]);
      });
    });

    it.each([
      ["Idle worker", "worker-idle"],
      ["Archived worker", "worker-archived"],
    ])(
      "omits %s from exact title search even while its row is held",
      (query, workerId) => {
        epicHandleMock.handle = openEpicHandleHolding(TASK_CHATS, []);
        const pickerStore = createComposerPickerStore();
        openMention(pickerStore, 1, query);
        renderMentionItems(pickerStore, "epic-1");
        expect(pickerStore.getState().items.map(({ id }) => id)).not.toContain(
          `chat:epic-1:${workerId}`,
        );
      },
    );

    it.each([false, true])(
      "ranks active workers by run time, including in title search (search=%s)",
      async (search) => {
        epicHandleMock.handle = openEpicHandleHolding(
          [
            localChat("worker-old", "Worker Oak", {
              chatKind: "agent",
              updatedAt: 400,
            }),
            localChat("worker-recent", "Worker Ash", {
              chatKind: "agent",
              updatedAt: 300,
            }),
          ],
          [],
        );
        const working = ["worker-old", "worker-recent"];
        __setAgentActivityStateForTests(
          {
            "epic-1": {
              working,
              turn: working,
              since: { "worker-old": 10, "worker-recent": 20 },
            },
          },
          "cloud",
          "connected",
        );
        const pickerStore = createComposerPickerStore();
        openMention(pickerStore, 1, search ? "worker" : "");
        if (!search) pickerStore.getState().setStep(WORKERS_STEP);
        renderMentionItems(pickerStore, "epic-1");
        await waitFor(() => {
          expect(
            pickerStore
              .getState()
              .items.map(({ id }) => id)
              .filter((id) => id.startsWith("chat:")),
          ).toEqual(["chat:epic-1:worker-recent", "chat:epic-1:worker-old"]);
        });
      },
    );

    it("finds an archived bot by its name at the root", async () => {
      epicHandleMock.handle = openEpicHandleHolding(TASK_CHATS, []);
      const pickerStore = createComposerPickerStore();
      openMention(pickerStore, 1, "zeta");
      renderMentionItems(pickerStore, "epic-1");
      await waitFor(() => {
        expect(pickerStore.getState().items.map((item) => item.id)).toEqual([
          "chat:epic-1:bot-z",
        ]);
      });
    });
  });
});

describe("ComposerPickerItems", () => {
  it("lists items for @ and for /", async () => {
    const localCommands = sideChatSlashCommands("claude", "chat");
    const pickerStore = createComposerPickerStore();
    const ids = () => pickerStore.getState().items.map((item) => item.id);
    render(
      <ComposerPickerItems
        pickerStore={pickerStore}
        hostClient={null}
        settingsPending={false}
        harnessId="claude"
        profileId={null}
        mentionRoots={["/repo"]}
        currentEpicId={null}
        currentChatId={null}
        agentSkills={null}
        isActive
        localSlashCommands={localCommands}
      />,
      { wrapper: StrictWrapper },
    );

    act(() => openMention(pickerStore, 1, ""));
    await waitFor(() => expect(ids()).toContain("provider:files"));

    act(() => pickerStore.getState().closeSession(1));
    act(() =>
      pickerStore.getState().openPicker({
        sessionId: 2,
        kind: "slash",
        slashScope: "all",
        slashTrigger: "/",
        range: { from: 0, to: 1 },
        query: "",
        commit: vi.fn(),
        dismiss: null,
        focusEditor: null,
        clientRect: null,
      }),
    );
    await waitFor(() => expect(ids()).toEqual(["slash:btw", "slash:side"]));
  });
});
