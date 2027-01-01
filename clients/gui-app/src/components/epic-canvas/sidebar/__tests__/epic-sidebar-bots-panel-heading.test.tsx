import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import { useAuthStore } from "@/stores/auth/auth-store";
import { PoolArmClient } from "@/hooks/environment/__tests__/arm-pool-test-support";
import { publishEnvironmentArmScope } from "@/hooks/environment/use-environment-arms";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { EpicLeftPanelHost } from "@/components/epic-canvas/sidebar/epic-sidebar";
import { TaskPanelBotsTab } from "@/components/task-bots/task-panel/task-panel-bots-tab";
import { TaskRailScope } from "@/components/task-bots/task-panel/task-rail-scope";
import { useOpenTaskBots } from "@/components/task-bots/task-panel/use-task-bots";
import { TaskPanelDrawerContext } from "@/components/task-bots/task-panel/task-panel-drawer-context";
import { SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { applyRail, currentLayoutArrangement } from "@/lib/layout/rail-view";
import {
  stackRailPanels,
  unstackRailPanel,
} from "@/lib/layout/layout-arrangement";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import type { OpeningTaskChats } from "@/stores/chats/opening-transcript";
import {
  chatsAheadOf,
  type ChatRowsAhead,
} from "@/stores/epics/open-epic/chats-ahead";
import {
  mountEpicSession,
  openLoadedEpicSessionOf,
  replaceMountedEpicSession,
} from "@/lib/registries/test-support/epic-session-swap-test-support";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  chatRowAhead,
  listChatRecords,
  listedChatRecord,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

// Starting a bot goes through the app's task list and opens a draft tab; its
// own suites (`start-thread.test.ts`) hold that. Here the add button's claim is
// that it asks for a bot in this task.
const startNewBot = vi.hoisted(() => vi.fn<(taskId: string) => void>());
vi.mock(
  "@/components/task-bots/new-conversation-actions",
  async (original) => ({
    ...(await original<
      typeof import("@/components/task-bots/new-conversation-actions")
    >()),
    startNewBot,
  }),
);

// The Simulators panel's availability reads the computer's status, which the
// column's other panels do not need for these lists.
vi.mock(
  "@/components/epic-canvas/sidebar/use-simulator-panel-availability",
  () => ({
    useSimulatorPanelAvailability: () => ({
      localHostRunsSimulators: false,
      hasSimulatorRecords: false,
    }),
  }),
);

// The column asks the task's cloud list for teammates' bots; the case that
// needs one hands them over here, and every other case has none.
const sources = vi.hoisted(() => ({
  authorized: true,
  cloud: "ready",
}));
function cloudError() {
  if (sources.cloud === "computer-needed") return { code: "E_COMPUTER_NEEDED" };
  if (sources.cloud === "legacy") return { code: "E_HOST_UNSUPPORTED" };
  if (sources.cloud === "refused") return { code: "E_FORBIDDEN" };
  return null;
}
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (original) => ({
  ...(await original<typeof import("@/hooks/chats/use-cloud-chat-queries")>()),
  useCloudChatHasCloudAuthorization: () => sources.authorized,
  useCloudChatList: () => ({
    isEnabled: sources.authorized,
    isSuccess: sources.cloud === "ready",
    isError: cloudError() !== null,
    error: cloudError(),
    data: sources.cloud === "ready" ? { chats: teammateRows.value } : undefined,
  }),
}));

const teammateRows = vi.hoisted(() => ({
  value: [] as ReadonlyArray<CloudChatSummaryV13>,
}));
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Dana",
}));

const assistant = vi.hoisted(() => ({ task: false }));
vi.mock("@/hooks/epic/use-is-assistant-task", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-is-assistant-task")
  >()),
  useIsAssistantTask: (epicId: string | null) =>
    assistant.task && epicId === EPIC_ID,
}));

const EPIC_ID = "bots-heading-epic";
const HOST_ID = "bots-heading-host";
const OWNER_ID = "bots-heading-owner";

const TEAMMATE_BOT: CloudChatSummaryV13 = {
  identity: {
    taskId: EPIC_ID,
    chatId: "their-bot",
    ownerUserId: "dana-user",
  },
  ownerHostId: "dana-host",
  createdAt: 100,
  visibility: "task",
  title: "Dana's helper",
  isTitleEditedByUser: false,
  parentChatId: null,
  isArchived: false,
  runSettingsSummary: null,
  metadataUpdatedAt: 200,
  headSha256: null,
  publishedAt: null,
  throughRecordSeq: null,
  isOwnedByViewer: false,
  chatKind: "bot",
};

let queryClient: QueryClient;
let tabId = "";
let handle: OpenEpicStoreHandle;

function bot(id: string, title: string) {
  return chatProjection(id, {
    title,
    userId: OWNER_ID,
    hostId: HOST_ID,
    chatKind: "bot",
  });
}

function restartRows(titles: readonly string[]) {
  coolAllEpics();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: OWNER_ID, userName: "viewer", email: "viewer@example.com" },
      { userId: OWNER_ID, username: "viewer" },
      [],
    );
  return titles.map((title) =>
    listedChatRecord({
      chatId: title,
      title,
      parentChatId: null,
      ownerUserId: OWNER_ID,
      originHostId: HOST_ID,
      docResident: false,
    }),
  );
}

function putBots(bots: ReadonlyArray<ChatProjection>): void {
  act(() => {
    handle.store.setState({
      chats: {
        allIds: bots.map((chat) => chat.id),
        byId: Object.fromEntries(bots.map((chat) => [chat.id, chat])),
      },
    });
  });
}

