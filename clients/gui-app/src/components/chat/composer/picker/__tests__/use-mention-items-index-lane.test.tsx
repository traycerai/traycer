/**
 * The mention picker for a task read through the artifact index lane: the
 * current task's artifact suggestions are the serving computer's title-search
 * hits, in its order, in place of the cloud's copies of that task's artifacts.
 */
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import type { MentionFlowStep } from "@/lib/composer/mentions";
import type { EpicMentionArtifactSuggestion } from "@traycer/protocol/host/epic/unary-schemas";
import {
  createFakeEpicIndexQuestions,
  type FakeEpicIndexQuestions,
} from "@/lib/host/test-support/fake-epic-index-questions";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { createAppQueryClient } from "@/lib/query-client";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  fakeArtifactIndexLaneSource,
  setTestArtifactIndexLane,
  setTestEpicSessionHostClientResolver,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  createComposerPickerStore,
  type ComposerPickerStore,
} from "../composer-picker-store";
import {
  MENTION_RESULT_LIMIT,
  useMentionItems,
  type UseMentionItemsParams,
} from "../use-mention-items";

const mocks = vi.hoisted(() => ({
  supportsArtifactIndex: false,
  cloudEntries: [] as unknown[],
  authState: { status: "signed-in" },
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useHostDirectory: () => ({ findById: (): null => null }),
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: (): boolean => mocks.supportsArtifactIndex,
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryListQuery: () => ({
    data: [],
    isPending: false,
    isError: false,
  }),
}));
vi.mock("@/hooks/composer/use-epic-mention-entries", () => ({
  useEpicMentionEntries: () => ({
    data: mocks.cloudEntries,
    isLoading: false,
    isFetching: false,
    error: null,
    refetch: (): Promise<void> => Promise.resolve(),
  }),
}));
vi.mock("@/hooks/composer/use-workspace-entries", () => ({
  useWorkspaceEntries: () => ({
    data: [],
    isLoading: false,
    isFetching: false,
    error: null,
  }),
}));
vi.mock("@/hooks/terminal/use-task-home-directory", () => ({
  useTaskHomeDirectory: () => null,
  useTaskHomeDirectoryFor: () => () => null,
}));
vi.mock("../use-github-mention-sections", () => ({
  useGithubMentionSections: () => ({
    context: {
      pullRequests: { rows: [], rowsHeld: false, repositories: null },
      issues: { rows: [], rowsHeld: false, repositories: null },
      supported: false,
      now: 0,
    },
    chrome: null,
    loading: false,
    checking: false,
    errored: false,
  }),
}));
vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({ tasks: [] }),
}));
vi.mock("@/hooks/worktree/use-worktree-list-bindings-for-epic-query", () => ({
  useWorktreeListBindingsForEpicForClient: () => ({ rows: [] }),
}));
vi.mock("@/hooks/terminal/use-terminal-list-for-query", () => ({
  useTerminalListFor: () => ({
    data: undefined,
    isLoading: false,
    isFetching: false,
    error: null,
  }),
}));
vi.mock("@/hooks/ui/use-debounced-value", () => ({
  useDebouncedValue: <T,>(value: T): T => value,
}));
vi.mock("@/lib/browser-view/sessions/browser-sessions-coordinator", () => ({
  browserSessionsCoordinatorsForEpic: () => [],
  subscribeToBrowserSessionsCoordinators: () => () => undefined,
}));
vi.mock("@/stores/auth/auth-store", () => ({
  authorizesCloudCapability: (status: string): boolean =>
    status === "signed-in",
  useAuthStore: Object.assign(
    <T,>(selector: (state: { status: string }) => T): T =>
      selector(mocks.authState),
    {
      getState: () => mocks.authState,
      subscribe: () => () => undefined,
    },
  ),
}));

const EPIC_ID = "epic-mention-lane";
const ARTIFACTS_STEP: MentionFlowStep = {
  kind: "provider",
  providerId: "artifacts",
  stepId: "root",
  workspacePath: null,
};
const MARKDOWN_KINDS = ["review", "spec", "story", "ticket"];

let lane: FakeEpicIndexLane;
let questions: FakeEpicIndexQuestions;
let pickerStore: ComposerPickerStore;
let queryClient: QueryClient;

function cloudArtifact(
  epicId: string,
  artifactId: string,
  label: string,
  updatedAt: number,
): EpicMentionArtifactSuggestion {
  return {
    kind: "epic-artifact",
    id: `spec:${epicId}:${artifactId}`,
    token: `spec:${epicId}/${artifactId}`,
    epicId,
    epicTitle: `Task ${epicId}`,
    artifactId,
    artifactType: "spec",
    label,
    description: `Task ${epicId}`,
    status: null,
    updatedAt,
  };
}

/** Hits for `titles`; `updatedAt` rises down the list, against a recency sort. */
function answerWith(titles: ReadonlyArray<string>): void {
  questions.answer("searchTitles", {
    kind: "answer",
    hits: titles.map((title, index) => ({
      artifact: entryOf(`id-${title}`, { title, updatedAt: index + 1 })
        .artifact,
      ancestors: [],
    })),
    nextCursor: null,
  });
}

