/**
 * The real Artifacts left-panel section (`EpicLeftPanelLoneSection`) for a new
 * task opened with an `opensNewTask: true` handoff: before its first snapshot,
 * when its first whole-list snapshot arrives, on the paged index before and
 * after the root total arrives, and when its snapshot fails.
 */
import {
  EPIC_INDEX_READ_PREPARATION_WAIT_MS,
  type EpicIndexReadResult,
} from "@traycer/protocol/host/epic/index-read";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  entryOf,
  indexStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  useAwaitingArtifacts,
  useEngagedFirstChat,
} from "@/components/epic-canvas/first-artifacts";
import { createArtifactPageReaders } from "@/stores/epics/artifact-index/artifact-page-readers";
import { createArtifactPageSession } from "@/stores/epics/artifact-index/artifact-page-session";
import { EpicLeftPanelLoneSection } from "@/components/epic-canvas/sidebar/epic-sidebar";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { createArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-stream-session";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  ArtifactIndexDisplaySessionContext,
  ArtifactIndexSessionContext,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import {
  registerInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import type { SnapshotFetchError } from "@/stores/epics/open-epic/runtime/epic-runtime-projection";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  laneArtifactRecord,
  laneTask,
  silentLaneFactories,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import { usePanelHeaderMenuStore } from "@/stores/epics/panel-header-menu-store";
import { usePanelHeaderSearchStore } from "@/stores/epics/panel-header-search-store";
import type { ArtifactSearchResults } from "@/components/epic-canvas/sidebar/use-artifact-search-results";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";

const INACTIVE_SEARCH: ArtifactSearchResults = {
  searchActive: false,
  scopeNotice: null,
  results: [],
  response: null,
  computerNeeded: false,
  isUnsupported: false,
  isError: false,
  isFetching: false,
  refetch: () => {},
};
vi.mock(
  "@/components/epic-canvas/sidebar/use-artifact-search-results",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    useArtifactSearchResults: (): ArtifactSearchResults => INACTIVE_SEARCH,
  }),
);
vi.mock("@/hooks/epic/use-epic-export-artifacts-mutation", () => ({
  useEpicExportArtifacts: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/epic/use-epic-node-mutations", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/epic/use-epic-node-mutations")
    >();
  return {
    ...actual,
    useEpicCreateArtifact: () => ({
      isPending: false,
      mutate: vi.fn(),
      mutateAsync: () => new Promise(() => undefined),
    }),
    useEpicDeleteArtifact: () => ({ mutate: vi.fn(), isPending: false }),
    useEpicRenameArtifact: () => ({ mutate: vi.fn(), isPending: false }),
  };
});
vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => false,
}));

const EPIC_ID = "epic-new-opening";
const TAB_ID = "tab-new-opening";
const CHAT_ID = "chat-new-opening";
const HOST_ID = "test-host";
const USER_ID = "user-1";
const SKELETON_SELECTOR = '[aria-busy="true"], [data-slot="skeleton"]';

let openHandle: OpenedStoreForTest | null = null;
let openIndexSession: ArtifactIndexSession | null = null;

interface SectionRenderState {
  readonly handle: OpenedStoreForTest;
  readonly snapshotLoaded: boolean;
  readonly snapshotFetchError: SnapshotFetchError | null;
  readonly indexSession: ArtifactIndexSession | null;
  readonly displaySession: ArtifactIndexSession | null;
  readonly firstChat?: ReactElement;
}

function registerOpeningHandoff(): void {
  registerInitialChatHandoff({
    hostId: HOST_ID,
    userId: USER_ID,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    content: { type: "doc", content: [] },
    settings: {
      ultracode: false,
      harnessId: "codex",
      model: "codex-test",
      permissionMode: "supervised",
      reasoningEffort: "high",
      serviceTier: null,
      agentMode: "epic",
      profileId: null,
    },
    worktreeIntent: null,
    placement: null,
    opensNewTask: true,
    messageId: "msg-1",
    clientActionId: "cai-1",
    createdAt: 1,
  });
}