function Providers(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <EpicSessionContext.Provider value={handle}>
          <EpicViewTabContext.Provider value={tabId}>
            <TabHostContext.Provider value={HOST_ID}>
              {props.children}
            </TabHostContext.Provider>
          </EpicViewTabContext.Provider>
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

type SectionPanelId = "artifacts" | "bots" | "sharing";

function mountColumn(
  panelId: SectionPanelId,
  showArtifactsRegion: boolean,
): () => void {
  if (!showArtifactsRegion) {
    useLayoutStore.getState().setRegionValues("railArtifacts", {
      shown: "hidden",
    });
  }
  useLeftPanelStore.setState({
    activePanelIdByTabId: { [tabId]: panelId },
    mainCollapsedByTabId: { [tabId]: false },
  });
  const column = () => (
    <SnapshotLoadingProvider
      value={{ snapshotLoaded: true, snapshotFetchError: null }}
    >
      <SidebarProvider>
        <TaskRailScope epicId={EPIC_ID} tabId={tabId}>
          <EpicLeftPanelHost epicId={EPIC_ID} tabId={tabId} />
        </TaskRailScope>
      </SidebarProvider>
    </SnapshotLoadingProvider>
  );
  const { rerender } = render(column(), { wrapper: Providers });
  return () => rerender(column());
}

/** The desktop column's open panel, with the others of its stack off. */
function renderColumnPanel(panelId: SectionPanelId): HTMLElement {
  mountColumn(panelId, false);
  return screen.getByTestId(`epic-left-panel-section-${panelId}`);
}

function renderArtifactsColumn(): HTMLElement {
  act(() => {
    applyRail(
      unstackRailPanel(currentLayoutArrangement(), "railArtifacts").rail,
    );
  });
  mountColumn("artifacts", true);
  return screen.getByTestId("epic-left-panel-section-artifacts");
}

/** Join two sections in one stack using the real desktop rail arrangement. */
function renderPanelStack(
  sourcePanelId: SectionPanelId,
  targetPanelId: SectionPanelId,
  activePanelId: SectionPanelId,
): void {
  act(() => {
    applyRail(
      stackRailPanels(
        currentLayoutArrangement(),
        sourcePanelId,
        targetPanelId,
        "stack",
      ).rail,
    );
  });
  mountColumn(
    activePanelId,
    sourcePanelId === "artifacts" || targetPanelId === "artifacts",
  );
}

/** `rows`, from a computer that knows of nobody else in the task. */
function sendAhead(rows: ChatRowsAhead): {
  readonly say: (word: OpeningTaskChats["word"]) => void;
} {
  const stream = createStore<OpeningTaskChats["word"]>(() => "open");
  const ahead = chatsAheadOf(rows, true, OWNER_ID);
  if (ahead === null) throw new Error("the rows are the person's own");
  act(() => {
    handle.store.getState().showChatsAhead(ahead, {
      word: stream.getState,
      subscribe: stream.subscribe,
    });
  });
  return {
    say: (word) => {
      act(() => {
        stream.setState(word, true);
      });
    },
  };
}

/** Bots and Sharing as one stack, so the Bots section can fold. */
function renderBotsSharingStack(): void {
  renderPanelStack("sharing", "bots", "bots");
}

/** The section's title with whatever the header draws right after it. */
function headerTitleRow(section: HTMLElement, title: string): string {
  return (
    within(section).getByText(title, { exact: true }).parentElement
      ?.textContent ?? ""
  );
}

/** The open task with `chats`, whether or not they are what its own list says. */
function openTask(chats: ReadonlyArray<ChatProjection>, listed: boolean): void {
  warmEpic(EPIC_ID, chats);
  const warm = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (warm === null) throw new Error(`${EPIC_ID} is not warm`);
  handle = warm;
  handleHostIds.set(handle, HOST_ID);
  handle.store.setState({
    snapshotLoaded: true,
    artifactRecordMode: WHOLE_LIST_MODE,
    chatRecordListAuthoritative: listed,
  });
}

beforeEach(() => {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: OWNER_ID, username: "viewer" },
  });
  taskPanelLayout.reset();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  openTask([bot("bot-1", "Release helper")], true);
  sources.cloud = "ready";
  sources.authorized = true;
  tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT, overrides: {} });
  startNewBot.mockReset();
  teammateRows.value = [];
});

afterEach(() => {
  assistant.task = false;
  cleanup();
  publishEnvironmentArmScope(null, "ready", false);
  coolAllEpics();
  useAuthStore.setState(useAuthStore.getInitialState());
  queryClient.clear();
  window.localStorage.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT, overrides: {} });
});

