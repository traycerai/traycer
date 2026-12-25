import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode, useLayoutEffect, type ReactNode } from "react";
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
import type {
  MentionFlowStep,
  MentionStepChrome,
} from "@/lib/composer/mentions";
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
    // Records the requests the picker hands the epic mention lane.
    epicMentionRequests: [] as UseEpicMentionEntriesParams["requests"][],
    githubResult: {
      context: githubContext,
      chrome: null as MentionStepChrome | null,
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
  useHostMethodSchemaVersion: (): null => null,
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
  flags: {
    readonly isLoading: boolean;
    readonly isFetching: boolean;
  },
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

function openMentionDismissing(
  store: ComposerPickerStore,
  query: string,
  dismiss: () => void,
): void {
  store.getState().openPicker({
    sessionId: 1,
    kind: "mention",
    slashScope: null,
    slashTrigger: null,
    range: { from: 0, to: query.length + 1 },
    query,
    commit: vi.fn(),
    dismiss,
    focusEditor: null,
    clientRect: null,
  });
}

function renderMentionItemsWithSibling(
  pickerStore: ComposerPickerStore,
  sibling: { after: (() => void) | null },
  currentEpicId: string | null,
) {
  const params: UseMentionItemsParams = {
    pickerStore,
    hostClient: null,
    mentionRoots: ["/repo"],
    currentEpicId,
    currentChatId: null,
  };
  return renderHook(
    () => {
      useMentionItems(params);
      // Runs in the commit that renders the earlier opening, before the
      // hook's own passive effects.
      useLayoutEffect(() => {
        const run = sibling.after;
        sibling.after = null;
        run?.();
      });
    },
    { wrapper: StrictWrapper },
  );
}

function openMentionWith(
  store: ComposerPickerStore,
  query: string,
  handles: { commit: () => void; dismiss: (() => void) | null },
): void {
  store.getState().openPicker({
    sessionId: 1,
    kind: "mention",
    slashScope: null,
    slashTrigger: null,
    range: { from: 0, to: query.length + 1 },
    query,
    commit: handles.commit,
    dismiss: handles.dismiss,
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
  return openEpicHandleWithState(chats, artifacts).handle;
}

function openEpicHandleWithState(
  chats: ReadonlyArray<ChatProjection>,
  artifacts: ReadonlyArray<ArtifactProjection>,
) {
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
  const handle: OpenEpicStoreOnlyHandle = {
    store: storeBase as OpenEpicStoreHandle["store"],
  };
  return { handle, state };
}

afterEach(() => {
  cleanup();
  queryClient.clear();
  mentionDirectory.data = [];
  stableMocks.epicMentionRequests.length = 0;
  teamLookup.error = null;
  stableMocks.authState.status = "signed-out";
  hostSupportMock.supportsArtifactIndex = false;
  epicHandleMock.handle = null;
  stableMocks.githubResult.chrome = null;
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
      setWorkspaceResult(firstRows, {
        isLoading: false,
        isFetching: true,
      });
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

  describe("a menu opened again in the same editor", () => {
    const HIT = fileEntry("file:zz", "zz.ts", "/repo");

    it("does not close the later opening for a no-match verdict reached for the earlier one", async () => {
      setWorkspaceResult([fileEntry("file:other", "other.ts", "/repo")], {
        isLoading: true,
        isFetching: true,
      });
      const pickerStore = createComposerPickerStore();
      const first = vi.fn();
      const second = vi.fn();
      openMentionDismissing(pickerStore, "zz", first);
      const sibling: { after: (() => void) | null } = { after: null };
      const mounted = renderMentionItemsWithSibling(pickerStore, sibling, null);
      expect(first).not.toHaveBeenCalled();

      act(() => {
        setWorkspaceResult([fileEntry("file:other", "other.ts", "/repo")], {
          isLoading: false,
          isFetching: false,
        });
        sibling.after = () => {
          openMentionDismissing(pickerStore, "other", second);
        };
        mounted.rerender();
      });

      await waitFor(() => {
        expect(pickerStore.getState().items.map((item) => item.id)).toEqual([
          "file:other",
        ]);
      });
      expect(pickerStore.getState().open).toBe(true);
      expect(second).not.toHaveBeenCalled();
    });

    it("publishes the same text's rows again for an opening made in one step with the close of the last", async () => {
      setWorkspaceResult([HIT], { isLoading: false, isFetching: false });
      const pickerStore = createComposerPickerStore();
      openMention(pickerStore, 1, "zz");
      const mounted = renderMentionItems(pickerStore, null);
      await waitFor(() => {
        expect(pickerStore.getState().itemsForQuery).toBe("zz");
      });

      act(() => {
        pickerStore.getState().closeSession(1);
        openMention(pickerStore, 1, "zz");
      });

      await waitFor(() => {
        expect(pickerStore.getState().items.map((item) => item.id)).toEqual([
          "file:zz",
        ]);
      });
      expect(pickerStore.getState().itemsForQuery).toBe("zz");
      mounted.unmount();
    });

    it("closes a later opening for the same text whose own verdict is settled no-match, though the earlier one's was passed over", async () => {
      setWorkspaceResult([], { isLoading: true, isFetching: true });
      const pickerStore = createComposerPickerStore();
      openMentionDismissing(pickerStore, "zz", vi.fn());
      const sibling: { after: (() => void) | null } = { after: null };
      const mounted = renderMentionItemsWithSibling(pickerStore, sibling, null);
      const second = vi.fn();

      act(() => {
        setWorkspaceResult([], { isLoading: false, isFetching: false });
        sibling.after = () => {
          openMentionDismissing(pickerStore, "zz", second);
        };
        mounted.rerender();
      });

      await waitFor(() => {
        expect(second).toHaveBeenCalledTimes(1);
      });
    });

    it("publishes the step's chrome again for a later opening of the same text", async () => {
      const chrome: MentionStepChrome = {
        refresh: null,
        freshness: null,
        notice: null,
        filter: null,
        banner: null,
        appendedStatus: { label: "Couldn’t reach GitHub.", busy: false },
        emptyLabel: null,
      };
      stableMocks.githubResult.chrome = chrome;
      setWorkspaceResult([HIT], { isLoading: false, isFetching: false });
      const pickerStore = createComposerPickerStore();
      openMention(pickerStore, 1, "zz");
      renderMentionItems(pickerStore, null);
      await waitFor(() => {
        expect(pickerStore.getState().stepChrome).toBe(chrome);
      });

      act(() => {
        pickerStore.getState().closeSession(1);
        openMention(pickerStore, 1, "zz");
      });

      await waitFor(() => {
        expect(pickerStore.getState().stepChrome).toBe(chrome);
      });
    });

    it("closes an opening whose own verdict is settled no-match at once", async () => {
      setWorkspaceResult([], { isLoading: true, isFetching: true });
      const pickerStore = createComposerPickerStore();
      openMentionDismissing(pickerStore, "zz", vi.fn());
      const mounted = renderMentionItems(pickerStore, null);
      const second = vi.fn();

      act(() => {
        setWorkspaceResult([], { isLoading: false, isFetching: false });
        pickerStore.getState().closeSession(1);
        openMentionDismissing(pickerStore, "zz", second);
        mounted.rerender();
      });

      await waitFor(() => {
        expect(second).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("a later opening reached before an earlier one's effects have run", () => {
    const BETA_MID = fileEntry("file:beta-mid", "beta-mid.ts", "/repo");
    const BETA_NEW = fileEntry("file:beta-new", "beta-new.ts", "/repo");
    const IDLE = { isLoading: false, isFetching: false } as const;

    function chromeSaying(label: string): MentionStepChrome {
      return {
        refresh: null,
        freshness: null,
        notice: null,
        filter: null,
        banner: null,
        appendedStatus: { label, busy: false },
        emptyLabel: null,
      };
    }

    function record(pickerStore: ComposerPickerStore) {
      const seen: Array<{
        readonly commit: unknown;
        readonly chrome: MentionStepChrome | null;
        readonly fetching: boolean;
      }> = [];
      pickerStore.subscribe((state) => {
        seen.push({
          commit: state.commit,
          chrome: state.stepChrome,
          fetching: state.fetching,
        });
      });
      return seen;
    }

    it("offers an artifact the task gained between two openings made in one step", async () => {
      stableMocks.authState.status = "signed-in";
      const { handle, state } = openEpicHandleWithState([], []);
      epicHandleMock.handle = handle;
      setWorkspaceResult([], { isLoading: true, isFetching: true });
      const pickerStore = createComposerPickerStore();
      openMention(pickerStore, 1, "alpha");
      const mounted = renderMentionItems(pickerStore, "epic-1");

      act(() => {
        state.artifacts = {
          byId: { "alpha-spec": localArtifact("alpha-spec", "spec") },
          allIds: ["alpha-spec"],
        };
        pickerStore.getState().closeSession(1);
        openMention(pickerStore, 1, "alpha");
        setWorkspaceResult([], IDLE);
        mounted.rerender();
      });

      await waitFor(() => {
        expect(pickerStore.getState().items.map((item) => item.id)).toEqual([
          "spec:epic-1:alpha-spec",
        ]);
      });
      expect(pickerStore.getState().open).toBe(true);
    });

    it("takes none of the earlier opening's rows, and holds none of them over the later one's", async () => {
      setWorkspaceResult([BETA_MID], IDLE);
      const pickerStore = createComposerPickerStore();
      openMentionWith(pickerStore, "beta", { commit: vi.fn(), dismiss: null });
      const sibling: { after: (() => void) | null } = { after: null };
      const mounted = renderMentionItemsWithSibling(pickerStore, sibling, null);
      await waitFor(() => {
        expect(pickerStore.getState().itemsForQuery).toBe("beta");
      });
      const later = vi.fn();

      act(() => {
        setWorkspaceResult(
          [fileEntry("file:beta-old", "beta-old.ts", "/repo")],
          IDLE,
        );
        sibling.after = () => {
          setWorkspaceResult([BETA_NEW], {
            isLoading: false,
            isFetching: true,
          });
          openMentionWith(pickerStore, "beta", {
            commit: later,
            dismiss: null,
          });
        };
        mounted.rerender();
      });

      await waitFor(() => {
        expect(pickerStore.getState().items.map((item) => item.id)).toEqual([
          "file:beta-new",
        ]);
      });
      expect(pickerStore.getState().commitActiveItem()).toBe(true);
      expect(later).toHaveBeenCalledTimes(1);
    });

    it("takes none of the earlier opening's chrome", async () => {
      const earlier = chromeSaying("earlier");
      stableMocks.githubResult.chrome = chromeSaying("before");
      setWorkspaceResult([BETA_MID], IDLE);
      const pickerStore = createComposerPickerStore();
      openMentionWith(pickerStore, "beta", { commit: vi.fn(), dismiss: null });
      const sibling: { after: (() => void) | null } = { after: null };
      const mounted = renderMentionItemsWithSibling(pickerStore, sibling, null);
      await waitFor(() => {
        expect(pickerStore.getState().itemsForQuery).toBe("beta");
      });
      const seen = record(pickerStore);
      const later = vi.fn();
      const laterChrome = chromeSaying("later");

      act(() => {
        stableMocks.githubResult.chrome = earlier;
        sibling.after = () => {
          stableMocks.githubResult.chrome = laterChrome;
          openMentionWith(pickerStore, "beta", {
            commit: later,
            dismiss: null,
          });
        };
        mounted.rerender();
      });

      await waitFor(() => {
        expect(pickerStore.getState().stepChrome).toBe(laterChrome);
      });
      expect(
        seen.filter(
          (entry) => entry.commit === later && entry.chrome === earlier,
        ),
      ).toEqual([]);
    });

    it("takes none of the earlier opening's fetching", async () => {
      setWorkspaceResult([BETA_MID], IDLE);
      const pickerStore = createComposerPickerStore();
      openMentionWith(pickerStore, "beta", { commit: vi.fn(), dismiss: null });
      const sibling: { after: (() => void) | null } = { after: null };
      const mounted = renderMentionItemsWithSibling(pickerStore, sibling, null);
      await waitFor(() => {
        expect(pickerStore.getState().itemsForQuery).toBe("beta");
      });
      const seen = record(pickerStore);
      const later = vi.fn();

      act(() => {
        setWorkspaceResult([BETA_MID], { isLoading: false, isFetching: true });
        sibling.after = () => {
          setWorkspaceResult([BETA_MID], IDLE);
          openMentionWith(pickerStore, "beta", {
            commit: later,
            dismiss: null,
          });
        };
        mounted.rerender();
      });

      await waitFor(() => {
        expect(pickerStore.getState().itemsForQuery).toBe("beta");
      });
      expect(
        seen.filter((entry) => entry.commit === later && entry.fetching),
      ).toEqual([]);
    });

    it("reports a refetch that is still pending over cached rows after a move from root to Files", async () => {
      setWorkspaceResult([BETA_MID], { isLoading: false, isFetching: true });
      const pickerStore = createComposerPickerStore();
      openMention(pickerStore, 1, "beta");
      renderMentionItems(pickerStore, null);
      await waitFor(() => {
        expect(pickerStore.getState().fetching).toBe(true);
      });

      act(() => {
        pickerStore.getState().setStep(FILE_STEP);
      });

      await waitFor(() => {
        expect(pickerStore.getState().itemsForStepId).toBe("files:root:");
      });
      expect(pickerStore.getState().fetching).toBe(true);
    });

    it("reports a refetch that is still pending over cached rows to a later opening of the same text", async () => {
      setWorkspaceResult([BETA_MID], { isLoading: false, isFetching: true });
      const pickerStore = createComposerPickerStore();
      openMention(pickerStore, 1, "beta");
      renderMentionItems(pickerStore, null);
      await waitFor(() => {
        expect(pickerStore.getState().fetching).toBe(true);
      });

      act(() => {
        pickerStore.getState().closeSession(1);
        openMention(pickerStore, 1, "beta");
      });

      await waitFor(() => {
        expect(pickerStore.getState().fetching).toBe(true);
      });
    });

    it("closes the menu for the text the person changed to, once that is a settled no-match too", async () => {
      setWorkspaceResult([], { isLoading: true, isFetching: true });
      const pickerStore = createComposerPickerStore();
      const dismiss = vi.fn();
      openMentionWith(pickerStore, "zz", { commit: vi.fn(), dismiss });
      const sibling: { after: (() => void) | null } = { after: null };
      const mounted = renderMentionItemsWithSibling(pickerStore, sibling, null);

      act(() => {
        setWorkspaceResult([], IDLE);
        sibling.after = () => {
          pickerStore.getState().updateRange({
            sessionId: 1,
            range: { from: 0, to: 4 },
            query: "yyy",
            slashScope: null,
            clientRect: null,
          });
        };
        mounted.rerender();
      });

      await waitFor(() => {
        expect(dismiss).toHaveBeenCalledTimes(1);
      });
    });

    it("does not close the menu for a step the person has since entered", async () => {
      setWorkspaceResult([], { isLoading: true, isFetching: true });
      const pickerStore = createComposerPickerStore();
      const dismiss = vi.fn();
      openMentionWith(pickerStore, "zz", { commit: vi.fn(), dismiss });
      const sibling: { after: (() => void) | null } = { after: null };
      const mounted = renderMentionItemsWithSibling(pickerStore, sibling, null);

      act(() => {
        setWorkspaceResult([], IDLE);
        sibling.after = () => {
          pickerStore.getState().setStep(FILE_STEP);
        };
        mounted.rerender();
      });

      await waitFor(() => {
        expect(pickerStore.getState().itemsForStepId).toBe("files:root:");
      });
      expect(dismiss).not.toHaveBeenCalled();
      expect(pickerStore.getState().open).toBe(true);
    });

    it("does not close the menu for text the person has since changed", async () => {
      setWorkspaceResult([fileEntry("file:other", "other.ts", "/repo")], {
        isLoading: true,
        isFetching: true,
      });
      const pickerStore = createComposerPickerStore();
      const dismiss = vi.fn();
      openMentionWith(pickerStore, "zz", { commit: vi.fn(), dismiss });
      const sibling: { after: (() => void) | null } = { after: null };
      const mounted = renderMentionItemsWithSibling(pickerStore, sibling, null);

      act(() => {
        setWorkspaceResult(
          [fileEntry("file:other", "other.ts", "/repo")],
          IDLE,
        );
        sibling.after = () => {
          pickerStore.getState().updateRange({
            sessionId: 1,
            range: { from: 0, to: 6 },
            query: "other",
            slashScope: null,
            clientRect: null,
          });
        };
        mounted.rerender();
      });

      await waitFor(() => {
        expect(pickerStore.getState().items.map((item) => item.id)).toEqual([
          "file:other",
        ]);
      });
      expect(dismiss).not.toHaveBeenCalled();
      expect(pickerStore.getState().open).toBe(true);
    });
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
    ];

    it("offers the task's workers as a group, without its bots", async () => {
      epicHandleMock.handle = openEpicHandleHolding(TASK_CHATS, []);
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