function openArtifactsStep(query: string): void {
  pickerStore.getState().openPicker({
    sessionId: 1,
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
  pickerStore.getState().setStep(ARTIFACTS_STEP);
}

function offeredIds(): string[] {
  return pickerStore
    .getState()
    .items.map((item) => item.id)
    .filter((id) => id !== "mention-back");
}

async function settle(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function mount(): void {
  setTestEpicSessionHostClientResolver(() => questions.hostClient);
  setTestArtifactIndexLane(fakeArtifactIndexLaneSource(lane));
  const params: UseMentionItemsParams = {
    pickerStore,
    hostClient: null,
    mentionRoots: ["/repo"],
    currentEpicId: EPIC_ID,
    currentChatId: null,
  };
  renderHook(() => useMentionItems(params), {
    wrapper: (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <TestEpicSessionTab epicId={EPIC_ID} tabId="tab-mention-lane">
          {props.children}
        </TestEpicSessionTab>
      </QueryClientProvider>
    ),
  });
}

describe("useMentionItems on the index lane", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    resetFakeDurableStreamTransports();
    lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    pickerStore = createComposerPickerStore();
    queryClient = createAppQueryClient();
    questions = createFakeEpicIndexQuestions(queryClient);
    mocks.supportsArtifactIndex = false;
    mocks.cloudEntries = [];
  });
  afterEach(() => {
    cleanup();
    setTestEpicSessionHostClientResolver(null);
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __resetEpicParkingForTests();
    useSelectionAuthorityStore.getState().reset();
    vi.useRealTimers();
  });

  it("offers this task's hits first in the server's order in place of the cloud's copies, then other tasks' by recency", async () => {
    mocks.cloudEntries = [
      cloudArtifact("other", "b2", "Other B2", 200),
      cloudArtifact(EPIC_ID, "id-Zeta", "Cloud copy of Zeta", 9_000),
      cloudArtifact("other", "b1", "Other B1", 500),
      cloudArtifact(EPIC_ID, "cloud-only", "Cloud only", 8_000),
    ];
    answerWith(["Zeta", "Alpha"]);
    openArtifactsStep("");
    mount();
    await settle(1_000);

    expect(offeredIds()).toEqual([
      `spec:${EPIC_ID}:id-Zeta`,
      `spec:${EPIC_ID}:id-Alpha`,
      "spec:other:b1",
      "spec:other:b2",
    ]);
    expect(pickerStore.getState().items.map((item) => item.id)).not.toContain(
      `spec:${EPIC_ID}:cloud-only`,
    );
  });

  it.each([
    { supportsArtifactIndex: false, kinds: MARKDOWN_KINDS },
    { supportsArtifactIndex: true, kinds: [] },
  ])(
    "asks for the first page of the trimmed query with kinds $kinds when supportsArtifactIndex is $supportsArtifactIndex",
    async ({ supportsArtifactIndex, kinds }) => {
      mocks.supportsArtifactIndex = supportsArtifactIndex;
      answerWith(["Alpha"]);
      openArtifactsStep("  al ");
      mount();
      await settle(1_000);

      expect(questions.requests("searchTitles")).toEqual([
        {
          epicId: EPIC_ID,
          query: "al",
          kinds,
          limit: MENTION_RESULT_LIMIT,
          cursor: null,
        },
      ]);
    },
  );

  it("shows the cloud's entries alone, with the menu not loading, while the lane does not hold the index confirmed", async () => {
    lane.setIndexConfirmed(false);
    mocks.cloudEntries = [cloudArtifact("other", "b1", "Other B1", 500)];
    answerWith(["Zeta"]);
    openArtifactsStep("");
    mount();
    await settle(1_000);

    expect(questions.requests("searchTitles")).toEqual([]);
    expect(offeredIds()).toEqual(["spec:other:b1"]);
    expect(pickerStore.getState().loading).toBe(false);

    act(() => lane.setIndexConfirmed(true));
    await settle(1_000);

    expect(offeredIds()).toEqual([`spec:${EPIC_ID}:id-Zeta`, "spec:other:b1"]);
  });

  it("shows the cloud's entries alone, not loading, while the answer is unavailable", async () => {
    mocks.cloudEntries = [cloudArtifact("other", "b1", "Other B1", 500)];
    questions.answer("searchTitles", {
      kind: "unavailable",
      reason: "loading",
    });
    openArtifactsStep("");
    mount();
    await settle(1_000);

    expect(questions.requests("searchTitles")).toHaveLength(1);
    expect(offeredIds()).toEqual(["spec:other:b1"]);
    expect(pickerStore.getState().loading).toBe(false);
  });

  it("asks nothing while the step does not ask the task's artifacts", async () => {
    answerWith(["Zeta"]);
    openArtifactsStep("");
    pickerStore.getState().setStep({
      kind: "provider",
      providerId: "files",
      stepId: "root",
      workspacePath: null,
    });
    mount();
    await settle(1_000);

    expect(questions.requests("searchTitles")).toEqual([]);
  });
});