describe("the task column's Bots panel", () => {
  it("uses the pool bot list even when only a computer could answer listCloudChats", () => {
    handleHostIds.set(handle, "pool");
    sources.cloud = "computer-needed";
    handle.store.setState({
      poolChatList: { viewerUserId: OWNER_ID, chats: [TEAMMATE_BOT] },
    });
    const section = renderColumnPanel("bots");
    expect(headerTitleRow(section, "Bots")).toBe("Bots2");
    expect(within(section).getByText("Release helper")).toBeTruthy();
    expect(within(section).getByText("Dana's helper")).toBeTruthy();
    expect(within(section).queryByText("Couldn’t load all bots.")).toBeNull();
  });

  it.each(["records", "directory"])(
    "still reports a failed %s read on the pool",
    (source) => {
      handleHostIds.set(handle, "pool");
      sources.cloud = "computer-needed";
      handle.store.setState({
        poolChatList: { viewerUserId: OWNER_ID, chats: [] },
        chatRecordListFailed: source === "records",
      });
      if (source === "directory")
        publishEnvironmentArmScope(null, "failed", false);
      const section = renderColumnPanel("bots");
      expect(within(section).getByText("Release helper")).toBeTruthy();
      expect(within(section).getByText("Couldn’t load all bots.")).toBeTruthy();
      expect(headerTitleRow(section, "Bots")).toBe("Bots");
    },
  );

  it("waits for a team environment even after the own and cloud lists answered empty", () => {
    publishEnvironmentArmScope(null, "directory", false);
    putBots([]);
    const update = mountColumn("bots", false);
    const section = screen.getByTestId("epic-left-panel-section-bots");
    expect(headerTitleRow(section, "Bots")).toBe("Bots");
    teammateRows.value = [TEAMMATE_BOT];
    act(() => publishEnvironmentArmScope(null, "ready", false));
    update();
    expect(headerTitleRow(section, "Bots")).toBe("Bots1");
    expect(within(section).getByText("Dana's helper")).toBeTruthy();
  });

  it.each([false, true])(
    "keeps the three carried rows counted while the local host restarts (early rows: %s)",
    (early) => {
      const rows = restartRows(["Writer", "Reviewer", "Publisher"]);
      let current = openLoadedEpicSessionOf(EPIC_ID, HOST_ID, OWNER_ID);
      handleHostIds.set(current, HOST_ID);
      mountEpicSession(current);
      handle = current;
      if (early) sendAhead(rows.map((row) => chatRowAhead(row, {})));
      listChatRecords(current, rows);
      expect(current.store.getState().aloneInTask).toBe(early);
      const update = mountColumn("bots", false);
      const section = screen.getByTestId("epic-left-panel-section-bots");
      expect(headerTitleRow(section, "Bots")).toBe("Bots3");

      for (const host of [POOL_HOST_ID, HOST_ID]) {
        const next = openLoadedEpicSessionOf(EPIC_ID, host, OWNER_ID);
        handleHostIds.set(next, host);
        act(() => {
          replaceMountedEpicSession(current, next);
          current = next;
          handle = next;
          update();
        });
        expect(next.store.getState().chatRecordListAuthoritative).toBe(false);
        expect(next.store.getState().chats.allIds).toHaveLength(3);
        expect(
          within(section).getAllByTestId("task-panel-bot-row"),
        ).toHaveLength(3);
        expect(headerTitleRow(section, "Bots")).toBe("Bots3");
        if (host === HOST_ID) {
          // A changed list of the same length is not the one we counted.
          act(() =>
            next.store
              .getState()
              .applyChatRecords(
                [
                  ...rows.slice(0, 2),
                  { ...rows[2], chatId: "Other", title: "Other" },
                ],
                null,
              ),
          );
          expect(
            within(section).getAllByTestId("task-panel-bot-row"),
          ).toHaveLength(3);
          expect(within(section).getByText("Other")).toBeTruthy();
          expect(headerTitleRow(section, "Bots")).toBe("Bots");
        }
        act(() => {
          listChatRecords(next, host === HOST_ID ? rows.slice(0, 2) : []);
        });
        expect(headerTitleRow(section, "Bots")).toBe(
          host === HOST_ID ? "Bots2" : "Bots3",
        );
      }
    },
  );

  it.each(["a refusal", "lost access"])(
    "counts the same bots through a pool refusal and a pending return, then reports %s",
    (failure) => {
      const rows = restartRows(["Writer", "Reviewer"]);
      const local = openLoadedEpicSessionOf(EPIC_ID, HOST_ID, OWNER_ID);
      handleHostIds.set(local, HOST_ID);
      mountEpicSession(local);
      handle = local;
      listChatRecords(local, rows);
      const update = mountColumn("bots", false);
      const section = screen.getByTestId("epic-left-panel-section-bots");
      const counted = () => {
        const panel = within(section);
        expect(panel.getAllByTestId("task-panel-bot-row")).toHaveLength(2);
        expect(panel.getByText("Writer")).toBeTruthy();
        expect(panel.getByText("Reviewer")).toBeTruthy();
        expect
          .soft({
            title: headerTitleRow(section, "Bots"),
            failed: panel.queryByText("Couldn’t load all bots.") !== null,
          })
          .toEqual({ title: "Bots2", failed: false });
      };
      counted();
      act(() => local.store.setState({ hostTransportStatus: "reconnecting" }));
      counted();

      // A task cannot use listCloudChats on the pool. Its own records
      // have not answered yet, and the registry carried both local rows.
      const pool = openLoadedEpicSessionOf(EPIC_ID, POOL_HOST_ID, OWNER_ID);
      handleHostIds.set(pool, POOL_HOST_ID);
      sources.cloud = "computer-needed";
      act(() => {
        replaceMountedEpicSession(local, pool);
        handle = pool;
        update();
      });
      expect(pool.store.getState().chatRecordListAuthoritative).toBe(false);
      counted();

      const back = openLoadedEpicSessionOf(EPIC_ID, HOST_ID, OWNER_ID);
      handleHostIds.set(back, HOST_ID);
      sources.cloud = "pending";
      act(() => {
        replaceMountedEpicSession(pool, back);
        handle = back;
        update();
      });
      expect(back.store.getState().chatRecordListAuthoritative).toBe(false);
      counted();
      sources.cloud = "ready";
      act(() => {
        listChatRecords(back, rows);
        update();
      });
      counted();

      if (failure === "a refusal") sources.cloud = "refused";
      else {
        sources.authorized = false;
        act(() => back.store.setState({ accessLost: true }));
      }
      update();
      expect(headerTitleRow(section, "Bots")).toBe("Bots");
      expect(within(section).getByText("Couldn’t load all bots.")).toBeTruthy();
    },
  );

  it("keeps the answered total through a pool reconnect and a new binding", () => {
    const client = new PoolArmClient();
    const bind = () =>
      publishEnvironmentArmScope(
        {
          client,
          viewerId: OWNER_ID,
          poolHostId: "pool",
          environmentIds: ["env_team"],
          environmentIdByTeamId: new Map([["team", "env_team"]]),
          supported: new Set(["environment.chats.subscribe"]),
        },
        "ready",
        false,
      );
    bind();
    putBots([bot("one", "Release helper"), bot("two", "Reviewer")]);
    const section = renderColumnPanel("bots");
    expect(headerTitleRow(section, "Bots")).toBe("Bots");
    act(() => {
      client.armSessions[0].emit(
        { kind: "snapshot", generation: 1, hasBinaryPayload: false, chats: [] },
        null,
      );
    });
    expect(headerTitleRow(section, "Bots")).toBe("Bots2");
    act(() => client.armSessions[0].emitStatus("reconnecting"));
    expect(headerTitleRow(section, "Bots")).toBe("Bots2");
    act(() => publishEnvironmentArmScope(null, "pending", false));
    expect(within(section).getAllByTestId("task-panel-bot-row")).toHaveLength(
      2,
    );
    expect(headerTitleRow(section, "Bots")).toBe("Bots2");
    expect(within(section).queryByText("Loading bots…")).toBeNull();
    act(bind);
    expect(client.armSessions).toHaveLength(2);
    expect(headerTitleRow(section, "Bots")).toBe("Bots2");
    act(() => client.armSessions[1].forbid());
    expect(headerTitleRow(section, "Bots")).toBe("Bots2");
  });

  it.each(["pending", "refused", "unauthorized"])(
    "shows a known row without a total when the cloud list is %s",
    (state) => {
      sources.cloud = state;
      sources.authorized = state !== "unauthorized";
      const section = renderColumnPanel("bots");
      expect(headerTitleRow(section, "Bots")).toBe("Bots");
      expect(within(section).getByText("Release helper")).toBeTruthy();
      expect(within(section).queryByText("Loading bots…")).toBeNull();
    },
  );

  it("drops cached teammates and the count when the viewer loses cloud access", () => {
    teammateRows.value = [TEAMMATE_BOT];
    const update = mountColumn("bots", false);
    const section = screen.getByTestId("epic-left-panel-section-bots");
    expect(headerTitleRow(section, "Bots")).toBe("Bots2");
    sources.authorized = false;
    update();
    expect(headerTitleRow(section, "Bots")).toBe("Bots");
    expect(within(section).queryByText("Dana's helper")).toBeNull();
    sources.authorized = true;
    sources.cloud = "pending";
    update();
    expect(headerTitleRow(section, "Bots")).toBe("Bots");
    expect(within(section).queryByText("Dana's helper")).toBeNull();
    expect(within(section).getByText("Release helper")).toBeTruthy();
  });

  it("forgets the total if the viewer changes during a refresh", () => {
    teammateRows.value = [TEAMMATE_BOT];
    const update = mountColumn("bots", false);
    const section = screen.getByTestId("epic-left-panel-section-bots");
    expect(headerTitleRow(section, "Bots")).toBe("Bots2");
    sources.cloud = "pending";
    update();
    expect(headerTitleRow(section, "Bots")).toBe("Bots2");
    expect(within(section).queryByText("Dana's helper")).toBeNull();
    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId: "another", username: "another" },
      });
    });
    expect(headerTitleRow(section, "Bots")).toBe("Bots");
    expect(within(section).queryByText("Dana's helper")).toBeNull();
    sources.cloud = "ready";
    teammateRows.value = [];
    update();
    expect(headerTitleRow(section, "Bots")).toBe("Bots1");
  });

  it.each([1, 3])(
    "counts %i own bots live while team discovery starts over",
    (size) => {
      const bots = [
        bot("one", "Writer"),
        bot("two", "Reviewer"),
        bot("three", "Publisher"),
      ];
      putBots(bots.slice(0, 2));
      const section = renderColumnPanel("bots");
      expect(headerTitleRow(section, "Bots")).toBe("Bots2");
      act(() => publishEnvironmentArmScope(null, "pending", false));
      putBots(bots.slice(0, size));
      expect(within(section).getAllByTestId("task-panel-bot-row")).toHaveLength(
        size,
      );
      expect(headerTitleRow(section, "Bots")).toBe(`Bots${size}`);
    },
  );

  it("adds live own rows to the confirmed teammate count until the next answer", () => {
    teammateRows.value = [TEAMMATE_BOT];
    const update = mountColumn("bots", false);
    const section = screen.getByTestId("epic-left-panel-section-bots");
    expect(headerTitleRow(section, "Bots")).toBe("Bots2");
    sources.cloud = "pending";
    update();
    expect(within(section).queryByText("Dana's helper")).toBeNull();
    putBots([bot("one", "Writer"), bot("two", "Reviewer")]);
    expect(headerTitleRow(section, "Bots")).toBe("Bots3");
    sources.cloud = "ready";
    teammateRows.value = [];
    update();
    expect(headerTitleRow(section, "Bots")).toBe("Bots2");
  });

  it("keeps a confirmed empty total only while the task is still empty", () => {
    putBots([]);
    const update = mountColumn("bots", false);
    const section = screen.getByTestId("epic-left-panel-section-bots");
    expect(headerTitleRow(section, "Bots")).toBe("Bots0");
    sources.cloud = "pending";
    update();
    expect(headerTitleRow(section, "Bots")).toBe("Bots0");
    expect(section.querySelector("[data-slot=skeleton]")).toBeNull();
    putBots([bot("one", "Release helper")]);
    expect(headerTitleRow(section, "Bots")).toBe("Bots1");
    expect(within(section).queryByText("Loading bots…")).toBeNull();
  });

  it("accepts an explicitly unsupported cloud list", () => {
    sources.cloud = "legacy";
    putBots([]);
    expect(headerTitleRow(renderColumnPanel("bots"), "Bots")).toBe("Bots0");
  });

  it("keeps a known bot visible before the record list can be counted", () => {
    handle.store.setState({ chatRecordListAuthoritative: false });
    const section = renderColumnPanel("bots");
    expect(headerTitleRow(section, "Bots")).toBe("Bots");
    expect(within(section).getByText("Release helper")).toBeTruthy();
    act(() => {
      handle.store.setState({ chatRecordListAuthoritative: true });
    });
    expect(headerTitleRow(section, "Bots")).toBe("Bots1");
  });

  it("names the list once: the header holds the count and the add button, and the body draws no heading", () => {
    const section = renderColumnPanel("bots");

    expect(headerTitleRow(section, "Bots")).toBe("Bots1");
    expect(within(section).getAllByText("Bots", { exact: true })).toHaveLength(
      1,
    );
    expect(section.querySelector('[data-row-key="heading:bots"]')).toBeNull();
    expect(
      within(section).getAllByRole("button", { name: "Add a bot" }),
    ).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Add a bot" })).toHaveLength(
      1,
    );
    expect(within(section).getByText("Release helper")).toBeTruthy();
  });

  it("keeps the column count and one heading while a large Bots list virtualizes its rows", () => {
    const bots = Array.from({ length: 180 }, (_, index) =>
      bot(`bot-${String(index).padStart(3, "0")}`, `Helper ${String(index)}`),
    );
    putBots(bots);
    taskPanelLayout.setViewport(240);
    const section = renderColumnPanel("bots");

    expect(headerTitleRow(section, "Bots")).toBe("Bots180");
    expect(within(section).getAllByText("Bots", { exact: true })).toHaveLength(
      1,
    );
    expect(section.querySelector('[data-row-key="heading:bots"]')).toBeNull();
    expect(screen.getAllByRole("button", { name: "Add a bot" })).toHaveLength(
      1,
    );
    expect(
      within(section).getAllByTestId("task-panel-bot-row").length,
    ).toBeLessThan(bots.length);
  });

  it("counts a teammate's bot with the task's own, and lists its row in the section", () => {
    teammateRows.value = [TEAMMATE_BOT];
    const section = renderColumnPanel("bots");

    expect(headerTitleRow(section, "Bots")).toBe("Bots2");
    expect(within(section).getAllByText("Bots", { exact: true })).toHaveLength(
      1,
    );
    const theirs = within(section).getByTestId("task-panel-teammate-bot-row");
    expect(within(theirs).getByText("Dana's helper")).toBeTruthy();
    expect(
      within(section)
        .getByText("Bots", { exact: true })
        .compareDocumentPosition(theirs) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("does not turn a missing teammate hit into a confirmed empty search", async () => {
    const user = userEvent.setup();
    teammateRows.value = [TEAMMATE_BOT];
    const update = mountColumn("bots", false);
    const panel = within(screen.getByTestId("epic-left-panel-section-bots"));
    await user.type(
      screen.getByPlaceholderText("Search bots and messages…"),
      "Dana",
    );
    expect(
      await panel.findByTestId("task-panel-bots-search-result"),
    ).toBeTruthy();
    sources.cloud = "pending";
    update();
    expect(panel.queryByTestId("task-panel-bots-search-result")).toBeNull();
    expect(panel.queryByTestId("task-panel-bots-search-empty")).toBeNull();
    expect(panel.getByText("Loading")).toBeTruthy();
    sources.cloud = "ready";
    update();
    expect(
      await panel.findByTestId("task-panel-bots-search-result"),
    ).toBeTruthy();
  });

  it.each(["query", "archive filter", "viewer"])(
    "keeps no matches only until the %s changes during refresh",
    async (change) => {
      const user = userEvent.setup();
      const update = mountColumn("bots", false);
      const panel = within(screen.getByTestId("epic-left-panel-section-bots"));
      const field = screen.getByPlaceholderText("Search bots and messages…");
      await user.type(field, "zzz");
      expect(
        await panel.findByTestId("task-panel-bots-search-empty"),
      ).toBeTruthy();
      sources.cloud = "pending";
      update();
      expect(panel.getByTestId("task-panel-bots-search-empty")).toBeTruthy();
      if (change === "query") await user.type(field, "x");
      else if (change === "viewer")
        act(() => {
          useAuthStore.setState({
            contextMetadata: { userId: "another", username: "another" },
          });
        });
      else
        act(() =>
          useLeftPanelStore
            .getState()
            .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.All),
        );
      expect(panel.queryByTestId("task-panel-bots-search-empty")).toBeNull();
      expect(panel.getByText("Loading")).toBeTruthy();
    },
  );

  it("draws no count and no add button while search results stand in for the list, and both return when the search is cleared", async () => {
    const user = userEvent.setup();
    putBots([bot("bot-1", "Release helper"), bot("bot-2", "Second helper")]);
    const section = renderColumnPanel("bots");
    const field = screen.getByPlaceholderText("Search bots and messages…");

    await user.type(field, "Release");
    expect(await within(section).findByText("Results")).toBeTruthy();
    expect(headerTitleRow(section, "Bots")).toBe("Bots");
    expect(screen.queryByRole("button", { name: "Add a bot" })).toBeNull();

    await user.clear(field);
    await user.type(field, "zzz-no-such-bot");
    expect(
      await within(section).findByTestId("task-panel-bots-search-empty"),
    ).toBeTruthy();
    expect(headerTitleRow(section, "Bots")).toBe("Bots");
    expect(screen.queryByRole("button", { name: "Add a bot" })).toBeNull();

    await user.clear(field);
    expect(headerTitleRow(section, "Bots")).toBe("Bots2");
    expect(screen.getAllByRole("button", { name: "Add a bot" })).toHaveLength(
      1,
    );
  });

  it("follows the task's bots", () => {
    const section = renderColumnPanel("bots");

    putBots([bot("bot-1", "Release helper"), bot("bot-2", "Second helper")]);

    expect(headerTitleRow(section, "Bots")).toBe("Bots2");
  });

  it("asks for a bot in this task when the header's add button is pressed", () => {
    renderColumnPanel("bots");

    fireEvent.click(screen.getByRole("button", { name: "Add a bot" }));

    expect(startNewBot).toHaveBeenCalledExactlyOnceWith(EPIC_ID);
  });

  it("draws no count until the task's records have loaded, even for a teammate's bot already listed", () => {
    teammateRows.value = [TEAMMATE_BOT];
    putBots([]);
    handle.store.setState({ snapshotLoaded: false, artifactRecordMode: null });
    const section = renderColumnPanel("bots");
    expect(headerTitleRow(section, "Bots")).toBe("Bots");

    putBots([bot("bot-1", "Release helper")]);
    act(() => {
      handle.store.setState({
        snapshotLoaded: true,
        artifactRecordMode: WHOLE_LIST_MODE,
      });
    });

    expect(headerTitleRow(section, "Bots")).toBe("Bots2");
  });
});

