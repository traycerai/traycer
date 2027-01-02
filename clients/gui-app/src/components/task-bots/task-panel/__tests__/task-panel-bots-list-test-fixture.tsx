import { TaskAttentionScope } from "../task-attention-scope";
/* oxlint-disable react/only-export-components -- Test harness exports helpers alongside its JSX fixtures. */
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { RunnerHostContext } from "@/providers/runner-host-context";
import {
  Suspense,
  use,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DndContext } from "@dnd-kit/core";
import {
  act,
  cleanup,
  render,
  screen,
  type RenderResult,
} from "@testing-library/react";
import { vi } from "vitest";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { HostNotificationEntryV23 } from "@traycer/protocol/host/notifications/contracts";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { setCloudChats } from "@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks";
import {
  createNotificationIndicatorsStore,
  NotificationIndicatorsContext,
} from "@/components/notifications/notification-indicator-context";
import { ChatsAheadScope } from "@/components/epic-canvas/chats-ahead-scope";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TooltipsSuppressedProvider } from "@/components/ui/tooltip-wrapper";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import type { MobileTileOpenTarget } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { __resetWorkerPagesForTests } from "@/stores/task-bots/worker-pages";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import {
  chatsAheadOf,
  type ChatRowsAhead,
} from "@/stores/epics/open-epic/chats-ahead";
import { projectTreeSlice } from "@/stores/epics/open-epic/projection-helpers";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  chatRowAhead,
  listedChatRecord,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { openSentDraft } from "@/stores/epics/initial-chat-handoff-store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import {
  __resetHostNotificationsStoreForTests,
  useHostNotificationsStore,
} from "@/stores/notifications/host-notifications-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { BotSettingsDialogMount } from "../../bot-settings-dialog";
import { closeBotSettings } from "../../bot-settings-dialog-store";
import { TaskPanelDrawerContext } from "../task-panel-drawer-context";
import {
  TeammateTaskBotsContext,
  TeammateThreadsOfOwnBotsContext,
  type ThreadsOfOwnBots,
} from "../use-teammate-task-bots";
import type { TeammateTaskBot } from "../teammate-task-chats";
import { useFrontBotChatId, useOpenTaskBots } from "../use-task-bots";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import { TaskPanelScrollerContext } from "../task-rail-context";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";

export const EPIC_ID = "task-bots-list";
export const HOST = mockLocalHostEntry.hostId;
export const OWNER = "owner-user";
export const PERSIST_KEY = "traycer-gui-app:left-panel";

export const TEAM_ID = "team-bot";
/** A teammate's bot as the cloud lists it. */
export const TEAMMATE: CloudChatSummaryV13 = {
  identity: { taskId: EPIC_ID, chatId: TEAM_ID, ownerUserId: "teammate" },
  ownerHostId: "teammate-host",
  createdAt: 2,
  visibility: "task",
  title: "Teammate bot",
  isTitleEditedByUser: false,
  parentChatId: null,
  isArchived: false,
  runSettingsSummary: null,
  metadataUpdatedAt: 2,
  headSha256: null,
  publishedAt: null,
  throughRecordSeq: null,
  isOwnedByViewer: false,
  chatKind: "bot",
};

export function bot(id: string, updatedAt: number): ChatProjection {
  return chatProjection(id, {
    title: `Bot ${id}`,
    userId: OWNER,
    hostId: HOST,
    chatKind: "bot",
    updatedAt,
    createdAt: 1,
  });
}

export function worker(id: string, parentId: string | null, updatedAt: number) {
  return chatProjection(id, {
    title: `Worker ${id}`,
    userId: OWNER,
    hostId: HOST,
    chatKind: "agent",
    parentId,
    updatedAt,
    createdAt: 1,
  });
}

export function thread(
  id: string,
  parentId: string | null,
  updatedAt: number,
): ChatProjection {
  return chatProjection(id, {
    title: `Thread ${id}`,
    userId: OWNER,
    hostId: HOST,
    chatKind: "thread",
    threadOf: parentId ?? "bot-gone",
    parentId,
    updatedAt,
    createdAt: 1,
  });
}

export function archived<T extends { readonly id: string }>(chat: T): T {
  return { ...chat, archivedAt: 5 };
}

function approvalOf(chatId: string): HostNotificationEntryV23 {
  return {
    id: `approval-${chatId}`,
    updatedAt: 10,
    readAt: null,
    kind: "approval.requested",
    sourceRef: `approval-${chatId}`,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    epicId: EPIC_ID,
    chatId,
    payload: {
      kind: "approval",
      epicId: EPIC_ID,
      chatId,
      chatTitle: "Thread",
      taskTitle: "Task",
      approvalId: `approval-${chatId}`,
    },
  };
}

