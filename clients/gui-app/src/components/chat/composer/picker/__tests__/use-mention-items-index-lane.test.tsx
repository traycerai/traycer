/**
 * The mention picker for a task read through the artifact index lane: the
 * current task's artifact suggestions are the serving computer's title-search
 * hits, in its order, in place of the cloud's copies of that task's artifacts.
 */
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  mentionProviderRegistry,
  ROOT_MENTION_STEP,
  type MentionFlowStep,
} from "@/lib/composer/mentions";
import { render, screen } from "@testing-library/react";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import { setTestEpicSessionHostClientResolver } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { ComposerMenu } from "../../menu/composer-menu";
import type { EpicMentionArtifactSuggestion } from "@traycer/protocol/host/epic/unary-schemas";
import type { EpicIndexSearchTitlesResponse } from "@traycer/protocol/host/epic/index-questions";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { serveWholeList } from "@/lib/host/test-support/serve-whole-list";
import {
  createComposerPickerStore,
  type ComposerPickerStore,
} from "../composer-picker-store";
import {
  MENTION_RESULT_LIMIT,
  useMentionItems,
  type UseMentionItemsParams,
} from "../use-mention-items";
import { AsleepSandboxContext } from "@/lib/host/asleep-sandbox-context";

const mocks = vi.hoisted(() => ({
  supportsArtifactIndex: false,
  cloudEntries: [] as unknown[],
  hosts: [] as Array<{ hostId: string; label: string; kind: string }>,
  authState: { status: "signed-in" },
  refetchCloud: vi.fn((): Promise<void> => Promise.resolve()),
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
    data: mocks.hosts,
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
    refetch: mocks.refetchCloud,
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
  useCloudEpicTasksQuery: () => ({
    tasks: [],
    pageIdentity: "mention-page",
    refetchOnScreen: () => Promise.resolve(undefined),
  }),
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
const FAR_PAST_ANY_RETRY_MS = 10 * 60_000;
const MARKDOWN_KINDS = ["review", "spec", "story", "ticket"];

let rig: IndexLaneRig;
let pickerStore: ComposerPickerStore;
const dismiss = vi.fn();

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
  rig.questions.answer("searchTitles", {
    kind: "answer",
    hits: titles.map((title, index) => ({
      artifact: entryOf(`id-${title}`, { title, updatedAt: index + 1 })
        .artifact,
      ancestors: [],
    })),
    nextCursor: null,
  });
}

function openPicker(query: string): void {
  pickerStore.getState().openPicker({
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

function openArtifactsStep(query: string): void {
  openPicker(query);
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
  const params: UseMentionItemsParams = {
    pickerStore,
    hostClient: null,
    mentionRoots: ["/repo"],
    currentEpicId: EPIC_ID,
    currentChatId: null,
  };
  renderHook(() => useMentionItems(params), { wrapper: rig.Wrapper });
}

/** Opens the root menu once the task session is up, as in the app, where the tab opens it first. */
async function openRootMenuOnceSessionIsUp(query: string): Promise<void> {
  mount();
  await settle(0);
  act(() => openPicker(query));
  await settle(1_000);
}

function searchTitleRequests() {
  return rig.questions.requests("searchTitles");
}

describe("useMentionItems on the index lane", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    rig = createIndexLaneRig({
      epicId: EPIC_ID,
      tabId: "tab-mention-lane",
      lane: true,
    });
    pickerStore = createComposerPickerStore();
    dismiss.mockReset();
    mocks.supportsArtifactIndex = false;
    mocks.cloudEntries = [];
    mocks.hosts = [];
    mocks.authState.status = "signed-in";
    mocks.refetchCloud.mockClear();
  });
  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
    vi.useRealTimers();
  });

  it("updates the task name beside an unchanged title-search hit", async () => {
    answerWith(["Zeta"]);
    openArtifactsStep("");
    mount();
    await settle(1_000);
    expect(offeredIds()).toEqual([`spec:${EPIC_ID}:id-Zeta`]);
    const handle = getOpenEpicRegistry().peek(EPIC_ID);
    if (!handle) throw new Error("Missing open task");
    act(() =>
      handle.store.setState((state) => ({
        epic: { ...state.epic, title: "Renamed" },
      })),
    );
    const hit = pickerStore
      .getState()
      .items.find((item) => item.id === `spec:${EPIC_ID}:id-Zeta`);
    expect(hit).toMatchObject({ entry: { detail: "Renamed" } });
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

      expect(searchTitleRequests()).toEqual([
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

    expect(searchTitleRequests()).toEqual([]);
  });

  it("asks nothing and loads on the Artifacts step until the lane holds the index confirmed, then offers the hits", async () => {
    rig.lane.setIndexConfirmed(false);
    mocks.cloudEntries = [cloudArtifact("other", "b1", "Other B1", 500)];
    answerWith(["Zeta"]);
    openArtifactsStep("");
    mount();
    await settle(1_000);

    expect(searchTitleRequests()).toEqual([]);
    expect(offeredIds()).toEqual(["spec:other:b1"]);
    expect(pickerStore.getState().loading).toBe(true);

    act(() => rig.lane.setIndexConfirmed(true));
    await settle(1_000);

    expect(offeredIds()).toEqual([`spec:${EPIC_ID}:id-Zeta`, "spec:other:b1"]);
    expect(pickerStore.getState().loading).toBe(false);
  });

  it("asks an unavailable answer once more, then nothing, and loads meanwhile on the Artifacts step", async () => {
    mocks.cloudEntries = [cloudArtifact("other", "b1", "Other B1", 500)];
    rig.questions.answer("searchTitles", {
      kind: "unavailable",
      reason: "loading",
    });
    openArtifactsStep("");
    mount();
    await settle(1_000);
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(searchTitleRequests()).toHaveLength(2);
    expect(offeredIds()).toEqual(["spec:other:b1"]);
    expect(pickerStore.getState().loading).toBe(true);
  });

  function mountSleepingSandbox(hostId: string): void {
    const params: UseMentionItemsParams = {
      pickerStore,
      hostClient: null,
      mentionRoots: ["/repo"],
      currentEpicId: EPIC_ID,
      currentChatId: null,
    };
    renderHook(() => useMentionItems(params), {
      wrapper: (props) => (
        <AsleepSandboxContext
          value={{
            hostId,
            name: "test-box",
            listsFromIt: true,
            start: () => undefined,
          }}
        >
          <rig.Wrapper>{props.children}</rig.Wrapper>
        </AsleepSandboxContext>
      ),
    });
  }

  it("does not load on the Artifacts step for a search the sleeping sandbox will not answer, and offers the cloud's entries", async () => {
    mocks.cloudEntries = [cloudArtifact("other", "b1", "Other B1", 500)];
    rig.questions.answer("searchTitles", {
      kind: "unavailable",
      reason: "loading",
    });
    openArtifactsStep("");
    mountSleepingSandbox(rig.questions.hostClient.getActiveHostId() ?? "");
    await settle(1_000);

    expect(offeredIds()).toEqual(["spec:other:b1"]);
    expect(pickerStore.getState().loading).toBe(false);
  });

  it("stops loading when a sleeping sandbox's directory row arrives while Artifacts is open", async () => {
    mocks.cloudEntries = [cloudArtifact("other", "b1", "Other B1", 500)];
    const hostId = rig.questions.hostClient.getActiveHostId();
    if (hostId === null) throw new Error("Expected a sandbox computer");
    rig.questions.setEndpoint("missing");
    rig.lane.setIndexConfirmed(false);
    openArtifactsStep("");
    mountSleepingSandbox(hostId);
    await settle(100);
    expect(pickerStore.getState().loading).toBe(true);
    act(() => rig.questions.setEndpoint(false));
    await settle(1_000);
    expect(offeredIds()).toEqual(["spec:other:b1"]);
    expect(pickerStore.getState().loading).toBe(false);
  });

  it("stops loading on the Artifacts step once the search fails, and offers the cloud's entries", async () => {
    mocks.cloudEntries = [cloudArtifact("other", "b1", "Other B1", 500)];
    rig.questions.fail("searchTitles", "the connection dropped");
    openArtifactsStep("");
    mount();
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(offeredIds()).toEqual(["spec:other:b1"]);
    expect(pickerStore.getState().loading).toBe(false);
  });

  describe("a typed root search whose only hit is this task's artifact", () => {
    it("stays open while the lane does not hold the index confirmed, and offers the hit once it does", async () => {
      rig.lane.setIndexConfirmed(false);
      answerWith(["Zeta report"]);
      await openRootMenuOnceSessionIsUp("Zeta");

      expect(dismiss).not.toHaveBeenCalled();
      expect(offeredIds()).toEqual([]);

      act(() => rig.lane.setIndexConfirmed(true));
      await settle(1_000);

      expect(offeredIds()).toEqual([`spec:${EPIC_ID}:id-Zeta report`]);
      expect(dismiss).not.toHaveBeenCalled();
    });

    it("stays open while the answer is unavailable", async () => {
      rig.questions.answer("searchTitles", {
        kind: "unavailable",
        reason: "loading",
      });
      await openRootMenuOnceSessionIsUp("Zeta");
      await settle(FAR_PAST_ANY_RETRY_MS);

      expect(dismiss).not.toHaveBeenCalled();
    });

    it("closes once the answer says nothing matched", async () => {
      answerWith([]);
      await openRootMenuOnceSessionIsUp("Zeta");

      expect(dismiss).toHaveBeenCalledTimes(1);
    });
  });

  it("keeps the server's order for the root list through both ranking passes", async () => {
    mocks.hosts = [{ hostId: "studio-1", label: "Studio", kind: "personal" }];
    answerWith(["Alpha reference", "Alpha"]);
    await openRootMenuOnceSessionIsUp("Alpha");

    expect(offeredIds().filter((id) => id.startsWith("spec:"))).toEqual([
      `spec:${EPIC_ID}:id-Alpha reference`,
      `spec:${EPIC_ID}:id-Alpha`,
    ]);
  });

  it("counts a hit as matched when the query and its title are in different Unicode normalizations", async () => {
    const composed = "가";
    const decomposed = "가";
    answerWith([`${decomposed} notes`]);
    await openRootMenuOnceSessionIsUp(composed);

    expect(dismiss).not.toHaveBeenCalled();
    expect(offeredIds()).toEqual([`spec:${EPIC_ID}:id-${decomposed} notes`]);
  });

  describe("Refresh artifacts", () => {
    function refresh() {
      const chrome = pickerStore.getState().stepChrome;
      if (chrome === null || chrome.refresh === null) {
        throw new Error("the Artifacts step offers no refresh");
      }
      return chrome.refresh;
    }

    it("asks the title search again, and shows refreshing until it answers", async () => {
      answerWith(["Zeta"]);
      openArtifactsStep("");
      mount();
      await settle(1_000);

      expect(searchTitleRequests()).toHaveLength(1);

      const held = rig.questions.holdNext("searchTitles");
      act(() => {
        void refresh().onRefresh();
      });
      await settle(0);

      expect(searchTitleRequests()).toHaveLength(2);
      expect(refresh().refreshing).toBe(true);

      held.release({
        kind: "answer",
        hits: [],
        nextCursor: null,
      });
      await settle(0);

      expect(refresh().refreshing).toBe(false);
    });

    it("asks nothing while the lane does not hold the index confirmed", async () => {
      rig.lane.setIndexConfirmed(false);
      openArtifactsStep("");
      mount();
      await settle(1_000);
      await act(() => refresh().onRefresh());

      expect(searchTitleRequests()).toEqual([]);
    });
  });

  describe("an empty root list while the title search is unanswered", () => {
    function renderMenu(): void {
      render(
        <ComposerMenu
          pickerStore={pickerStore}
          replyRow={null}
          menuCopy={mentionProviderRegistry.menuCopy}
          listboxId={null}
        />,
      );
    }

    it.each([
      {
        unanswered: "the lane does not hold the index confirmed",
        arrange: () => rig.lane.setIndexConfirmed(false),
      },
      {
        unanswered: "the answer is unavailable",
        arrange: () =>
          rig.questions.answer("searchTitles", {
            kind: "unavailable",
            reason: "loading",
          }),
      },
    ])(
      "says it is loading rather than that nothing matched while $unanswered",
      async ({ arrange }) => {
        arrange();
        await openRootMenuOnceSessionIsUp("Zeta");
        renderMenu();

        expect(pickerStore.getState().loading).toBe(true);
        expect(screen.getByText("Loading…")).toBeTruthy();
        expect(screen.queryByText("No matching mentions")).toBeNull();
      },
    );

    it("is not loading when another source has rows", async () => {
      rig.lane.setIndexConfirmed(false);
      mocks.cloudEntries = [
        cloudArtifact("other", "b1", "Zeta elsewhere", 500),
      ];
      await openRootMenuOnceSessionIsUp("Zeta");

      expect(offeredIds()).toEqual(["spec:other:b1"]);
      expect(pickerStore.getState().loading).toBe(false);
    });
  });

  describe("Refresh artifacts without an index session", () => {
    function refreshOf() {
      const chrome = pickerStore.getState().stepChrome;
      if (chrome === null || chrome.refresh === null) {
        throw new Error("the Artifacts step offers no refresh");
      }
      return chrome.refresh;
    }

    it("refetches the cloud's entries and leaves a task whose session has no host client alone", async () => {
      rig = createIndexLaneRig({
        epicId: EPIC_ID,
        tabId: "tab-mention-legacy",
        lane: false,
      });
      // The landing composer: the task session's host client is `null`, so a
      // title-search refetch that got through would fail and retry.
      setTestEpicSessionHostClientResolver(() => null);
      openArtifactsStep("");
      mount();
      serveWholeList(EPIC_ID);
      await settle(1_000);
      let settled = false;
      act(() => {
        void refreshOf()
          .onRefresh()
          .then(() => {
            settled = true;
          });
      });
      const refreshingRightAfterPress = refreshOf().refreshing;
      await settle(0);

      expect(settled).toBe(true);
      expect(refreshingRightAfterPress).toBe(false);

      await settle(FAR_PAST_ANY_RETRY_MS);

      expect(refreshOf().refreshing).toBe(false);
      expect(pickerStore.getState().loading).toBe(false);
      expect(mocks.refetchCloud).toHaveBeenCalledTimes(1);
      expect(rig.questions.allRequests()).toEqual([]);
      expect(
        rig.queryClient
          .getQueryCache()
          .findAll({ queryKey: ["host"] })
          .filter((query) => query.queryKey[2] === "epic.index.searchTitles")
          .map((query) => query.state.status),
      ).not.toContain("error");
    });

    it("refetches nothing when the cloud verdict no longer authorizes", async () => {
      answerWith(["Zeta"]);
      openArtifactsStep("");
      mount();
      await settle(1_000);
      mocks.authState.status = "signed-out";
      await act(() => refreshOf().onRefresh());
      await settle(0);

      expect(mocks.refetchCloud).not.toHaveBeenCalled();
      expect(searchTitleRequests()).toHaveLength(1);
    });
  });

  describe("a failed title search", () => {
    function renderMenu(): void {
      render(
        <ComposerMenu
          pickerStore={pickerStore}
          replyRow={null}
          menuCopy={mentionProviderRegistry.menuCopy}
          listboxId={null}
        />,
      );
    }

    it("says so on a typed root search with no other rows, not that nothing matched", async () => {
      rig.questions.fail("searchTitles", "the connection dropped");
      await openRootMenuOnceSessionIsUp("Zeta");
      await settle(FAR_PAST_ANY_RETRY_MS);
      renderMenu();

      expect(screen.getByText("Couldn't load artifacts.")).toBeTruthy();
      expect(screen.queryByText("No matching mentions")).toBeNull();
    });

    it("says so under the other rows on the Artifacts step", async () => {
      mocks.cloudEntries = [cloudArtifact("other", "b1", "Other B1", 500)];
      rig.questions.fail("searchTitles", "the connection dropped");
      openArtifactsStep("");
      mount();
      await settle(FAR_PAST_ANY_RETRY_MS);
      renderMenu();

      expect(screen.getByText("Other B1")).toBeTruthy();
      expect(screen.getByText("Couldn't load artifacts.")).toBeTruthy();
    });

    it("says so when the one recovery ask a reader owed is refused for good", async () => {
      const held = rig.questions.holdNext("searchTitles");
      await openRootMenuOnceSessionIsUp("Zeta");
      act(() => pickerStore.getState().closeSession(1));
      await settle(0);
      held.release({ kind: "unavailable", reason: "loading" });
      await settle(0);
      rig.questions.answer("searchTitles", () => {
        const refusal = HostRpcError.fromWireEnvelope(
          { code: "FORBIDDEN", message: "The search was refused." },
          "search-titles-refused",
          "epic.index.searchTitles",
        );
        markTargetAnswer(refusal);
        throw refusal;
      });
      act(() => openPicker("Zeta"));
      await settle(FAR_PAST_ANY_RETRY_MS);
      renderMenu();

      expect(searchTitleRequests()).toHaveLength(2);
      expect(screen.getByText("Couldn't load artifacts.")).toBeTruthy();
      expect(screen.queryByText("No matching mentions")).toBeNull();
    });
  });

  it("keeps a typed root search loading, not dismissed, after a refresh the reader leaves and returns to", async () => {
    const emptyAnswer: EpicIndexSearchTitlesResponse = {
      kind: "answer",
      hits: [],
      nextCursor: null,
    };
    rig.questions.answer("searchTitles", (request) =>
      request.query === "Zeta"
        ? emptyAnswer
        : { kind: "unavailable", reason: "notOpen" },
    );
    openArtifactsStep("Zeta");
    mount();
    await settle(1_000);

    expect(searchTitleRequests()).toHaveLength(1);

    const refresh = rig.questions.holdNext("searchTitles");
    const pressRefresh = pickerStore.getState().stepChrome?.refresh;
    if (pressRefresh === null || pressRefresh === undefined) {
      throw new Error("the Artifacts step offers no refresh");
    }
    act(() => {
      void pressRefresh.onRefresh();
    });
    await settle(0);
    const recovery = rig.questions.holdNext("searchTitles");
    refresh.release({ kind: "unavailable", reason: "loading" });
    await settle(0);

    expect(searchTitleRequests()).toHaveLength(3);

    act(() => pickerStore.getState().setStep(ROOT_MENTION_STEP));
    for (const query of ["Other", "Zeta"]) {
      act(() =>
        pickerStore.getState().updateRange({
          sessionId: 1,
          range: { from: 0, to: query.length + 1 },
          query,
          slashScope: null,
          clientRect: null,
        }),
      );
      await settle(1_000);
    }
    recovery.release({ kind: "unavailable", reason: "loading" });
    await settle(FAR_PAST_ANY_RETRY_MS);
    render(
      <ComposerMenu
        pickerStore={pickerStore}
        replyRow={null}
        menuCopy={mentionProviderRegistry.menuCopy}
        listboxId={null}
      />,
    );

    expect(
      searchTitleRequests().filter((request) => request.query === "Zeta"),
    ).toHaveLength(3);
    expect(dismiss).not.toHaveBeenCalled();
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(screen.queryByText("No matching mentions")).toBeNull();
  });
});