describe("the bots that came ahead of the task's own list", () => {
  const twoBots = ["Release helper", "Second helper"].map((title, at) =>
    chatRowAhead(
      listedChatRecord({
        chatId: `bot-${at + 1}`,
        title,
        parentChatId: null,
        ownerUserId: OWNER_ID,
        originHostId: HOST_ID,
        docResident: false,
      }),
      {},
    ),
  );

  /** The task's own list, saying the same. */
  function answerList(): void {
    act(() => {
      handle.store.setState((state) => ({
        chats: (state.chatsAhead?.at(0)?.read(state) ?? state).chats,
      }));
      handle.store.getState().markChatRecordListAuthoritative();
    });
  }

  beforeEach(() => {
    coolAllEpics();
    openTask([], false);
    sources.cloud = "pending";
    publishEnvironmentArmScope(null, "directory", false);
  });

  it("come with their count, which stays while the cloud is asked for a team's", () => {
    const update = mountColumn("bots", false);
    const section = screen.getByTestId("epic-left-panel-section-bots");
    expect(headerTitleRow(section, "Bots")).toBe("Bots");

    sendAhead(twoBots);
    expect(headerTitleRow(section, "Bots")).toBe("Bots2");
    expect(within(section).getAllByTestId("task-panel-bot-row")).toHaveLength(
      2,
    );
    expect(within(section).queryByText("Loading bots…")).toBeNull();
    const drawn = section.innerHTML;

    answerList();
    expect(section.innerHTML).toBe(drawn);

    sources.cloud = "ready";
    act(() => publishEnvironmentArmScope(null, "ready", false));
    update();
    expect(section.innerHTML).toBe(drawn);
  });

  it.each(["cloud", "directory"])(
    "does not warn about a failed %s lookup while the host confirms all three bots",
    (source) => {
      const rows = restartRows(["Writer", "Reviewer", "Publisher"]);
      const current = openLoadedEpicSessionOf(EPIC_ID, HOST_ID, OWNER_ID);
      handleHostIds.set(current, HOST_ID);
      mountEpicSession(current);
      handle = current;
      const { say } = sendAhead(rows.map((row) => chatRowAhead(row, {})));
      listChatRecords(current, rows);
      const update = mountColumn("bots", false);
      const section = screen.getByTestId("epic-left-panel-section-bots");
      const panel = within(section);

      sources.cloud = source === "cloud" ? "refused" : "ready";
      act(() =>
        publishEnvironmentArmScope(
          null,
          source === "directory" ? "failed" : "ready",
          false,
        ),
      );
      update();

      expect(handle.store.getState().aloneInTask).toBe(true);
      expect(headerTitleRow(section, "Bots")).toBe("Bots3");
      expect(panel.getAllByTestId("task-panel-bot-row")).toHaveLength(3);
      expect(panel.queryByText("Couldn’t load all bots.")).toBeNull();

      // The rows have not changed, but another computer may now have bots.
      say("frozen");
      expect(headerTitleRow(section, "Bots")).toBe("Bots");
      expect(panel.getAllByTestId("task-panel-bot-row")).toHaveLength(3);
      expect(panel.getByText("Couldn’t load all bots.")).toBeTruthy();
    },
  );

  it("have no count of their own once somebody else may have a part in the task", () => {
    mountColumn("bots", false);
    const section = screen.getByTestId("epic-left-panel-section-bots");
    const { say } = sendAhead(twoBots);
    answerList();

    say("frozen");

    expect(within(section).queryByText("Loading bots…")).toBeNull();
    expect(headerTitleRow(section, "Bots")).toBe("Bots");
    expect(within(section).getAllByTestId("task-panel-bot-row")).toHaveLength(
      2,
    );
  });

  it("are not what a search finds nothing in", async () => {
    const user = userEvent.setup();
    mountColumn("bots", false);
    const section = screen.getByTestId("epic-left-panel-section-bots");
    sendAhead(twoBots);

    await user.type(
      screen.getByPlaceholderText("Search bots and messages…"),
      "zzz-no-such-bot",
    );
    expect(await within(section).findByText("Loading")).toBeTruthy();
    expect(within(section).queryByText("Loading bots…")).toBeNull();
    expect(screen.queryByTestId("task-panel-bots-search-empty")).toBeNull();

    sources.cloud = "ready";
    act(() => publishEnvironmentArmScope(null, "ready", false));
    answerList();
    expect(
      await within(section).findByTestId("task-panel-bots-search-empty"),
    ).toBeTruthy();
  });

  describe.each<[string, ChatRowsAhead]>([
    ["with no chat at all", []],
    [
      "with archived ones only",
      twoBots.map((row) => ({ ...row, archived: true, archivedAt: 1 })),
    ],
  ])("%s", (_name, rows) => {
    it("say nothing of a number, which is for the list to name", () => {
      const update = mountColumn("bots", false);
      const section = screen.getByTestId("epic-left-panel-section-bots");
      sendAhead(rows);
      sources.cloud = "ready";
      act(() => publishEnvironmentArmScope(null, "ready", false));
      update();
      expect(headerTitleRow(section, "Bots")).toBe("Bots");

      answerList();
      update();
      expect(headerTitleRow(section, "Bots")).toBe("Bots0");
    });

    it("let the panel say that a team's bots could not be asked for", () => {
      const update = mountColumn("bots", false);
      const section = screen.getByTestId("epic-left-panel-section-bots");
      sendAhead(rows);
      sources.cloud = "refused";
      act(() => publishEnvironmentArmScope(null, "ready", false));
      update();

      expect(headerTitleRow(section, "Bots")).toBe("Bots");
      expect(within(section).getByText("Couldn’t load all bots.")).toBeTruthy();
    });
  });

  it("go with their count when the computer takes them back", () => {
    mountColumn("bots", false);
    const section = screen.getByTestId("epic-left-panel-section-bots");
    const { say } = sendAhead(twoBots);

    say("ended");

    expect(headerTitleRow(section, "Bots")).toBe("Bots");
    expect(within(section).queryAllByTestId("task-panel-bot-row")).toEqual([]);
  });

  it.each(["open", "frozen"] as const)(
    "go in one step for every chat that brought them, one of them still %s",
    (word) => {
      const update = mountColumn("bots", false);
      const section = screen.getByTestId("epic-left-panel-section-bots");
      const { say } = sendAhead(twoBots);
      const other = sendAhead(twoBots.slice(0, 1));
      other.say(word);

      say("ended");
      expect(headerTitleRow(section, "Bots")).toBe("Bots");
      expect(within(section).queryAllByTestId("task-panel-bot-row")).toEqual(
        [],
      );
      sendAhead([...twoBots]);
      expect(within(section).queryAllByTestId("task-panel-bot-row")).toEqual(
        [],
      );

      putBots([bot("bot-1", "Release helper"), bot("bot-2", "Second helper")]);
      act(() => handle.store.getState().markChatRecordListAuthoritative());
      sources.cloud = "ready";
      act(() => publishEnvironmentArmScope(null, "ready", false));
      update();
      expect(headerTitleRow(section, "Bots")).toBe("Bots2");
      expect(within(section).getAllByTestId("task-panel-bot-row")).toHaveLength(
        2,
      );
    },
  );

  it("go in one step with what is said of the task's artifacts, and both are back with the list", () => {
    renderPanelStack("artifacts", "bots", "bots");
    const bots = screen.getByTestId("epic-left-panel-section-bots");
    const artifacts = () =>
      screen.getByTestId("epic-left-panel-section-artifacts").textContent;
    const { say } = sendAhead(twoBots);
    expect(within(bots).getAllByTestId("task-panel-bot-row")).toHaveLength(2);
    expect(artifacts()).toContain("No artifacts yet.");

    say("ended");
    expect(within(bots).queryAllByTestId("task-panel-bot-row")).toEqual([]);
    expect(artifacts()).not.toContain("No artifacts yet.");

    sources.cloud = "ready";
    act(() => publishEnvironmentArmScope(null, "ready", false));
    answerList();
    expect(artifacts()).toContain("No artifacts yet.");
  });
});