export function askApprovalOf(chatIds: readonly string[]): void {
  useHostNotificationsStore.getState().applySnapshot({
    attention: { entries: [], nextCursor: null },
    recent: { entries: chatIds.map(approvalOf), nextCursor: null },
    summary: { unreadCount: chatIds.length, attentionCount: 0 },
  });
}

export interface BotsListState {
  tabId: string;
  panelCopies: number;
  inDrawer: boolean;
  unreadFailures: ReadonlySet<string>;
  unreadReplies: ReadonlySet<string>;
  /** Unread replies their bot marked as not worth reading. */
  skippableReplies: ReadonlySet<string>;
  closeDrawer: () => void;
  teammates: ReadonlyArray<TeammateTaskBot>;
  threadsOfOwnBots: ThreadsOfOwnBots;
  /** What the task's records say about who started a chat, by chat id. */
  starters: Readonly<Record<string, string>>;
  /** Origins supplied at the tab boundary, where the record has no field yet. */
  origins: Readonly<Record<string, string>>;
  /** What the rows reach the bots' connector settings through; null: nothing. */
  connectors: BotConnectorSettingsClient | null;
  permissionRole: "editor" | null;
  tooltipsSuppressed: boolean;
  mobileTileTarget: MobileTileOpenTarget | null;
  /** Gives the list a host runtime, which a dialog opened from a row reads. */
  hostRuntime: boolean;
  /** The shell the panel runs in; null: none is provided. */
  runnerHost: IRunnerHost | null;
}

export const botsListState: BotsListState = {
  tabId: "",
  panelCopies: 1,
  inDrawer: false,
  unreadFailures: new Set(),
  unreadReplies: new Set(),
  skippableReplies: new Set(),
  closeDrawer: vi.fn<() => void>(),
  teammates: [],
  threadsOfOwnBots: new Map(),
  starters: {},
  origins: {},
  connectors: null,
  permissionRole: "editor",
  tooltipsSuppressed: true,
  mobileTileTarget: null,
  hostRuntime: false,
  runnerHost: null,
};

function indicators() {
  const chats = Object.fromEntries(
    [
      ...new Set([
        ...botsListState.unreadFailures,
        ...botsListState.unreadReplies,
        ...botsListState.skippableReplies,
      ]),
    ].map((id) => [
      id,
      {
        pendingApproval: false,
        pendingInterview: false,
        pendingFork: false,
        unreadFailure: botsListState.unreadFailures.has(id),
        unreadDone:
          botsListState.unreadReplies.has(id) ||
          botsListState.skippableReplies.has(id),
        unreadCount: botsListState.unreadFailures.has(id) ? 1 : 0,
        unreadWorthReading: botsListState.unreadReplies.has(id),
      },
    ]),
  );
  const answer = { epics: {}, chats };
  return { ...answer, byOriginHostId: { [HOST]: answer } };
}

function Panel(props: { readonly state: PanelState }): ReactNode {
  const session = use(EpicSessionContext);
  const bots = useOpenTaskBots(EPIC_ID);
  const displayBots = useMemo(
    () =>
      Object.keys(botsListState.origins).length === 0
        ? bots
        : bots.map((bot) => ({
            ...bot,
            threads: bot.threads.map((thread) => ({
              ...thread,
              chat: {
                ...thread.chat,
                originThreadId: botsListState.origins[thread.chat.id] ?? null,
              },
            })),
          })),
    [bots],
  );
  const frontBotId = useFrontBotChatId(botsListState.tabId);
  return (
    <TeammateTaskBotsContext value={botsListState.teammates}>
      <TeammateThreadsOfOwnBotsContext value={botsListState.threadsOfOwnBots}>
        <TaskPanelDrawerContext
          value={botsListState.inDrawer ? botsListState.closeDrawer : null}
        >
          <TaskAttentionScope epicId={EPIC_ID} tabId={botsListState.tabId}>
            <EpicSessionContext
              value={props.state === "without-session" ? null : session}
            >
              {Array.from({ length: botsListState.panelCopies }, (_, index) => (
                <TaskPanelBotsTab
                  key={index}
                  epicId={EPIC_ID}
                  tabId={botsListState.tabId}
                  sessionHostId={HOST}
                  bots={displayBots}
                  frontBotId={frontBotId}
                />
              ))}
            </EpicSessionContext>
          </TaskAttentionScope>
        </TaskPanelDrawerContext>
      </TeammateThreadsOfOwnBotsContext>
    </TeammateTaskBotsContext>
  );
}

function Scroller(props: { readonly children: ReactNode }): ReactNode {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={setScroller}>
      <TaskPanelScrollerContext value={scroller}>
        {props.children}
      </TaskPanelScrollerContext>
    </div>
  );
}

