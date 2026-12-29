/**
 * The `@` menu while the task's index is held: the controller withdraws the
 * active session and keeps the display one. This task's own hits stay, in the
 * serving computer's order.
 */
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { MentionFlowStep } from "@/lib/composer/mentions";
import type { EpicMentionArtifactSuggestion } from "@traycer/protocol/host/epic/unary-schemas";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import {
  createComposerPickerStore,
  type ComposerPickerStore,
} from "../composer-picker-store";
import {
  useMentionItems,
  type UseMentionItemsParams,
} from "../use-mention-items";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";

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

const EPIC_ID = "epic-mention-held";
const OTHER_EPIC_ID = "epic-mention-held-other";
/** Past every retry, and short of parking the hidden task. */
const FAR_PAST_ANY_RETRY_MS = 60_000;
const ARTIFACTS_STEP: MentionFlowStep = {
  kind: "provider",
  providerId: "artifacts",
  stepId: "root",
  workspacePath: null,
};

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
/** Each offered row's id and title: the title tells a hit from the cloud's copy. */
function offered(): string[][] {
  return pickerStore
    .getState()
    .items.flatMap((item) =>
      item.kind === "mention" && item.id !== "mention-back"
        ? [[item.id, item.entry.label]]
        : [],
    );
}

async function settle(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const OFFERED = [
  [`spec:${EPIC_ID}:id-Zeta`, "Zeta"],
  [`spec:${EPIC_ID}:id-Alpha`, "Alpha"],
  ["spec:other:b1", "Other B1"],
];

/** The computer revokes this person's access to the task. */
function loseAccess(): void {
  rig.task().statusCallbacks().onTransition(
    {
      kind: "permissionChanged",
      hasBinaryPayload: false,
      authorityEpoch: rig.lane.authorityEpoch,
      securityEpoch: 2,
      permissionRole: null,
    },
    true,
  );
}

/** The computer says the task was deleted. */
function deleteTask(): void {
  rig
    .task()
    .statusCallbacks()
    .onTransition(
      {
        kind: "epicDeleted",
        hasBinaryPayload: false,
        authorityEpoch: rig.lane.authorityEpoch,
        attribution: {
          deletedByDisplayName: null,
          deletedByTraycerUserId: null,
        },
      },
      true,
    );
}

function taskState() {
  return getOpenEpicRegistry().peek(EPIC_ID)?.store.getState();
}

function answerWith(titles: readonly string[]) {
  return {
    kind: "answer" as const,
    hits: titles.map((title, index) => ({
      artifact: entryOf(`id-${title}`, { title, updatedAt: index + 1 })
        .artifact,
      ancestors: [],
    })),
    nextCursor: null,
  };
}

function asks() {
  return rig.questions.requests("searchTitles");
}

function openMention(query: string, step: "root" | "artifacts"): void {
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
  if (step === "artifacts") pickerStore.getState().setStep(ARTIFACTS_STEP);
}

function Picker(props: { readonly epicId: string }): null {
  useMentionItems({
    pickerStore,
    hostClient: null,
    mentionRoots: ["/repo"],
    currentEpicId: props.epicId,
    currentChatId: null,
  });
  return null;
}

function view(epicId: string) {
  return (
    <QueryClientProvider client={rig.queryClient}>
      <TestEpicSessionTab epicId={epicId} tabId={`tab-mention-held-${epicId}`}>
        <Picker epicId={epicId} />
      </TestEpicSessionTab>
    </QueryClientProvider>
  );
}

async function draw() {
  openMention("", "artifacts");
  const drawn = render(view(EPIC_ID));
  await settle(1_000);
  return drawn;
}

function expectHeld(epicId: string): void {
  expect(
    getEpicSessionController().readArtifactIndexSession(epicId),
  ).toBeNull();
  expect(
    getEpicSessionController().readArtifactIndexDisplaySession(epicId),
  ).not.toBeNull();
}

async function hold(): Promise<void> {
  act(() => {
    rig.lane.setIndexConfirmed(false);
  });
  await settle(1_000);
  expectHeld(EPIC_ID);
}

async function standAgain(): Promise<void> {
  act(() => {
    rig.lane.setIndexConfirmed(true);
  });
  await settle(1_000);
}

/** The offered rows that are a task's own artifacts. */
function ownRows(epicId: string): string[][] {
  return offered().filter(([id]) => id.startsWith(`spec:${epicId}:`));
}

/** With no answer to show, the menu offers the cloud's list alone. */
const CLOUD_LIST = [
  [`spec:${EPIC_ID}:id-Zeta`, "Cloud copy of Zeta"],
  ["spec:other:b1", "Other B1"],
];

describe("useMentionItems while the index is held", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    rig = createAttestedIndexLaneRig({
      epicId: EPIC_ID,
      tabId: "tab-mention-held",
    });
    pickerStore = createComposerPickerStore();
    dismiss.mockReset();
    mocks.supportsArtifactIndex = false;
    mocks.cloudEntries = [
      cloudArtifact(EPIC_ID, "id-Zeta", "Cloud copy of Zeta", 9_000),
      cloudArtifact("other", "b1", "Other B1", 500),
    ];
    mocks.hosts = [];
    mocks.authState.status = "signed-in";
    mocks.refetchCloud.mockClear();
  });
  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
    vi.useRealTimers();
  });

  it.each([
    {
      hold: "loses its standing",
      start: () => rig.lane.setIndexConfirmed(false),
    },
    { hold: "loses its subscription", start: () => rig.lane.session.drop() },
  ])(
    "keeps this task's hits, in the same order, when the index $hold",
    async ({ start }) => {
      // Against both a recency and a title sort, so only the computer's order
      // gives this list.
      rig.questions.answer("searchTitles", {
        kind: "answer",
        hits: ["Zeta", "Alpha"].map((title, index) => ({
          artifact: entryOf(`id-${title}`, { title, updatedAt: index + 1 })
            .artifact,
          ancestors: [],
        })),
        nextCursor: null,
      });
      pickerStore.getState().openPicker({
        sessionId: 1,
        kind: "mention",
        slashScope: null,
        slashTrigger: null,
        range: { from: 0, to: 1 },
        query: "",
        commit: vi.fn(),
        dismiss,
        focusEditor: null,
        clientRect: null,
      });
      pickerStore.getState().setStep(ARTIFACTS_STEP);
      const params: UseMentionItemsParams = {
        pickerStore,
        hostClient: null,
        mentionRoots: ["/repo"],
        currentEpicId: EPIC_ID,
        currentChatId: null,
      };
      renderHook(() => useMentionItems(params), { wrapper: rig.Wrapper });
      await settle(1_000);
      expect(offered()).toEqual(OFFERED);

      act(() => {
        start();
      });
      await settle(1_000);
      expect(
        getEpicSessionController().readArtifactIndexSession(EPIC_ID),
      ).toBeNull();
      expect(
        getEpicSessionController().readArtifactIndexDisplaySession(EPIC_ID),
      ).not.toBeNull();

      expect(offered()).toEqual(OFFERED);
    },
  );

  it("loads with the cloud's rows, and asks nothing more, when the hold starts before the first answer", async () => {
    const first = rig.questions.holdNext("searchTitles");
    await draw();
    expect(asks()).toHaveLength(1);

    await hold();
    first.release(answerWith(["Zeta"]));
    await settle(1_000);

    expect(offered()).toEqual(CLOUD_LIST);
    expect(pickerStore.getState().loading).toBe(true);
    expect(asks()).toHaveLength(1);
  });

  it("keeps the hits, and asks once more, until the new answer replaces them", async () => {
    rig.questions.answer("searchTitles", answerWith(["Zeta", "Alpha"]));
    await draw();
    await hold();
    const before = asks().length;
    const next = rig.questions.holdNext("searchTitles");

    await standAgain();

    expect(asks()).toHaveLength(before + 1);
    expect(offered()).toEqual(OFFERED);
    next.release(answerWith(["New"]));
    await settle(1_000);
    // Once the computer answers, the cloud's copies of this task stand down.
    expect(offered()).toEqual([
      [`spec:${EPIC_ID}:id-New`, "New"],
      ["spec:other:b1", "Other B1"],
    ]);
    expect(asks()).toHaveLength(before + 1);
  });

  it("never shows the earlier query's hits for another typed during a hold", async () => {
    rig.questions.answer("searchTitles", answerWith(["Zeta", "Alpha"]));
    await draw();
    await hold();
    const before = asks().length;

    act(() => openMention("Alp", "artifacts"));
    await settle(1_000);

    expect(offered().map(([, label]) => label)).not.toContain("Alpha");
    expect(offered().map(([, label]) => label)).not.toContain("Zeta");
    expect(asks()).toHaveLength(before);
    expect(dismiss).not.toHaveBeenCalled();
  });

  it("drops the hits at another authority epoch, and never brings them back", async () => {
    rig.questions.answer("searchTitles", answerWith(["Zeta", "Alpha"]));
    await draw();
    await hold();

    act(() => {
      rig.lane.changeAuthorityEpoch("epoch-2");
    });
    await settle(1_000);
    expect(offered()).toEqual(CLOUD_LIST);

    const first = rig.questions.holdNext("searchTitles");
    const second = rig.questions.holdNext("searchTitles");
    act(() => {
      rig.serveCurrentEpoch();
    });
    await standAgain();
    expect(offered()).toEqual(CLOUD_LIST);

    first.release(answerWith(["Epoch"]));
    second.release(answerWith(["Epoch"]));
    await settle(1_000);
    expect(ownRows(EPIC_ID)).toEqual([[`spec:${EPIC_ID}:id-Epoch`, "Epoch"]]);
  });

  it.each([
    {
      end: "access to the task is lost",
      finish: () => loseAccess(),
      ended: () => taskState()?.accessLost === true,
    },
    {
      end: "the task is deleted",
      finish: () => deleteTask(),
      ended: () => (taskState()?.epicDeleted ?? null) !== null,
    },
  ])(
    "drops the hits, and stops loading, once $end",
    async ({ finish, ended }) => {
      rig.questions.answer("searchTitles", answerWith(["Zeta", "Alpha"]));
      await draw();
      await hold();

      // Read at once: a lost role reopens the lanes, and the rig grants the
      // access back as soon as time passes.
      act(() => {
        finish();
      });
      expect(ended()).toBe(true);

      expect(offered().map(([, label]) => label)).not.toContain("Alpha");
      expect(offered().map(([, label]) => label)).not.toContain("Zeta");
      expect(pickerStore.getState().loading).toBe(false);
    },
  );

  it("never shows one task's hits for another", async () => {
    rig.questions.answer("searchTitles", (request) =>
      answerWith(
        request.epicId === EPIC_ID ? ["Zeta", "Alpha"] : ["Elsewhere"],
      ),
    );
    const picker = await draw();
    await hold();

    picker.rerender(view(OTHER_EPIC_ID));
    await settle(1_000);
    expect(ownRows(OTHER_EPIC_ID)).toEqual([]);
    expect(offered().map(([, label]) => label)).not.toContain("Alpha");
    await standAgain();
    expect(ownRows(OTHER_EPIC_ID)).toEqual([
      [`spec:${OTHER_EPIC_ID}:id-Elsewhere`, "Elsewhere"],
    ]);

    act(() => {
      rig.lane.setIndexConfirmed(false);
    });
    await settle(1_000);
    expectHeld(OTHER_EPIC_ID);
    picker.rerender(view(EPIC_ID));
    await settle(1_000);

    expect(offered().map(([, label]) => label)).not.toContain("Elsewhere");
  });

  it.each([
    {
      failure: "a failed request",
      settleWith: () =>
        rig.questions.fail("searchTitles", "the computer failed"),
      loading: false,
    },
    {
      failure: "an unavailable answer",
      settleWith: () =>
        rig.questions.answer("searchTitles", {
          kind: "unavailable",
          reason: "notOpen",
        }),
      loading: true,
    },
  ])(
    "drops the kept hits once $failure settles the new ask",
    async ({ settleWith, loading }) => {
      rig.questions.answer("searchTitles", answerWith(["Zeta", "Alpha"]));
      await draw();
      await hold();
      settleWith();

      await standAgain();
      await settle(FAR_PAST_ANY_RETRY_MS);

      expect(offered()).toEqual(CLOUD_LIST);
      expect(pickerStore.getState().loading).toBe(loading);
    },
  );

  it("does not close a root menu whose only row is a kept hit, during the hold", async () => {
    rig.questions.answer("searchTitles", answerWith(["Zeta report"]));
    mocks.cloudEntries = [];
    // The tab opens the task before the menu opens, as in the app.
    render(view(EPIC_ID));
    await settle(0);
    act(() => openMention("Zeta", "root"));
    await settle(1_000);
    expect(ownRows(EPIC_ID)).toHaveLength(1);

    await hold();
    await settle(FAR_PAST_ANY_RETRY_MS);

    expect(ownRows(EPIC_ID)).toHaveLength(1);
    expect(dismiss).not.toHaveBeenCalled();
  });

  it("asks this task's title search nothing on Refresh during a hold", async () => {
    rig.questions.answer("searchTitles", answerWith(["Zeta"]));
    await draw();
    await hold();
    const before = asks().length;
    const refresh = pickerStore.getState().stepChrome?.refresh;
    if (refresh === undefined || refresh === null) {
      throw new Error("the Artifacts step offers no refresh");
    }

    await act(async () => {
      void refresh.onRefresh();
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(asks()).toHaveLength(before);
  });
});
