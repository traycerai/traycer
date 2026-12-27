/**
 * One task, shown from the whole chat list and from a list that leaves the
 * workers out and serves them by id. Every reader of the task's chats must say
 * the same of both, so a worker nothing names may go unheld and no other may.
 */
import type { ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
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
  useOpenTaskChatRows,
} from "@/components/task-bots/task-panel/use-task-bots";
import { useEpicSyncChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { useHoldTaskChats } from "@/hooks/chats/use-hold-task-chats";
import { useEpicActivityStatus } from "@/hooks/epic/use-epic-activity-status";
import { useAgentStatuses } from "@/hooks/factory-dashboard/use-agent-statuses";
import {
  listAnswer,
  LOOKUP_EPIC_ID,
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
import { chatLookupVerdict } from "@/lib/chats/ensure-chats-held";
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

const EPIC_ID = LOOKUP_EPIC_ID;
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

/** The task's list, the owner of its reads by id, and every reader. */
function Screen(props: { readonly session: OpenedStoreForTest }): ReactNode {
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
    </>
  );
}

/** Every reader's answer now, by the reader's name. */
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
}

/** A fresh session of the task on a computer that serves it `list`. */
function open(scenario: Scenario, list: "whole" | "short"): Run {
  signInLookupViewer(LOOKUP_VIEWER);
  negotiateChatList(17);
  const table = [...scenario.chats, IDLE];
  const computer = lookupComputer(LOOKUP_VIEWER);
  computer.list = () =>
    listAnswer(
      list === "whole"
        ? table
        : table.filter((row) => row.chatKind !== "agent"),
    );
  computer.answer = (ids) =>
    rowsAnswer({
      chats: table.filter((row) => ids.includes(row.chatId)),
      absent: ids.filter((id) => !table.some((row) => row.chatId === id)),
    });
  runtime.computer = computer;
  const session = openLookupSession();
  session.store.setState({ permissionRole: "editor" });
  __getOpenEpicRegistryForTests().acquire(EPIC_ID, () => session);
  handleHostIds.set(session, LOOKUP_HOST_ID);
  feed(scenario);
  render(
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={session}>
        <EpicSessionHostClientContext.Provider value={computer.client}>
          <Screen session={session} />
        </EpicSessionHostClientContext.Provider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>,
  );
  return {
    session,
    computer,
    held: () => [...session.store.getState().chats.allIds].sort(),
    readById: () =>
      computer.requests.flatMap((params) =>
        params.select?.kind === "ids" ? params.select.ids : [],
      ),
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
  resetNegotiatedManifests();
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
  it.each(CASES)("shows the same when $name", async (entry) => {
    const whole = await wholeScreen(entry);

    const run = open(entry.scenario, "short");
    await waitFor(() => {
      expect(readings()).toEqual(whole);
      expect(run.held()).toEqual(expect.arrayContaining([...entry.held]));
    });
    expect(run.held()).not.toContain("idle");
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