type PanelState = "without-session" | "visible" | "suspended" | "unmounted";

export interface MountedPanel {
  readonly view: RenderResult;
  readonly queryClient: QueryClient;
  readonly panelTree: (state: PanelState) => ReactElement;
}

const SUSPENDED = new Promise<never>(() => {});

function SuspendPanel(props: { readonly active: boolean }): null {
  if (props.active) use(SUSPENDED);
  return null;
}

function warmTask(chats: ChatProjection[]): OpenEpicStoreHandle {
  warmEpic(EPIC_ID, chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  return handle;
}

export function mountBotsList(chats: ChatProjection[]): MountedPanel {
  const handle = warmTask(chats);
  const { chats: chatsSlice, artifacts } = handle.store.getState();
  handle.store.setState({
    snapshotLoaded: true,
    chatRecordListAuthoritative: true,
    permissionRole: botsListState.permissionRole,
    chatRecordStarters: Object.fromEntries(
      Object.entries(botsListState.starters).map(([chatId, starter]) => [
        chatRecordKey(OWNER, HOST, chatId),
        starter,
      ]),
    ),
    tree: projectTreeSlice(artifacts, chatsSlice),
  });
  return mountPanel(handle);
}

export function chatAhead(
  chatId: string,
  patch: Partial<ChatRowsAhead[number]>,
): ChatRowsAhead[number] {
  return chatRowAhead(
    listedChatRecord({
      chatId,
      title: `Bot ${chatId}`,
      parentChatId: null,
      ownerUserId: OWNER,
      originHostId: HOST,
      docResident: false,
    }),
    patch,
  );
}

/**
 * The list of a task that holds no chat yet, drawing `rows`, which came ahead
 * of the task's own list of them; `answer` is that list, saying the same.
 */
export function mountBotsListAhead(rows: ChatRowsAhead) {
  return mountBotsBeforeList(rows, rows);
}

export function mountBotsBeforeList(
  rows: ChatRowsAhead,
  listed: ChatRowsAhead,
): MountedPanel & { readonly answer: () => void } {
  const handle = warmTask([]);
  const ahead = chatsAheadOf(rows, true, OWNER);
  if (ahead === null) throw new Error("the rows are not the person's own");
  handle.store.getState().showChatsAhead(ahead, {
    word: () => "open",
    subscribe: () => () => undefined,
  });
  return {
    ...mountPanel(handle),
    answer: () => {
      act(() => {
        const answer = chatsAheadOf(listed, true, OWNER);
        if (!answer) throw new Error("Expected the owner's chats");
        const { chats, chatRecordStarters, artifacts } = answer.read(
          handle.store.getState(),
        );
        handle.store.setState({
          chats,
          chatRecordStarters,
          tree: projectTreeSlice(artifacts, chats),
          chatRecordListAuthoritative: true,
          snapshotLoaded: true,
          permissionRole: "owner",
        });
      });
    },
  };
}

function mountPanel(handle: OpenEpicStoreHandle): MountedPanel {
  botsListState.tabId = useEpicCanvasStore
    .getState()
    .openEpicTab(EPIC_ID, "Task");
  const queryClient = new QueryClient();
  const panelTree = (state: PanelState): ReactElement => (
    <RunnerHostContext value={botsListState.runnerHost}>
      <QueryClientProvider client={queryClient}>
        <NotificationIndicatorsContext
          value={createNotificationIndicatorsStore(indicators())}
        >
          <EpicSessionContext.Provider value={handle}>
            <EpicViewTabContext.Provider value={botsListState.tabId}>
              <DndContext sensors={[]}>
                <TooltipProvider delayDuration={150}>
                  <TooltipsSuppressedProvider
                    value={botsListState.tooltipsSuppressed}
                  >
                    <MobileTileOpenTargetContext
                      value={botsListState.mobileTileTarget}
                    >
                      <Suspense
                        fallback={<div data-testid="bots-suspense-fallback" />}
                      >
                        {state === "unmounted" ? null : (
                          <BotConnectorSettingsClientContext
                            value={botsListState.connectors}
                          >
                            <Scroller>
                              <ChatsAheadScope>
                                {botsListState.hostRuntime ? (
                                  <HostRuntimeTestProvider>
                                    <Panel state={state} />
                                  </HostRuntimeTestProvider>
                                ) : (
                                  <Panel state={state} />
                                )}
                              </ChatsAheadScope>
                            </Scroller>
                          </BotConnectorSettingsClientContext>
                        )}
                        <SuspendPanel active={state === "suspended"} />
                      </Suspense>
                    </MobileTileOpenTargetContext>
                    <HostRuntimeTestProvider>
                      <BotSettingsDialogMount epicId={EPIC_ID} />
                    </HostRuntimeTestProvider>
                  </TooltipsSuppressedProvider>
                </TooltipProvider>
              </DndContext>
            </EpicViewTabContext.Provider>
          </EpicSessionContext.Provider>
        </NotificationIndicatorsContext>
      </QueryClientProvider>
    </RunnerHostContext>
  );
  const view = render(panelTree("visible"));
  return { view, queryClient, panelTree };
}

/** The chat ids of the bots the list draws, in order. */
export function botRowIds(): string[] {
  return screen
    .queryAllByTestId("task-panel-bot-row")
    .map((row) => row.getAttribute("data-chat-id") ?? "");
}

export function botRow(id: string): HTMLElement {
  const row = screen
    .getAllByTestId("task-panel-bot-row")
    .find((candidate) => candidate.getAttribute("data-chat-id") === id);
  if (row === undefined) throw new Error(`no row for ${id}`);
  return row;
}

/** A New bot or New thread tab's first message, shown as sent. */
export function openSentFirstMessage(sent: {
  readonly draftId: string;
  readonly chatId: string;
}): void {
  act(() => {
    openSentDraft({
      draftId: sent.draftId,
      chatId: sent.chatId,
      userId: OWNER,
      hostId: HOST,
      epicId: EPIC_ID,
      messageId: `message-${sent.draftId}`,
      clientActionId: `action-${sent.draftId}`,
      content: { type: "doc", content: [] },
      browserAnnotations: [],
      settings: {
        harnessId: "claude",
        model: "claude-sonnet",
        permissionMode: "supervised",
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
        ultracode: false,
      },
      worktreeIntent: null,
      createdAt: 1,
    });
  });
}

/** The host reports these chats as running a turn. */
export function setWorking(ids: readonly string[]): void {
  reportActivity(new Set(ids), new Set(ids));
}

/** The host reports these chats as working with no turn: a command, monitor or timer. */
export function setBackground(ids: readonly string[]): void {
  reportActivity(new Set(ids), new Set<string>());
}

function reportActivity(
  working: ReadonlySet<string>,
  turn: ReadonlySet<string>,
): void {
  act(() => {
    useAgentActivityStore.setState((state) => {
      const next = new Map(state.byHost);
      next.set(HOST, {
        servedBy: null,
        connectionStatus: "open",
        cloudSyncStatus: null,
        byEpic: new Map([[EPIC_ID, { working, turn }]]),
        stateFrameSeenThisEpoch: true,
        settled: true,
      });
      return { byHost: next };
    });
  });
}

export function setShowArchived(on: boolean): void {
  act(() => {
    useLeftPanelStore
      .getState()
      .setChatArchiveVisibility(
        EPIC_ID,
        on ? CHAT_ARCHIVE_VISIBILITY.All : CHAT_ARCHIVE_VISIBILITY.Unarchived,
      );
  });
}

export function resetBotsListBeforeEach(): void {
  taskPanelLayout.reset();
  botsListState.panelCopies = 1;
  // A thread is the person's (under its bot, in My threads) once they are
  // signed in; its owner is the person.
  useAuthStore.setState({
    profile: { userId: OWNER, userName: "Person", email: "person@example.com" },
  });
  botsListState.starters = { th1: OWNER };
  botsListState.origins = {};
  botsListState.connectors = null;
  botsListState.permissionRole = "editor";
  botsListState.tooltipsSuppressed = true;
  botsListState.mobileTileTarget = null;
  botsListState.hostRuntime = false;
  botsListState.runnerHost = null;
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    value: vi.fn(),
    configurable: true,
    writable: true,
  });
  setCloudChats([]);
  botsListState.inDrawer = false;
  botsListState.unreadFailures = new Set();
  botsListState.unreadReplies = new Set();
  botsListState.skippableReplies = new Set();
  botsListState.closeDrawer = vi.fn<() => void>();
  botsListState.teammates = [];
  botsListState.threadsOfOwnBots = new Map();
}

export function cleanupBotsListAfterEach(): void {
  closeBotSettings();
  cleanup();
  __resetWorkerPagesForTests();
  __resetHostNotificationsStoreForTests();
  useAuthStore.setState({ profile: null });
  useThreadReadStore.setState({ byViewer: {}, byChatId: {} });
  disposeAllChatSessions();
  coolAllEpics();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  useLeftPanelStore.setState({ chatArchiveVisibilityByEpicId: {} });
  useLayoutStore.setState(useLayoutStore.getInitialState(), true);
  useAgentActivityStore.getState().resetHost(HOST);
  window.localStorage.removeItem(PERSIST_KEY);
}
