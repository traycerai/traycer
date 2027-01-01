import { useCoalescedBrowserTabDrivers } from "@/components/epic-canvas/sidebar/use-coalesced-browser-tab-drivers";
import { useHoldsDashboardChat } from "@/components/factory-dashboard/use-open-dashboard-chat";
/**
 * One task, shown from the whole chat list and from a list that leaves the
 * workers out and serves them by id. Every reader of the task's chats must say
 * the same of both, so a worker nothing names may go unheld and no other may.
 */
import type { ReactNode } from "react";
import { QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { resolveAgentReference } from "@/components/chat/agent-reference-resolution";
import { taskBotMentionEntries } from "@/components/chat/composer/picker/task-bot-mention-entries";
import { useListedChatRows } from "@/components/chat/use-listed-chat-rows";
import { useHostIdsOfOwnChats } from "@/components/chat-role-change/use-host-ids-of-own-chats";
import {
  useCommGraphAgents,
  useCommGraphKnownAgents,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-agents";
import { useLessonRows } from "@/components/migration-lesson/use-lesson-rows";
import {
  depthRows,
  treeWorkers,
} from "@/components/task-bots/bots-depth/bots-depth-model";
import { workersByRow } from "@/components/task-bots/task-panel/task-bots-model";
import { taskSearchIndex } from "@/components/task-bots/task-panel/task-bots-search-model";
import { indexWorkers } from "@/components/task-bots/task-panel/worker-index";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import {
  selectEpicNodeHostIds,
  selectSoleEpicNodeHostId,
} from "@/hooks/epic/use-epic-node-host-ids";
import { SharedTaskHostsContext } from "@/hooks/epic/task-shared-reads-context";
import type { TaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { useChildChatRequests } from "@/components/chat/use-open-chat-requests";
import {
  holdSessionOfTask,
  requestRow,
} from "@/components/chat/__tests__/child-request-support";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { useCourierWorkerLists } from "@/components/courier/courier-worker-lists";
import { CourierWorkersProvider } from "@/components/courier/courier-workers";
import { StripNeedsYouScope } from "@/components/layout/tabs/side-strip/strip-needs-you-scope";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useStripTaskAgents } from "@/components/layout/tabs/side-strip/strip-task-agents";
import {
  useOpenTaskAncestries,
  useTaskNeedsYouCounts,
} from "@/components/layout/tabs/side-strip/task-needs-you-counts";
import { useHeaderTabIndicators } from "@/components/layout/tabs/header-tab-presentation";
import { TabStripIndicatorScope } from "@/components/layout/tabs/tab-strip-indicator-scope";
import { TaskChatIndicatorScope } from "@/components/task-bots/task-panel/task-chat-indicator-scope";
import {
  useOpenTaskBotSummaries,
  useOpenTaskCensus,
  useOpenTaskChatRows,
} from "@/components/task-bots/task-panel/use-task-bots";
import { useEpicSyncChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { useRequestedChat } from "@/hooks/chats/use-chat-lookups";
import { useAnnotationRoute } from "@/hooks/browser/use-annotation-route";
import { useHoldTaskChats } from "@/hooks/chats/use-hold-task-chats";
import { useWholeChatListConfirmation } from "@/hooks/chats/use-whole-chat-list-confirmation";
import { wholeChatListDemand } from "@/hooks/chats/use-whole-chat-list-demand";
import { SettledLocalNotificationFeedContext } from "@/lib/notifications/notification-feed-mode-context";
import { useEpicActivityStatus } from "@/hooks/epic/use-epic-activity-status";
import { useEpicStore } from "@/hooks/use-epic-store";
import { latestCreatedConversationOwnerForHost } from "@/hooks/worktree/use-latest-conversation-workspace-seed";
import { useAgentStatuses } from "@/hooks/factory-dashboard/use-agent-statuses";
import { useTaskAgentName } from "@/hooks/factory-dashboard/use-task-agent-name";
import {
  listAnswer,
  LOOKUP_EPIC_ID as EPIC_ID,
  LOOKUP_HOST_ID,
  LOOKUP_VIEWER,
  lookupComputer,
  lookupRow,
  negotiateChatList,
  openLookupSession,
  rowsAnswer,
  signInLookupViewer,
  type LookupComputer,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import {
  cloudRow,
  failureRow,
} from "@/lib/chats/__tests__/task-notice-support";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { poolChatSummaryOf } from "@/lib/chats/pool-chat-record-summary";
import { chatLookupVerdict } from "@/lib/chats/ensure-chats-held";
import {
  commGraphMessageOf,
  heldFeedOf,
} from "@/lib/comm-graph/__tests__/held-feed-fixture";
import {
  noteRecordListPositionLost,
  noteRecordStream,
} from "@/lib/chats/record-stream-coverage";
import { queryClient } from "@/lib/query-client";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  recordFocusedChat,
  useLastFocusedChatStore,
} from "@/stores/chat/last-focused-chat-store";
import { permissionRequest } from "@/stores/chats/__tests__/request-test-support";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import type { HeaderTab } from "@/stores/tabs/types";
import { useWorkingEpicIds } from "@/stores/use-working-epic-ids";

/** The computer the app's host runtime answers with, made anew for each run. */
const runtime = vi.hoisted((): { computer: LookupComputer | null } => ({
  computer: null,
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const binding = () =>
    runtime.computer === null
      ? null
      : {
          hostClient: {
            createRequesterForHostId: () => runtime.computer?.client ?? null,
          },
          hostId: null,
          directory: null,
        };
  return {
    ...(await importOriginal<typeof import("@/lib/host")>()),
    useHostBinding: binding,
  };
});
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => runtime.computer?.client ?? null,
}));
vi.mock("@/hooks/host/use-notifications-serving-host-entry", () => ({
  useNotificationsServingHostId: () => null,
  useNotificationsServingHost: () => ({
    computer: null,
    entry: null,
    cloudOnly: false,
    local: false,
  }),
}));
vi.mock("@/lib/notifications/notification-feed-mode", async (importActual) => ({
  ...(await importActual<
    typeof import("@/lib/notifications/notification-feed-mode")
  >()),
  useNotificationFeedMode: () => "cloud",
  useNotificationFeedModeSettling: () => false,
}));

const TAB_ID = "header-tab";

function bot(): ChatRecordSummaryV116 {
  return lookupRow("bot", { chatKind: "bot" });
}

function thread(): ChatRecordSummaryV116 {
  return lookupRow("thread", {
    chatKind: "thread",
    threadOf: "bot",
    parentChatId: "bot",
    parentKind: "chat",
  });
}

function worker(chatId: string, parentChatId: string): ChatRecordSummaryV116 {
  return lookupRow(chatId, {
    chatKind: "agent",
    parentChatId,
    parentKind: "chat",
  });
}

/** What a task holds and what the feeds and tabs say of it. */
interface Scenario {
  readonly compareInventory?: true;
  readonly taskHosts?: TaskHostsView;
  readonly localHome?: true;
  /** Every chat of the task; `idle` is added to each. */
  readonly chats: ReadonlyArray<ChatRecordSummaryV116>;
  /** The activity stream: every agent at work, and those of them in a turn. */
  readonly working: ReadonlyArray<string>;
  readonly turn: ReadonlyArray<string>;
  /** Chats with an unread failure notice. */
  readonly failed: ReadonlyArray<string>;
  /** Chats with an open permission request, and a live session holding it. */
  readonly asking: ReadonlyArray<string>;
  /** Asking too, told by the notification feed alone: no session is open. */
  readonly noticed: ReadonlyArray<string>;
  /** Chats open in a tab. */
  readonly tabs: ReadonlyArray<string>;
}

const QUIET = {
  working: [],
  turn: [],
  failed: [],
  asking: [],
  noticed: [],
  tabs: [],
} as const;

/** A worker nothing ever names. */
const IDLE = worker("idle", "bot");

function feed(scenario: Scenario): void {
  __setAgentActivityStateForTests(
    { [EPIC_ID]: { working: [...scenario.working], turn: [...scenario.turn] } },
    "cloud",
    "connected",
  );
  const rows = [
    ...scenario.failed.map((chatId) => failureRow(chatId, EPIC_ID)),
    ...[...scenario.asking, ...scenario.noticed].map((chatId) =>
      cloudRow(
        `asks-${chatId}`,
        requestRow({
          chatId,
          requestKind: "permission",
          epicId: EPIC_ID,
          resolvedAt: null,
        }),
      ),
    ),
  ];
  useCloudNotificationsStore.getState().applySnapshot({
    rows,
    summary: {
      totalCount: rows.length,
      unreadCount: rows.length,
      attentionCount: scenario.asking.length + scenario.noticed.length,
    },
    version: 1,
  });
  useCloudNotificationsStore.getState().setConnectionState("connected");
  for (const chatId of scenario.asking) {
    holdSessionOfTask(EPIC_ID, chatId, LOOKUP_HOST_ID, [
      permissionRequest(`request-${chatId}`, {}),
    ]);
  }
  const canvas = useEpicCanvasStore.getState();
  const tabId = canvas.openEpicTab(EPIC_ID, "Task");
  for (const chatId of scenario.tabs) {
    canvas.openTileInTab(tabId, {
      id: chatId,
      instanceId: `tile-${chatId}`,
      type: "chat",
      name: "Chat",
      hostId: LOOKUP_HOST_ID,
    });
  }
}

/** One reader's answer, printed, so that two runs compare as data. */
function Read(props: {
  readonly name: string;
  readonly value: unknown;
}): ReactNode {
  return (
    <output data-testid={`read:${props.name}`}>
      {JSON.stringify(props.value)}
    </output>
  );
}

function NeedsYouCount(): ReactNode {
  const counts = useTaskNeedsYouCounts(useOpenTaskAncestries([EPIC_ID]));
  return <Read name="needs-you" value={counts.get(EPIC_ID) ?? 0} />;
}

function RunningMark(): ReactNode {
  const status = useEpicActivityStatus(EPIC_ID);
  const working = useWorkingEpicIds().has(EPIC_ID);
  return <Read name="running" value={{ status, working }} />;
}

function WorkerLists(props: { readonly chatId: string }): ReactNode {
  const lists = useCourierWorkerLists();
  const ids = (workers: typeof lists.working) =>
    workers.map((entry) => entry.id).sort();
  return (
    <Read
      name={`workers:${props.chatId}`}
      value={{ working: ids(lists.working), failed: ids(lists.failed) }}
    />
  );
}

function ChildRequests(): ReactNode {
  const { asking, requests } = useChildChatRequests();
  return (
    <Read
      name="child-requests"
      value={{
        asking: asking.map((chat) => chat.id).sort(),
        requests: requests.map((entry) => entry.chat.id).sort(),
      }}
    />
  );
}

function BotMarks(): ReactNode {
  const bots = useOpenTaskBotSummaries(EPIC_ID);
  return (
    <Read
      name="bot-marks"
      value={bots.map((entry) => ({
        id: entry.chat.id,
        state: entry.state,
        failedHostIds: entry.failedHostIds,
        threads: entry.threads.map(({ chat, ...marks }) => ({
          id: chat.id,
          ...marks,
        })),
      }))}
    />
  );
}

function BotPanel(): ReactNode {
  const rows = useOpenTaskChatRows();
  return (
    <TaskChatIndicatorScope epicId={EPIC_ID} chats={rows}>
      <BotMarks />
    </TaskChatIndicatorScope>
  );
}

function StripAgents(): ReactNode {
  const { agents } = useStripTaskAgents(EPIC_ID);
  return (
    <Read
      name="strip"
      value={agents.map(({ id, status, titleKind, unread }) => ({
        id,
        status,
        titleKind,
        unread,
      }))}
    />
  );
}

const HEADER_TABS: ReadonlyArray<HeaderTab> = [
  {
    kind: "epic",
    id: TAB_ID,
    epicId: EPIC_ID,
    hostId: LOOKUP_HOST_ID,
    route: `/epics/${EPIC_ID}/${TAB_ID}`,
    name: "Task",
    icon: null,
    canClose: true,
    canDuplicate: true,
    canOpenInNewWindow: true,
  },
];
const NO_STRIP_ITEMS = { headerItemIds: [], layoutItems: [], tabs: [] };

function SideStrip(): ReactNode {
  const indicators = useHeaderTabIndicators(HEADER_TABS);
  return (
    <StripNeedsYouScope controller={NO_STRIP_ITEMS}>
      <TabStripIndicatorScope indicators={indicators}>
        <StripAgents />
      </TabStripIndicatorScope>
    </StripNeedsYouScope>
  );
}

const CONVERSATIONS = ["bot", "thread"];
const OFFICE_WORKER = "office-record";
const LINKED_WORKER = "linked-record";
const FINISHED_WORKER = "finished-record";
const PICKER_WORKERS = new Map<string, number | null>([
  ["working", null],
  ["failed", 2],
  ["asking", 3],
]);
const OFFICE_FEED = heldFeedOf({
  events: [
    commGraphMessageOf({
      id: 1,
      hostId: LOOKUP_HOST_ID,
      senderAgentId: "bot",
      receiverAgentId: OFFICE_WORKER,
    }),
  ],
});

function NamedWorkerSurfaces(props: {
  readonly session: OpenedStoreForTest;
}): ReactNode {
  const listed = useCommGraphAgents();
  const office = useCommGraphKnownAgents(listed, OFFICE_FEED, {
    placedEvents: OFFICE_FEED.events,
    readsModels: false,
  });
  useRequestedChat(props.session, {
    key: "open-worker",
    hostId: LOOKUP_HOST_ID,
    chatId: LINKED_WORKER,
    optional: false,
  });
  const state = useEpicStore((state) => state);
  const linked = chatRow(state.chats.byId, LINKED_WORKER);
  const mention = taskBotMentionEntries({
    state,
    epicId: EPIC_ID,
    epicTitle: "Task",
    currentChatId: null,
    cloudOnly: { bots: [], threads: new Map() },
    activeWorkers: PICKER_WORKERS,
  });
  const refs = useListedChatRows();
  return (
    <>
      <Read
        name="office"
        value={office.placeableNodes.map(({ id, name, hostId, parentId }) => ({
          id,
          name,
          hostId,
          parentId,
        }))}
      />
      <Read
        name="open-worker"
        value={{
          row: linked && {
            id: linked.id,
            host: linked.hostId,
            owner: linked.userId,
            parent: linked.parentId,
            archived: linked.archivedAt !== null,
          },
        }}
      />
      <Read
        name="picker"
        value={{
          bots: mention.bots.map(({ chatId }) => chatId),
          threads: mention.threads.map(({ chatId }) => chatId),
          workers: mention.workers.map(({ chatId }) => chatId),
        }}
      />
      <Read
        name="held-short-id"
        value={
          resolveAgentReference({ referenceId: "linked-rec", chats: refs }).kind
        }
      />
      <Read
        name="finished-short-id"
        value={
          resolveAgentReference({ referenceId: "finished-rec", chats: refs })
            .kind
        }
      />
      <Read name="host-default" value={selectEpicNodeHostIds(state)} />
    </>
  );
}

const DRIVER = [
  { chatId: "displayed-worker", requestId: "writing", agentRunId: null },
];

function BrowserDriverAction(): ReactNode {
  const driver = useCoalescedBrowserTabDrivers(DRIVER).at(0);
  const chatId = driver?.chatId ?? null;
  const title = useEpicStore((state) =>
    chatId === null ? null : (chatRow(state.chats.byId, chatId)?.title ?? null),
  );
  return <Read name="browser-driver-action" value={title} />;
}

function DashboardOpenAction(): ReactNode {
  const open = useHoldsDashboardChat("dashboard-result");
  return <Read name="dashboard-result-can-open" value={open} />;
}

function WholeInventory(): ReactNode {
  const lesson = useLessonRows();
  const roleHosts = useHostIdsOfOwnChats(EPIC_ID);
  const chats = useOpenTaskChatRows();
  const census = useOpenTaskCensus();
  const bots = useOpenTaskBotSummaries(EPIC_ID);
  if (!lesson.areWhole) return null;
  const index = indexWorkers(chats, census, null);
  const tree = depthRows(bots).rows;
  const lanes = workersByRow({
    chats,
    rowIds: tree.map(({ id }) => id),
    uncheckedChatIds: [],
  });
  const search = taskSearchIndex({
    epicId: EPIC_ID,
    cloudChats: [],
    viewer: LOOKUP_VIEWER,
    sessionHostId: LOOKUP_HOST_ID,
    chats,
    census,
    bots,
    teammates: [],
    threadsOfOwnBots: new Map(),
    workers: index,
    includeArchivedTitles: true,
  });
  const matches = (showArchived: boolean) =>
    search
      .matchTitles("finished-record", { showArchived, workerOrder: null })
      .map(({ key }) => key);
  return (
    <>
      <Read name="2d-tree" value={[...index.children]} />
      <Read
        name="3d-workers"
        value={treeWorkers(tree, lanes).map(({ chat, archived }) => [
          chat.id,
          archived,
        ])}
      />
      <Read
        name="search"
        value={{ live: matches(false), archived: matches(true) }}
      />
      <Read name="role-hosts" value={roleHosts} />
      <Read name="lesson" value={lesson.rows.allIds.length} />
      <Read
        name="folder-seed"
        value={latestCreatedConversationOwnerForHost(
          { chats: lesson.rows },
          LOOKUP_HOST_ID,
        )}
      />
    </>
  );
}

function Dashboard(): ReactNode {
  const statuses = useAgentStatuses(EPIC_ID, CONVERSATIONS);
  return (
    <Read
      name="dashboard"
      value={[...statuses]
        .map(([id, status]) => ({
          id,
          needsYou: status.needsYou,
          working: status.working,
        }))
        .sort((a, b) => a.id.localeCompare(b.id))}
    />
  );
}

function BrowserRecipient(props: {
  readonly driver: string | null;
}): ReactNode {
  const route = useAnnotationRoute({
    epicId: EPIC_ID,
    tileInstanceId: "browser-tile",
    browserHostId: LOOKUP_HOST_ID,
    driverChatId: props.driver,
  });
  return <Read name="browser-recipient" value={route.defaultChatId} />;
}

function DashboardEditor(): ReactNode {
  const name = useTaskAgentName("editor-worker");
  return <Read name="dashboard-editor" value={name} />;
}

/** The task's list, the owner of its reads by id, and every reader. */
function Confirmation(props: { readonly record: () => void }): ReactNode {
  const { ready, canConfirm } = useWholeChatListConfirmation(true);
  return (
    <button
      type="button"
      disabled={!ready}
      onClick={() => {
        if (canConfirm()) props.record();
      }}
    >
      Delete
    </button>
  );
}

function Screen(props: {
  readonly session: OpenedStoreForTest;
  readonly compareInventory?: boolean;
  readonly confirm?: () => void;
}): ReactNode {
  useEpicSyncChatRecords(EPIC_ID);
  useHoldTaskChats(props.session);
  return (
    <>
      <NeedsYouCount />
      <RunningMark />
      <CourierSkinContext value>
        {CONVERSATIONS.map((chatId) => (
          <CourierWorkersProvider key={chatId} epicId={EPIC_ID} chatId={chatId}>
            <WorkerLists chatId={chatId} />
          </CourierWorkersProvider>
        ))}
      </CourierSkinContext>
      <ChatAttachmentScopeContext.Provider
        value={{
          epicId: EPIC_ID,
          chatId: "bot",
          hostId: LOOKUP_HOST_ID,
          servingHostId: LOOKUP_HOST_ID,
          computerOutOfReach: false,
          imageWaitsFor: null,
          hostVersion: null,
          client: null,
        }}
      >
        <ChildRequests />
      </ChatAttachmentScopeContext.Provider>
      <BotPanel />
      <SideStrip />
      <Dashboard />
      {props.compareInventory ? (
        <NamedWorkerSurfaces session={props.session} />
      ) : null}
      {props.compareInventory && props.confirm ? <WholeInventory /> : null}
      {props.confirm ? <Confirmation record={props.confirm} /> : null}
    </>
  );
}

function readings(): Record<string, string> {
  return Object.fromEntries(
    screen
      .getAllByTestId(/^read:/)
      .map((element) => [
        element.getAttribute("data-testid") ?? "",
        element.textContent,
      ]),
  );
}

interface Run {
  readonly session: OpenedStoreForTest;
  readonly computer: LookupComputer;
  readonly held: () => string[];
  /** The ids of every read by id, in order. */
  readonly readById: () => string[];
  readonly setSettledLocal: (local: boolean) => void;
  readonly openConfirmation: (confirm: () => void) => void;
  readonly showReader: (reader: ReactNode) => void;
}

function open(scenario: Scenario, list: "whole" | "short"): Run {
  signInLookupViewer(LOOKUP_VIEWER);
  negotiateChatList(list === "short" ? 18 : 17);
  const table = [...scenario.chats, IDLE];
  const computer = lookupComputer(LOOKUP_VIEWER);
  computer.list = (params) => {
    if (params.select?.kind !== "without-agents") return listAnswer(table);
    const listStamp = { epoch: "short", revision: 1, touchRevision: 0 };
    const facts = {
      appliedSelect: "without-agents" as const,
      publicationRedirectRevision: null,
      listStamp,
    };
    return params.knownRevision?.epoch === listStamp.epoch
      ? { ...facts, kind: "unchanged", touched: [] }
      : {
          ...facts,
          kind: "snapshot",
          chats: table.filter((row) => row.chatKind !== "agent"),
        };
  };
  computer.answer = (ids) =>
    rowsAnswer({
      chats: table.filter((row) => ids.includes(row.chatId)),
      absent: ids.filter((id) => !table.some((row) => row.chatId === id)),
    });
  runtime.computer = computer;
  const session = openLookupSession();
  session.store.setState({ permissionRole: "editor" });
  if (scenario.localHome) session.store.setState({ durabilityStatus: "local" });
  __getOpenEpicRegistryForTests().acquire(EPIC_ID, () => session);
  handleHostIds.set(session, LOOKUP_HOST_ID);
  feed(scenario);
  const surface = (
    settledLocal: boolean,
    confirm: (() => void) | undefined,
    reader: ReactNode,
  ) => (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={session}>
        <EpicSessionHostClientContext.Provider value={computer.client}>
          <SharedTaskHostsContext.Provider
            value={
              scenario.taskHosts === undefined
                ? null
                : { epicId: EPIC_ID, view: scenario.taskHosts }
            }
          >
            <SettledLocalNotificationFeedContext.Provider value={settledLocal}>
              <Screen
                session={session}
                confirm={confirm}
                compareInventory={scenario.compareInventory === true}
              />
              {reader}
            </SettledLocalNotificationFeedContext.Provider>
          </SharedTaskHostsContext.Provider>
        </EpicSessionHostClientContext.Provider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
  const view = render(surface(false, undefined, null));
  return {
    session,
    computer,
    held: () => [...session.store.getState().chats.allIds].sort(),
    readById: () =>
      computer.requests.flatMap((params) =>
        params.select?.kind === "ids" ? params.select.ids : [],
      ),
    setSettledLocal: (local) => view.rerender(surface(local, undefined, null)),
    openConfirmation: (confirm) => view.rerender(surface(false, confirm, null)),
    showReader: (reader) => view.rerender(surface(false, undefined, reader)),
  };
}

function close(): void {
  cleanup();
  disposeAllChatSessions();
  __getOpenEpicRegistryForTests().disposeAll();
  queryClient.clear();
  useCloudNotificationsStore.getState().reset();
  __resetAgentActivityStoreForTests();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLastFocusedChatStore.setState({ chatIdByEpicId: {} });
  resetNegotiatedManifests();
  noteRecordStream(LOOKUP_HOST_ID, false, false);
  act(() => useAuthStore.getState().setSignedOut());
  runtime.computer = null;
}

afterEach(close);

interface Case {
  readonly name: string;
  readonly scenario: Scenario;
  /**
   * What the whole list's screen says, so that equal is not equally blank.
   * No reader changes for an open tab, so that case rests on `held`.
   */
  readonly shows: Readonly<Record<string, unknown>>;
  /** The workers the short list's session must come to hold. */
  readonly held: ReadonlyArray<string>;
}

const CASES: ReadonlyArray<Case> = [
  {
    name: "a worker of a bot is in a turn",
    scenario: {
      ...QUIET,
      chats: [bot(), worker("w", "bot")],
      working: ["w"],
      turn: ["w"],
    },
    shows: {
      running: { status: "turn", working: true },
      "workers:bot": { working: ["w"], failed: [] },
    },
    held: ["w"],
  },
  {
    name: "a worker waits on background work",
    scenario: {
      ...QUIET,
      chats: [bot(), worker("w", "bot")],
      working: ["w"],
    },
    shows: {
      running: { status: "background", working: true },
      "workers:bot": { working: ["w"], failed: [] },
    },
    held: ["w"],
  },
  {
    name: "a worker of a worker is in a turn and its parent is idle",
    scenario: {
      ...QUIET,
      chats: [bot(), worker("w", "bot"), worker("ww", "w")],
      working: ["ww"],
      turn: ["ww"],
    },
    shows: {
      running: { status: "turn", working: true },
      "workers:bot": { working: ["ww"], failed: [] },
    },
    held: ["w", "ww"],
  },
  {
    name: "a worker of a thread failed and nobody has read it",
    scenario: {
      ...QUIET,
      chats: [bot(), thread(), worker("w", "thread")],
      failed: ["w"],
    },
    shows: { "workers:thread": { working: [], failed: ["w"] } },
    held: ["w"],
  },
  {
    name: "a worker asks for a permission",
    scenario: {
      ...QUIET,
      chats: [bot(), worker("w", "bot")],
      asking: ["w"],
    },
    shows: {
      "needs-you": 1,
      "child-requests": { asking: ["w"], requests: ["w"] },
    },
    held: ["w"],
  },
  {
    name: "a permission notice alone names a worker",
    scenario: {
      ...QUIET,
      chats: [bot(), worker("w", "bot")],
      noticed: ["w"],
    },
    shows: { "needs-you": 1 },
    held: ["w"],
  },
  {
    name: "a worker is open in a tab and nothing else names it",
    scenario: {
      ...QUIET,
      chats: [bot(), worker("w", "bot")],
      tabs: ["w"],
    },
    shows: {},
    held: ["w"],
  },
  {
    name: "two workers of one bot ask",
    scenario: {
      ...QUIET,
      chats: [bot(), worker("w", "bot"), worker("w2", "bot")],
      asking: ["w", "w2"],
    },
    shows: {
      "needs-you": 1,
      "child-requests": { asking: ["w", "w2"], requests: ["w", "w2"] },
    },
    held: ["w", "w2"],
  },
];

/** The whole list's screen, once it says what the case expects of it. */
async function wholeScreen(entry: Case): Promise<Record<string, string>> {
  const run = open(entry.scenario, "whole");
  await waitFor(() => {
    expect(run.held()).toContain("idle");
    const now = readings();
    for (const [name, value] of Object.entries(entry.shows)) {
      expect(JSON.parse(now[`read:${name}`])).toEqual(value);
    }
  });
  const whole = readings();
  close();
  return whole;
}

describe("a task read from a list without its workers", () => {
  it("keeps the host of an omitted archived worker in the default computer evidence", async () => {
    const otherHost = "other-worker-computer";
    const run = open(
      {
        ...QUIET,
        chats: [
          bot(),
          {
            ...worker("old-worker", "bot"),
            originHostId: otherHost,
            archived: true,
          },
        ],
        taskHosts: {
          kind: "hosts",
          hosts: [LOOKUP_HOST_ID, otherHost].map((hostId) => ({
            hostId,
            label: null,
            principal: { kind: "user", id: LOOKUP_VIEWER },
            reach: "same_principal",
            sandboxEnd: null,
          })),
        },
      },
      "short",
    );
    await waitFor(() => {
      const state = run.session.store.getState();
      expect(selectEpicNodeHostIds(state)).toEqual(
        [LOOKUP_HOST_ID, otherHost].sort(),
      );
      expect(selectSoleEpicNodeHostId(state)).toBeNull();
    });
    expect(run.held()).toEqual(["bot"]);
  });

  it("lets the existing cloud list refresh with a short-list workspace open", async () => {
    const key = cloudChatListQueryKey({
      hostId: LOOKUP_HOST_ID,
      viewerUserId: LOOKUP_VIEWER,
      taskId: EPIC_ID,
    });
    const teamHost = "team-worker-computer";
    const foreignHost = "teammate-worker-computer";
    const queryFn = vi.fn(() =>
      Promise.resolve({
        chats: [
          poolChatSummaryOf(
            EPIC_ID,
            {
              ...worker("team-worker", "bot"),
              originHostId: teamHost,
              ownerUserId: "env_team",
            },
            true,
          ),
          poolChatSummaryOf(
            EPIC_ID,
            {
              ...worker("teammate-worker", "bot"),
              originHostId: foreignHost,
              ownerUserId: "another-viewer",
              origin: "foreign",
            },
            false,
          ),
        ],
      }),
    );
    const observer = new QueryObserver(queryClient, {
      queryKey: key,
      queryFn,
      initialData: { chats: [] },
      staleTime: Infinity,
      retry: false,
    });
    onTestFinished(observer.subscribe(() => undefined));
    const run = open(
      {
        ...QUIET,
        chats: [bot()],
        taskHosts: {
          kind: "hosts",
          hosts: [
            {
              hostId: teamHost,
              principal: { kind: "team" as const, id: "team" },
            },
            {
              hostId: foreignHost,
              principal: { kind: "user" as const, id: "another-viewer" },
            },
          ].map((host) => ({
            ...host,
            label: null,
            reach: "same_principal",
            sandboxEnd: null,
          })),
        },
      },
      "short",
    );
    const countedHosts = () =>
      selectEpicNodeHostIds(run.session.store.getState());
    await waitFor(() => expect(run.held()).toEqual(["bot"]));
    expect(countedHosts()).toEqual([LOOKUP_HOST_ID]);
    expect(queryFn).not.toHaveBeenCalled();
    await act(() =>
      queryClient.invalidateQueries({ queryKey: key, exact: true }),
    );
    expect(queryFn).toHaveBeenCalledOnce();
    expect(queryClient.getQueryState(key)?.status).toBe("success");
    await waitFor(() =>
      expect(countedHosts()).toEqual([LOOKUP_HOST_ID, teamHost].sort()),
    );
  });

  it("uses the serving computer for a local-home task with no listed chats", async () => {
    const run = open({ ...QUIET, chats: [], localHome: true }, "short");
    await waitFor(() => {
      expect(selectSoleEpicNodeHostId(run.session.store.getState())).toBe(
        LOOKUP_HOST_ID,
      );
    });
    expect(run.held()).toEqual([]);
    expect(
      run.computer.requests.filter(({ select }) => select === undefined),
    ).toHaveLength(0);
  });
  it.each(CASES)("shows the same when $name", async (entry) => {
    const whole = await wholeScreen(entry);

    const run = open(entry.scenario, "short");
    await waitFor(() => {
      expect(readings()).toEqual(whole);
      expect(run.held()).toEqual(expect.arrayContaining([...entry.held]));
    });
    expect(run.held()).not.toContain("idle");
    expect(
      run.computer.requests.filter((request) => request.select === undefined),
    ).toHaveLength(0);
  });

  it("reads a 50-chat task without transferring its 5,000 archived workers", async () => {
    const scenario: Scenario = {
      ...QUIET,
      compareInventory: true,
      chats: [
        bot(),
        thread(),
        ...Array.from({ length: 48 }, (_, index) =>
          lookupRow(`bot-${index}`, { chatKind: "bot" }),
        ),
        ...Array.from({ length: 5_000 }, (_, index) => ({
          ...worker(
            [OFFICE_WORKER, LINKED_WORKER, FINISHED_WORKER][index] ??
              `archived-${index}`,
            "bot",
          ),
          archived: true,
          archivedAt: 6_000,
          createdAt: index + 10,
        })),
        worker("working", "bot"),
        worker("failed", "bot"),
        worker("asking", "thread"),
      ],
      working: ["working"],
      turn: ["working"],
      failed: ["failed"],
      noticed: ["asking"],
    };
    const legacy = open(scenario, "whole");
    await waitFor(() => {
      expect(legacy.held()).toHaveLength(5_054);
      expect(readings()["read:open-worker"]).toContain(LINKED_WORKER);
      expect(readings()["read:office"]).toContain(OFFICE_WORKER);
    });
    expect(
      legacy.computer.requests.filter(
        (request) => request.select === undefined,
      ),
    ).toHaveLength(1);
    const full = readings();
    expect(full["read:finished-short-id"]).toBe('"listed-chat"');
    const confirmLegacy = vi.fn();
    legacy.openConfirmation(confirmLegacy);
    const legacyButton = screen.getByRole<HTMLButtonElement>("button", {
      name: "Delete",
    });
    await waitFor(() => {
      expect(legacyButton.disabled).toBe(false);
      expect(readings()["read:lesson"]).toBe("5054");
      expect(readings()["read:search"]).toContain(FINISHED_WORKER);
    });
    const fullInventory = readings();
    fireEvent.click(legacyButton);
    expect(confirmLegacy).toHaveBeenCalledOnce();
    close();

    const short = open(scenario, "short");
    await waitFor(() => {
      expect(short.held()).toHaveLength(55);
      expect(readings()).toEqual({
        ...full,
        "read:finished-short-id": '"none"',
      });
    });
    expect(
      short.computer.requests.filter((request) => request.select === undefined),
    ).toHaveLength(0);
    expect(short.readById().sort()).toEqual([
      "asking",
      "failed",
      LINKED_WORKER,
      OFFICE_WORKER,
      "working",
    ]);
    const confirmShort = vi.fn();
    short.openConfirmation(confirmShort);
    const shortButton = screen.getByRole<HTMLButtonElement>("button", {
      name: "Delete",
    });
    await waitFor(() => {
      expect(shortButton.disabled).toBe(false);
      expect(readings()).toEqual(fullInventory);
    });
    fireEvent.click(shortButton);
    expect(confirmShort).toHaveBeenCalledOnce();
  });

  it("keeps the whole list while either mounted view needs it and switches on again", async () => {
    const run = open({ ...QUIET, chats: [bot()] }, "short");
    const demand = wholeChatListDemand(run.session.store);
    await waitFor(() => expect(run.held()).toEqual(["bot"]));
    let first: () => void = () => undefined;
    let second: () => void = () => undefined;
    act(() => {
      first = demand.acquire();
      second = demand.acquire();
    });
    await waitFor(() => expect(run.held()).toEqual(["bot", "idle"]));
    const calls = run.computer.requests.length;
    act(first);
    expect(run.computer.requests).toHaveLength(calls);
    expect(run.held()).toEqual(["bot", "idle"]);

    act(() => {
      second();
      first = demand.acquire();
    });
    await waitFor(() => {
      expect(run.computer.requests.length).toBeGreaterThan(calls);
      expect(run.held()).toEqual(["bot", "idle"]);
      expect(run.computer.requests.at(-1)?.knownRevision).toBeNull();
    });
    act(first);
    await waitFor(() => expect(run.held()).toEqual(["bot"]));
  });

  it("uses the whole list only while the notification mode is confirmed local", async () => {
    const run = open({ ...QUIET, chats: [bot()] }, "short");
    await waitFor(() => expect(run.held()).toEqual(["bot"]));
    expect(
      run.computer.requests.filter((request) => request.select === undefined),
    ).toHaveLength(0);
    run.setSettledLocal(true);
    await waitFor(() => expect(run.held()).toEqual(["bot", "idle"]));
    run.setSettledLocal(false);
    await waitFor(() => expect(run.held()).toEqual(["bot"]));
    run.setSettledLocal(true);
    await waitFor(() => expect(run.held()).toEqual(["bot", "idle"]));
  });

  it("keeps confirmation blocked after a failed whole read until a whole answer applies", async () => {
    const run = open({ ...QUIET, chats: [bot()] }, "short");
    await waitFor(() => expect(run.held()).toEqual(["bot"]));
    const previous = run.computer.list;
    run.computer.list = (params) => {
      if (params.select?.kind === "without-agents") return previous(params);
      throw new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        message: "The whole list could not be read.",
        requestId: "request-1",
        method: "epic.listChatRecords",
        fatalDetails: null,
      });
    };
    const confirm = vi.fn();
    run.openConfirmation(confirm);
    const button = screen.getByRole<HTMLButtonElement>("button", {
      name: "Delete",
    });
    await waitFor(() =>
      expect(run.session.store.getState().chatRecordListFailed).toBe(true),
    );
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(confirm).not.toHaveBeenCalled();

    run.computer.list = previous;
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(run.held()).toEqual(["bot", "idle"]);
    fireEvent.click(button);
    expect(confirm).toHaveBeenCalledOnce();
  });

  it("refreshes a held worker when the matching short-list stream closes", async () => {
    noteRecordStream(LOOKUP_HOST_ID, true, true);
    const run = open(
      {
        ...QUIET,
        chats: [bot(), worker("w", "bot")],
        working: ["w"],
        turn: ["w"],
      },
      "short",
    );
    await waitFor(() => expect(run.held()).toEqual(["bot", "w"]));
    expect(run.readById()).toEqual(["w"]);

    await act(() => queryClient.invalidateQueries());
    expect(run.readById()).toEqual(["w"]);

    noteRecordStream(LOOKUP_HOST_ID, false, false);
    noteRecordStream("different-computer", true, true);
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(run.readById()).toEqual(["w", "w"]));
    const lists = run.computer.requests.filter(
      (request) => request.select?.kind === "without-agents",
    );
    expect(lists.at(-1)?.knownRevision).toMatchObject({ epoch: "short" });
    expect(run.held()).toEqual(["bot", "w"]);
    noteRecordStream("different-computer", false, false);
  });

  it("repolls only the short snapshot and refreshes named IDs after an unreadable frame", async () => {
    noteRecordStream(LOOKUP_HOST_ID, true, true);
    const run = open(
      { ...QUIET, chats: [bot()], working: ["w"], turn: ["w"] },
      "short",
    );
    await waitFor(() => {
      expect(chatLookupVerdict(run.session, "w", LOOKUP_HOST_ID)).toBe(
        "absent",
      );
    });
    const count = run.computer.requests.length;
    run.computer.answer = () => rowsAnswer({ chats: [worker("w", "bot")] });
    act(() => noteRecordListPositionLost(LOOKUP_HOST_ID));
    expect(run.computer.requests).toHaveLength(count);
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(run.held()).toEqual(["bot", "w"]));
    expect(run.computer.requests[count]).toMatchObject({
      knownRevision: null,
      select: { kind: "without-agents" },
    });
    expect(run.readById()).toEqual(["w", "w"]);
  });

  it.each([1, 3])(
    "reads a previously absent worker after a covered short snapshot at revision %i",
    async (revision) => {
      noteRecordStream(LOOKUP_HOST_ID, true, true);
      const run = open(
        { ...QUIET, chats: [bot()], working: ["w"], turn: ["w"] },
        "short",
      );
      await waitFor(() => {
        expect(chatLookupVerdict(run.session, "w", LOOKUP_HOST_ID)).toBe(
          "absent",
        );
      });
      const listedBot = bot();
      run.computer.list = () => ({
        kind: "snapshot",
        appliedSelect: "without-agents",
        publicationRedirectRevision: null,
        listStamp: { epoch: "short", revision, touchRevision: 0 },
        chats: [listedBot],
      });
      run.computer.answer = () => rowsAnswer({ chats: [worker("w", "bot")] });
      await act(() => queryClient.invalidateQueries());
      await waitFor(() => expect(run.held()).toEqual(["bot", "w"]));
      expect(run.readById()).toEqual(["w", "w"]);
    },
  );

  it("keeps the stopped browser driver's worker chain when the list goes short", async () => {
    const run = open(
      {
        ...QUIET,
        chats: [
          bot(),
          lookupRow("other-bot", { chatKind: "bot" }),
          worker("parent-worker", "bot"),
          worker("browser-driver", "parent-worker"),
        ],
      },
      "short",
    );
    const demand = wholeChatListDemand(run.session.store);
    await waitFor(() => expect(run.held()).toEqual(["bot", "other-bot"]));
    let release: () => void = () => undefined;
    act(() => {
      release = demand.acquire();
      recordFocusedChat(EPIC_ID, "other-bot");
    });
    await waitFor(() => expect(run.held()).toContain("idle"));
    run.showReader(<BrowserRecipient driver="browser-driver" />);
    expect(readings()["read:browser-recipient"]).toBe('"bot"');
    run.showReader(<BrowserRecipient driver={null} />);

    act(release);
    await waitFor(() => {
      expect(run.held()).toEqual([
        "bot",
        "browser-driver",
        "other-bot",
        "parent-worker",
      ]);
      expect(readings()["read:browser-recipient"]).toBe('"bot"');
    });
    run.showReader(null);
    expect(
      run.computer.requests.filter(({ select }) => select === undefined),
    ).toHaveLength(1);
  });

  it("does not send browser annotations to the last composer while the starter is still out", async () => {
    const run = open(
      {
        ...QUIET,
        chats: [
          bot(),
          lookupRow("other-bot", { chatKind: "bot" }),
          worker("parent-worker", "bot"),
          worker("browser-driver", "parent-worker"),
        ],
      },
      "short",
    );
    await waitFor(() => expect(run.held()).toEqual(["bot", "other-bot"]));
    const parent = Promise.withResolvers<void>();
    const answer = run.computer.answer;
    run.computer.answer = async (ids) => {
      if (ids.includes("parent-worker")) await parent.promise;
      return answer(ids);
    };
    act(() => recordFocusedChat(EPIC_ID, "other-bot"));
    run.showReader(<BrowserRecipient driver="browser-driver" />);
    expect(readings()["read:browser-recipient"]).toBe("null");
    await waitFor(() => expect(run.readById()).toContain("parent-worker"));
    const publish = run.session.holdMainFramesFrom((message) =>
      JSON.stringify(message).includes("apply-unlisted-chat-rows"),
    );
    try {
      parent.resolve();
      await waitFor(() =>
        expect(
          Object.values(run.session.store.getState().chatRecordRefs.byKey),
        ).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ chatId: "parent-worker" }),
          ]),
        ),
      );
      expect(run.held()).not.toContain("parent-worker");
      expect(readings()["read:browser-recipient"]).toBe("null");
    } finally {
      await act(async () => {
        publish();
        await run.session.flush();
      });
    }
    await waitFor(() =>
      expect(readings()["read:browser-recipient"]).toBe(JSON.stringify("bot")),
    );
  });

  it("offers the same browser driver and dashboard chat actions in both list modes", async () => {
    const scenario = {
      ...QUIET,
      chats: [
        bot(),
        { ...worker("displayed-worker", "bot"), title: "Browser driver" },
        worker("dashboard-result", "bot"),
      ],
    };
    const sample = async (mode: "whole" | "short") => {
      const run = open(scenario, mode);
      run.showReader(
        <>
          <BrowserDriverAction />
          <DashboardOpenAction />
        </>,
      );
      await waitFor(() => {
        expect(readings()["read:browser-driver-action"]).toBe(
          '"Browser driver"',
        );
        expect(readings()["read:dashboard-result-can-open"]).toBe("true");
      });
      if (mode === "short") {
        expect(run.readById().sort()).toEqual([
          "dashboard-result",
          "displayed-worker",
        ]);
      }
      return readings();
    };
    const whole = await sample("whole");
    close();
    expect(await sample("short")).toEqual(whole);
  });

  it("reads an archived worker named as a dashboard editor", async () => {
    const run = open(
      {
        ...QUIET,
        chats: [
          bot(),
          {
            ...worker("editor-worker", "bot"),
            title: "Chart editor",
            archived: true,
            archivedAt: 4,
          },
        ],
      },
      "short",
    );
    await waitFor(() => expect(run.held()).toEqual(["bot"]));
    run.showReader(<DashboardEditor />);
    await waitFor(() => {
      expect(readings()["read:dashboard-editor"]).toBe('"Chart editor"');
    });
    expect(run.readById()).toEqual(["editor-worker"]);
    expect(
      run.computer.requests.filter(({ select }) => select === undefined),
    ).toHaveLength(0);
  });

  it("reads a chat the viewer cannot see once, and shows nothing of it", async () => {
    const entry: Case = {
      name: "ghost",
      scenario: {
        ...QUIET,
        chats: [bot()],
        working: ["ghost"],
        turn: ["ghost"],
      },
      shows: {
        running: { status: "idle", working: false },
        strip: [],
        dashboard: [],
      },
      held: [],
    };
    const whole = await wholeScreen(entry);

    const run = open(entry.scenario, "short");
    noteRecordStream(LOOKUP_HOST_ID, true, true);
    await waitFor(() => {
      expect(chatLookupVerdict(run.session, "ghost", LOOKUP_HOST_ID)).toBe(
        "absent",
      );
    });
    // The list answering again asks nothing more of it.
    const lists = run.computer.requests.length;
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => {
      expect(run.computer.requests.length).toBeGreaterThan(lists);
    });

    expect(run.readById()).toEqual(["ghost"]);
    expect(readings()).toEqual(whole);
    expect(run.held()).not.toContain("idle");
  });
});