describe("which sections of the task column fold", () => {
  it("folds and unfolds Bots when it is the only section", () => {
    const section = renderColumnPanel("bots");

    fireEvent.click(
      within(section).getByRole("button", { name: "Collapse Bots" }),
    );

    expect(
      useLeftPanelStore.getState().panelSectionCollapsedByPanelId.bots,
    ).toBe(true);
    expect(within(section).queryByTestId("task-panel-bot-row")).toBeNull();
    expect(
      within(section).getByRole("button", { name: "Expand Bots" }),
    ).toBeTruthy();

    fireEvent.click(
      within(section).getByRole("button", { name: "Expand Bots" }),
    );

    expect(
      useLeftPanelStore.getState().panelSectionCollapsedByPanelId.bots,
    ).not.toBe(true);
    expect(within(section).getByText("Release helper")).toBeTruthy();
  });

  it("opens Bots when its saved fold is mounted alone", () => {
    useLeftPanelStore.setState({
      panelSectionCollapsedByPanelId: { bots: true },
    });
    const section = renderColumnPanel("bots");

    expect(
      within(section).getByRole("button", { name: "Expand Bots" }),
    ).toBeTruthy();
    expect(within(section).queryByText("Release helper")).toBeNull();

    fireEvent.click(
      within(section).getByRole("button", { name: "Expand Bots" }),
    );

    expect(within(section).getByText("Release helper")).toBeTruthy();
    expect(
      useLeftPanelStore.getState().panelSectionCollapsedByPanelId.bots,
    ).not.toBe(true);
  });

  it("keeps both stacked headers and lets Bots and Artifacts fold and open independently", () => {
    useLeftPanelStore.setState({
      panelSectionCollapsedByPanelId: { artifacts: true },
    });
    renderPanelStack("artifacts", "bots", "bots");
    const bots = screen.getByTestId("epic-left-panel-section-bots");
    const artifacts = screen.getByTestId("epic-left-panel-section-artifacts");
    expect(
      within(bots).getByRole("button", { name: "Collapse Bots" }),
    ).toBeTruthy();
    expect(
      within(artifacts).getByRole("button", { name: "Expand Artifacts" }),
    ).toBeTruthy();

    fireEvent.click(
      within(bots).getByRole("button", { name: "Collapse Bots" }),
    );
    expect(
      within(screen.getByTestId("epic-left-panel-section-bots")).getByRole(
        "button",
        { name: "Expand Bots" },
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId("epic-left-panel-section-artifacts")).getByRole(
        "button",
        { name: "Expand Artifacts" },
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Expand Artifacts" }));
    fireEvent.click(screen.getByRole("button", { name: "Expand Bots" }));

    expect(
      within(screen.getByTestId("epic-left-panel-section-bots")).getByText(
        "Release helper",
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId("epic-left-panel-section-artifacts")).getByText(
        "No artifacts yet.",
      ),
    ).toBeTruthy();
  });

  it("folds and opens Artifacts when it is alone, including a saved fold", () => {
    useLeftPanelStore.setState({
      panelSectionCollapsedByPanelId: { artifacts: true },
    });
    const section = renderArtifactsColumn();

    expect(
      within(section).getByRole("button", { name: "Expand Artifacts" }),
    ).toBeTruthy();
    expect(within(section).queryByText("No artifacts yet.")).toBeNull();

    fireEvent.click(
      within(section).getByRole("button", { name: "Expand Artifacts" }),
    );
    expect(within(section).getByText("No artifacts yet.")).toBeTruthy();
    fireEvent.click(
      within(section).getByRole("button", { name: "Collapse Artifacts" }),
    );
    expect(within(section).queryByText("No artifacts yet.")).toBeNull();
    expect(
      within(section).getByRole("button", { name: "Expand Artifacts" }),
    ).toBeTruthy();
  });

  it("keeps Artifacts' chevron when Bots is folded and lets both sections fold", () => {
    useLeftPanelStore.setState({
      panelSectionCollapsedByPanelId: { bots: true },
    });
    renderPanelStack("artifacts", "bots", "bots");
    let artifacts = screen.getByTestId("epic-left-panel-section-artifacts");
    expect(within(artifacts).getByText("No artifacts yet.")).toBeTruthy();
    expect(
      within(artifacts).getByRole("button", { name: "Collapse Artifacts" }),
    ).toBeTruthy();

    fireEvent.click(
      within(artifacts).getByRole("button", { name: "Collapse Artifacts" }),
    );
    artifacts = screen.getByTestId("epic-left-panel-section-artifacts");
    expect(within(artifacts).queryByText("No artifacts yet.")).toBeNull();
    expect(
      within(artifacts).getByRole("button", { name: "Expand Artifacts" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("split-resize-handle")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Expand Artifacts" }));
    expect(
      screen.getByTestId("epic-left-panel-section-artifacts").textContent,
    ).toContain("No artifacts yet.");
  });

  it("keeps all saved folds in a stack and lets each section open by its own arrow", () => {
    useLeftPanelStore.setState({
      panelSectionCollapsedByPanelId: { artifacts: true, sharing: true },
    });
    act(() => {
      applyRail(
        unstackRailPanel(currentLayoutArrangement(), "railArtifacts").rail,
      );
    });
    renderPanelStack("sharing", "artifacts", "artifacts");
    const sections = screen.getAllByTestId(/^epic-left-panel-section-/);
    expect(sections).toHaveLength(2);
    expect(
      within(sections[0]).getByRole("button", { name: "Expand Artifacts" }),
    ).toBeTruthy();
    expect(within(sections[0]).queryByText("No artifacts yet.")).toBeNull();
    expect(
      within(sections[1]).getByRole("button", { name: "Expand Sharing" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("split-resize-handle")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Expand Artifacts" }));
    expect(
      screen.getByTestId("epic-left-panel-section-artifacts").textContent,
    ).toContain("No artifacts yet.");
    fireEvent.click(screen.getByRole("button", { name: "Expand Sharing" }));
    expect(
      screen.getByRole("button", { name: "Collapse Sharing" }),
    ).toBeTruthy();
  });
});

describe("a folded section in the task column", () => {
  // Folding reparents the section, so each check reads the live page.
  it("keeps its count and drops its add button from the tab order until it is expanded", () => {
    renderBotsSharingStack();

    fireEvent.click(screen.getByRole("button", { name: "Collapse Bots" }));
    expect(
      screen.getByRole("button", { name: "Bots 1", expanded: false }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a bot" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Expand Bots" }));
    expect(screen.getAllByRole("button", { name: "Add a bot" })).toHaveLength(
      1,
    );
  });

  it("keeps the Bots menu beside its title and filter while folded", () => {
    renderBotsSharingStack();
    fireEvent.click(screen.getByRole("button", { name: "Collapse Bots" }));
    const section = screen.getByTestId("epic-left-panel-section-bots");
    expect(
      within(section).getByRole("button", { name: "Expand Bots" }),
    ).toBeTruthy();
    expect(
      within(section).getByRole("button", { name: "Bots 1" }),
    ).toBeTruthy();
    expect(within(section).getByTestId("task-panel-bots-filter")).toBeTruthy();
    expect(within(section).getByTestId("task-panel-bots-more")).toBeTruthy();
    expect(
      within(section).queryByRole("button", { name: "Add a bot" }),
    ).toBeNull();
    expect(within(section).getAllByRole("button")).toHaveLength(4);
  });

  it("opens the header menu with both views and no Collapse all while workers are hidden", async () => {
    renderBotsSharingStack();
    await userEvent.setup().click(screen.getByTestId("task-panel-bots-more"));

    expect(
      screen.getByRole("menuitem", { name: "Workers in 3D" }),
    ).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Office" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Collapse all" })).toBeNull();
  });
});

describe("upgrading a saved tab from the retired Threads panel", () => {
  const LAYOUT_KEY = persistKey(STORE_KEYS.layout);
  const LEFT_PANEL_KEY = persistKey(STORE_KEYS.leftPanel);

  function renderLiveSidebar(): void {
    render(
      <SnapshotLoadingProvider
        value={{ snapshotLoaded: true, snapshotFetchError: null }}
      >
        <SidebarProvider>
          <TaskRailScope epicId={EPIC_ID} tabId={tabId}>
            <EpicLeftPanelHost epicId={EPIC_ID} tabId={tabId} />
          </TaskRailScope>
        </SidebarProvider>
      </SnapshotLoadingProvider>,
      { wrapper: Providers },
    );
  }

  async function seedAndRehydrate(activePanel: string): Promise<void> {
    window.localStorage.setItem(
      LAYOUT_KEY,
      JSON.stringify({
        state: DEFAULT_LAYOUT_SNAPSHOT,
        version: 11,
      }),
    );
    window.localStorage.setItem(
      LEFT_PANEL_KEY,
      JSON.stringify({
        state: {
          activePanelIdByTabId: { [tabId]: activePanel },
          mainCollapsedByTabId: { "other-tab": true },
          panelSectionCollapsedByPanelId: { bots: true, sharing: true },
          panelSectionWeightsByPanelId: { bots: 40, artifacts: 60 },
        },
        version: 4,
      }),
    );
    await useLayoutStore.persist.rehydrate();
    await useLeftPanelStore.persist.rehydrate();
  }

  it("unfolds Bots and renders its bot rows when a saved tab had Threads open, keeping other folds, weights and column collapse", async () => {
    await seedAndRehydrate("threads");

    const state = useLeftPanelStore.getState();
    expect(state.activePanelIdByTabId[tabId]).toBe("bots");
    expect(state.panelSectionCollapsedByPanelId.bots).not.toBe(true);
    expect(state.panelSectionCollapsedByPanelId.sharing).toBe(true);
    expect(state.panelSectionWeightsByPanelId).toEqual({
      bots: 40,
      artifacts: 60,
    });
    expect(state.mainCollapsedByTabId["other-tab"]).toBe(true);

    renderLiveSidebar();

    const botsSection = screen.getByTestId("epic-left-panel-section-bots");
    expect(
      within(botsSection).getByRole("button", { name: "Collapse Bots" }),
    ).toBeTruthy();
    expect(
      within(botsSection).getAllByTestId("task-panel-bot-row"),
    ).toHaveLength(1);
    expect(within(botsSection).getByText("Release helper")).toBeTruthy();
    const artifactsSection = screen.getByTestId(
      "epic-left-panel-section-artifacts",
    );
    expect(
      within(artifactsSection).getByRole("button", {
        name: "Collapse Artifacts",
      }),
    ).toBeTruthy();
  });

  it("keeps Bots folded when the saved tab had Artifacts open", async () => {
    await seedAndRehydrate("artifacts");

    expect(
      useLeftPanelStore.getState().panelSectionCollapsedByPanelId.bots,
    ).toBe(true);

    renderLiveSidebar();

    const botsSection = screen.getByTestId("epic-left-panel-section-bots");
    expect(
      within(botsSection).getByRole("button", { name: "Expand Bots" }),
    ).toBeTruthy();
    expect(within(botsSection).queryAllByTestId("task-panel-bot-row")).toEqual(
      [],
    );
  });
});

describe("the phone drawer's lists", () => {
  function Lists(props: { readonly closeDrawer: () => void }): ReactNode {
    const bots = useOpenTaskBots(EPIC_ID);
    return (
      <TaskPanelDrawerContext.Provider value={props.closeDrawer}>
        <TaskPanelBotsTab
          epicId={EPIC_ID}
          tabId={tabId}
          sessionHostId={HOST_ID}
          bots={bots}
          frontBotId={null}
        />
      </TaskPanelDrawerContext.Provider>
    );
  }

  it("keeps the list's own heading, with its count and add button", () => {
    taskPanelLayout.setViewport(240);
    render(<Lists closeDrawer={() => undefined} />, { wrapper: Providers });

    const botsHeading = screen.getByText("Bots", { exact: true });
    expect(botsHeading.parentElement?.textContent).toContain("1");
    expect(screen.getAllByRole("button", { name: "Add a bot" })).toHaveLength(
      1,
    );
  });

  it("has no add button in the assistant task", () => {
    assistant.task = true;
    taskPanelLayout.setViewport(240);
    render(<Lists closeDrawer={() => undefined} />, { wrapper: Providers });

    expect(screen.getByText("Release helper")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a bot" })).toBeNull();
  });

  it("closes the phone drawer after Add, whatever bots the virtualized list already holds", () => {
    const bots = Array.from({ length: 180 }, (_, index) =>
      bot(`bot-${index}`, `Bot ${index}`),
    );
    putBots(bots);
    taskPanelLayout.setViewport(240);
    const closeDrawer = vi.fn();
    render(<Lists closeDrawer={closeDrawer} />, { wrapper: Providers });

    expect(screen.getAllByTestId("task-panel-bot-row").length).toBeLessThan(
      bots.length,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add a bot" }));

    expect(startNewBot).toHaveBeenCalledExactlyOnceWith(EPIC_ID);
    expect(closeDrawer).toHaveBeenCalledOnce();
  });
});