function buildSectionTree(
  queryClient: QueryClient,
  state: SectionRenderState,
): ReactElement {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <SidebarProvider>
          <EpicSessionContext.Provider value={state.handle}>
            <ArtifactIndexSessionContext.Provider value={state.indexSession}>
              <ArtifactIndexDisplaySessionContext.Provider
                value={state.displaySession}
              >
                <SnapshotLoadingProvider
                  value={{
                    snapshotLoaded: state.snapshotLoaded,
                    snapshotFetchError: state.snapshotFetchError,
                  }}
                >
                  <EpicLeftPanelLoneSection
                    epicId={state.handle.epicId}
                    tabId={TAB_ID}
                    panelId="artifacts"
                  />
                  {state.firstChat}
                </SnapshotLoadingProvider>
              </ArtifactIndexDisplaySessionContext.Provider>
            </ArtifactIndexSessionContext.Provider>
          </EpicSessionContext.Provider>
        </SidebarProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function renderSection(state: SectionRenderState) {
  const queryClient = new QueryClient();
  const view = render(buildSectionTree(queryClient, state));
  return {
    container: view.container,
    rerenderState: (nextState: SectionRenderState) => {
      view.rerender(buildSectionTree(queryClient, nextState));
    },
  };
}

function consumeOpening() {
  act(() => {
    useInitialChatHandoffStore.getState().consume({
      hostId: HOST_ID,
      userId: USER_ID,
      epicId: EPIC_ID,
    });
  });
}

function pendingPage() {
  recordNegotiatedHostMethods(HOST_ID, ["epic.index.read"]);
  const opened = openStoreForTest({
    epicId: EPIC_ID,
    userId: USER_ID,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  openHandle = opened;
  const mode = {
    pair: "state2Read1" as const,
    authorityEpoch: "epoch-1",
    replicaGeneration: 1,
    cycle: 1,
  };
  opened.store.setState({
    snapshotLoaded: true,
    permissionRole: "editor",
    artifactRecordMode: mode,
    artifactRecordDisplayMode: mode,
  });
  const pages = createArtifactPageSession(EPIC_ID, undefined);
  const index = createArtifactPageReaders(EPIC_ID, pages);
  openIndexSession = index;
  const sent = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<EpicIndexReadResult>();
  const retry = Promise.withResolvers<EpicIndexReadResult>();
  let started = false;
  const attachment = pages.attach({
    authorityEpoch: mode.authorityEpoch,
    current: () => true,
    read: () => {
      if (started) return retry.promise;
      started = true;
      sent.resolve();
      return reply.promise;
    },
  });

  const section = {
    handle: { ...opened, hostId: HOST_ID, artifactPages: pages },
    snapshotLoaded: true,
    snapshotFetchError: null,
    indexSession: index,
    displaySession: index,
  };
  return { section, sent, reply, attachment, pages };
}

beforeEach(() => {
  taskPanelLayout.reset();
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: USER_ID, userName: "Owner", email: "o@example.com" },
  });
  registerOpeningHandoff();
  useLeftPanelStore.getState().setActivePanelId(TAB_ID, "artifacts");
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  openIndexSession?.dispose();
  openIndexSession = null;
  openHandle?.dispose();
  openHandle = null;
  useInitialChatHandoffStore.getState().resetForTests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
  useEpicSidebarExpansionStore.setState(
    useEpicSidebarExpansionStore.getInitialState(),
    true,
  );
  usePanelHeaderMenuStore.setState(
    usePanelHeaderMenuStore.getInitialState(),
    true,
  );
  usePanelHeaderSearchStore.setState(
    usePanelHeaderSearchStore.getInitialState(),
    true,
  );
});

describe('<EpicLeftPanelLoneSection panelId="artifacts" /> for a newly opened task', () => {
  it("draws the empty copy and live header actions with zero skeletons before the first snapshot", () => {
    const handle = openStoreForTest({
      epicId: EPIC_ID,
      userId: USER_ID,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    openHandle = handle;

    expect(handle.store.getState().snapshotLoaded).toBe(false);
    expect(handle.store.getState().artifactRecordMode).toBeNull();
    expect(handle.store.getState().artifactRecordDisplayMode).toBeNull();

    const view = renderSection({
      handle,
      snapshotLoaded: false,
      snapshotFetchError: null,
      indexSession: null,
      displaySession: null,
    });

    expect(
      screen.getByTestId("epic-artifact-sidebar-empty").textContent,
    ).toContain("No artifacts yet.");
    expect(screen.queryByTestId("artifacts-panel-skeleton")).toBeNull();
    expect(view.container.querySelectorAll(SKELETON_SELECTOR)).toHaveLength(0);

    const addButton = screen.getByRole("button", { name: "Add artifact" });
    expect(addButton.getAttribute("aria-disabled")).toBe("true");
    expect(addButton).toHaveProperty("disabled", false);
    expect(addButton.closest("[inert]")).toBeNull();

    const moreButton = screen.getByTestId("epic-sidebar-more-artifacts");
    expect(moreButton.closest("[inert]")).toBeNull();
  });

  it("renders the skeleton and not the empty copy for an existing task before its first snapshot", () => {
    useInitialChatHandoffStore.getState().resetForTests();
    const handle = openStoreForTest({
      epicId: EPIC_ID,
      userId: USER_ID,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    openHandle = handle;

    renderSection({
      handle,
      snapshotLoaded: false,
      snapshotFetchError: null,
      indexSession: null,
      displaySession: null,
    });

    expect(screen.getByTestId("artifacts-panel-skeleton")).toBeTruthy();
    expect(screen.queryByText("No artifacts yet.")).toBeNull();
  });

  it("draws the root artifact and enables Add artifact once the first whole-list snapshot arrives", () => {
    const lanes = createLaneSessionDriver({
      unaries: absentLaneUnaries(),
      onLanesOpened: null,
    });
    const handle = openStoreForTest({
      epicId: EPIC_ID,
      userId: USER_ID,
      factories: lanes.factories,
      writeCommand: null,
    });
    openHandle = handle;

    const view = renderSection({
      handle,
      snapshotLoaded: false,
      snapshotFetchError: null,
      indexSession: null,
      displaySession: null,
    });
    expect(screen.getByText("No artifacts yet.")).toBeTruthy();

    act(() => {
      lanes.serve(
        laneTask({
          authorityEpoch: WHOLE_LIST_MODE.authorityEpoch,
          permissionRole: "editor",
          artifactRecords: [
            laneArtifactRecord({
              id: "spec-1",
              title: "Project plan",
              kind: "spec",
              parentId: null,
              revision: 0,
            }),
          ],
        }),
      );
      handle.store.setState({
        snapshotLoaded: true,
        permissionRole: "editor",
        artifactRecordMode: WHOLE_LIST_MODE,
        artifactRecordDisplayMode: WHOLE_LIST_MODE,
      });
    });
    view.rerenderState({
      handle,
      snapshotLoaded: true,
      snapshotFetchError: null,
      indexSession: null,
      displaySession: null,
    });

    expect(screen.getByText("Project plan")).toBeTruthy();
    expect(screen.queryByText("No artifacts yet.")).toBeNull();
    expect(view.container.querySelectorAll(SKELETON_SELECTOR)).toHaveLength(0);

    const addButton = screen.getByRole("button", { name: "Add artifact" });
    expect(addButton.getAttribute("aria-disabled")).toBeNull();
    expect(addButton).toHaveProperty("disabled", false);
  });

  it("keeps the empty copy and disabled Add artifact on a paged task until the index stands and delivers its root page", async () => {
    const handle = openStoreForTest({
      epicId: EPIC_ID,
      userId: USER_ID,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    openHandle = handle;
    const pagedMode = {
      pair: "state2Index1" as const,
      authorityEpoch: "epoch-1",
      replicaGeneration: 1,
      cycle: 1,
    };
    handle.store.setState({
      snapshotLoaded: true,
      permissionRole: "editor",
      artifactRecordMode: pagedMode,
      artifactRecordDisplayMode: pagedMode,
    });

    const view = renderSection({
      handle,
      snapshotLoaded: true,
      snapshotFetchError: null,
      indexSession: null,
      displaySession: null,
    });

    expect(screen.getByText("No artifacts yet.")).toBeTruthy();
    expect(view.container.querySelectorAll(SKELETON_SELECTOR)).toHaveLength(0);
    expect(
      screen
        .getByRole("button", { name: "Add artifact" })
        .getAttribute("aria-disabled"),
    ).toBe("true");

    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "queued" });
    const session = createArtifactIndexSession({
      epicId: EPIC_ID,
      streamClientFactory: indexStreamClientFactory(lane),
      schedule: (task) => {
        queueMicrotask(task);
      },
      now: () => 0,
    });
    openIndexSession = session;

    view.rerenderState({
      handle,
      snapshotLoaded: true,
      snapshotFetchError: null,
      indexSession: session,
      displaySession: session,
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText("No artifacts yet.")).toBeTruthy();
    expect(view.container.querySelectorAll(SKELETON_SELECTOR)).toHaveLength(0);

    consumeOpening();
    expect(screen.queryByTestId("artifacts-panel-skeleton")).toBeNull();
    expect(screen.getByText("No artifacts yet.")).toBeTruthy();

    act(() => {
      lane.upsert([entryOf("art-1", { title: "Indexed plan" })]);
      lane.flush();
    });

    expect(await screen.findByText("Indexed plan")).toBeTruthy();
    expect(screen.queryByText("No artifacts yet.")).toBeNull();
    const addButton = screen.getByRole("button", { name: "Add artifact" });
    expect(addButton.getAttribute("aria-disabled")).toBeNull();
    expect(addButton).toHaveProperty("disabled", false);
  });

  it("keeps the opening empty when the first send settles before the root read", async () => {
    const { section, sent, reply, attachment, pages } = pendingPage();
    try {
      const view = renderSection(section);
      await act(() => sent.promise);
      expect(screen.getByText("No artifacts yet.")).toBeTruthy();
      consumeOpening();
      expect(view.container.querySelectorAll(SKELETON_SELECTOR)).toHaveLength(
        0,
      );
      expect(screen.getByText("No artifacts yet.")).toBeTruthy();
      await act(async () => {
        reply.resolve({
          authorityEpoch: "epoch-1",
          revision: { published: 1, edits: 0 },
          windows: [{ total: 0, folderCount: 0, rows: [], points: [] }],
          ids: [],
          reveal: null,
          ancestors: [],
        });
        await reply.promise;
      });
      expect(pages.store.getState().status).toBe("ready");
      expect(screen.getByText("No artifacts yet.")).toBeTruthy();
    } finally {
      act(() => attachment.close());
    }
  });

  it("stops showing an empty task when the index is still preparing after the initial wait", async () => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    const { section, sent, reply, attachment, pages } = pendingPage();
    try {
      renderSection(section);
      await act(() => sent.promise);
      consumeOpening();
      expect(screen.getByText("No artifacts yet.")).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(EPIC_INDEX_READ_PREPARATION_WAIT_MS);
        reply.resolve({ kind: "preparing" });
        await reply.promise;
      });
      expect(pages.store.getState().landingReadExhausted).toBe(true);
      expect(screen.queryByText("No artifacts yet.")).toBeNull();
      expect(screen.getByTestId("artifacts-panel-skeleton")).toBeTruthy();
    } finally {
      act(() => attachment.close());
      vi.useRealTimers();
    }
  });

  it("drops the opening state when the same reader gets a new attachment in the same epoch", async () => {
    const { section, sent, attachment, pages } = pendingPage();
    const replacement = Promise.withResolvers<EpicIndexReadResult>();
    let current = attachment;
    try {
      renderSection(section);
      await act(() => sent.promise);
      consumeOpening();
      expect(screen.getByText("No artifacts yet.")).toBeTruthy();
      act(() => {
        attachment.hold();
        attachment.close();
        current = pages.attach({
          authorityEpoch: "epoch-1",
          current: () => true,
          read: () => replacement.promise,
        });
      });
      expect(screen.queryByText("No artifacts yet.")).toBeNull();
      expect(screen.getByTestId("artifacts-panel-skeleton")).toBeTruthy();
    } finally {
      act(() => current.close());
    }
  });

  it("does not carry a new task's empty panel to another task while the root read is pending", async () => {
    const { section, sent, attachment } = pendingPage();
    const other = openStoreForTest({
      epicId: "existing-task",
      userId: USER_ID,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    try {
      const view = renderSection(section);
      await act(() => sent.promise);
      consumeOpening();
      expect(screen.getByText("No artifacts yet.")).toBeTruthy();
      view.rerenderState({
        handle: other,
        snapshotLoaded: false,
        snapshotFetchError: null,
        indexSession: null,
        displaySession: null,
      });
      expect(screen.getByTestId("artifacts-panel-skeleton")).toBeTruthy();
      expect(screen.queryByText("No artifacts yet.")).toBeNull();
    } finally {
      act(() => attachment.close());
      other.dispose();
    }
  });

  it.each(["read fails", "attachment loses standing"] as const)(
    "releases the first chat when the artifact page %s",
    async (outcome) => {
      useInitialChatHandoffStore.getState().resetForTests();
      useLeftPanelStore.setState({ mainCollapsedByTabId: { [TAB_ID]: false } });
      const { section, sent, reply, attachment, pages } = pendingPage();
      function FirstChat() {
        useEngagedFirstChat(TAB_ID, CHAT_ID);
        const waiting = useAwaitingArtifacts(TAB_ID, CHAT_ID, true);
        return (
          <div>{waiting ? "Chat waiting for artifacts" : "Chat released"}</div>
        );
      }
      try {
        renderSection({
          ...section,
          firstChat: <FirstChat />,
        });
        await act(() => sent.promise);
        expect(screen.getByText("Chat waiting for artifacts")).toBeTruthy();
        if (outcome === "read fails") {
          await act(async () => {
            reply.reject(new Error("Artifact page unavailable"));
            await reply.promise.catch(() => undefined);
          });
        } else {
          act(() => attachment.hold());
          expect(pages.store.getState().status).toBe("loading");
        }
        expect(screen.getByText("Chat released")).toBeTruthy();
      } finally {
        act(() => attachment.close());
      }
    },
  );

  it("renders the snapshot error banner instead of the empty copy or a skeleton when the snapshot fails", () => {
    const handle = openStoreForTest({
      epicId: EPIC_ID,
      userId: USER_ID,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    openHandle = handle;

    const view = renderSection({
      handle,
      snapshotLoaded: false,
      snapshotFetchError: {
        code: "NOT_FOUND",
        message: "Task not found",
        upgradeGuidance: null,
      },
      indexSession: null,
      displaySession: null,
    });

    expect(screen.getByTestId("snapshot-error-banner")).toBeTruthy();
    expect(screen.queryByText("No artifacts yet.")).toBeNull();
    expect(screen.queryByTestId("artifacts-panel-skeleton")).toBeNull();
    expect(view.container.querySelectorAll(SKELETON_SELECTOR)).toHaveLength(0);
  });
});
