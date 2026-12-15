import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  ChatRunSettings,
  OpenChatQueuedItem,
  OpenChatQueuedPromptItem,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { UsageSummaryResponse } from "@/hooks/usage-analytics/use-usage-summary-query";
import { ChatUsageDialog } from "@/components/chat/chat-usage-dialog";
import { AgentStopList } from "@/components/chat/chat-agent-stop-list";
import { QueuedMessagePanel } from "@/components/chat/queued-message-surface";
import { ChatSearchResultsView } from "@/components/chat-search/chat-search-results-view";
import { CourierQuoteStrip } from "@/components/courier/courier-quote-strip";
import { CourierReplyBar } from "@/components/courier/courier-reply-bar";
import { CourierChatScopeContext } from "@/components/courier/courier-chat-scope";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { HomeFocusTaskGroups } from "@/components/home-focus/home-focus-task-groups";
import type { HomeFocusRowActions } from "@/components/home-focus/home-focus-rows";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { SideTabHoverCardBody } from "@/components/layout/tabs/side-strip/side-tab-hover-card";
import { StripAgentGroup } from "@/components/layout/tabs/side-strip/strip-agent-group";
import type { StripAgent } from "@/components/layout/tabs/side-strip/strip-task-agents";
import type {
  StripGroupRow,
  StripTaskGroup,
} from "@/components/layout/tabs/side-strip/strip-task-group";
import { ArchiveBotDialog } from "@/components/task-bots/archive-bot-dialog";
import { UsageChatBreakdown } from "@/components/usage-analytics/usage-chat-breakdown";
import type { AgentRow } from "@/hooks/agent/use-agent-stop-controls";
import type { FocusAgentRow } from "@/lib/home-focus/focus-model";
import type { FocusTaskGroup } from "@/lib/home-focus/focus-task-groups";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { useChatUsageDialogStore } from "@/stores/chats/chat-usage-dialog-store";
import { setCourierReply } from "@/stores/courier/courier-reply-store";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureSessionHostClient,
  fixtureTreeSlice,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE MARKS ON LISTS, THE DOCK, REPLY QUOTES AND DIALOGS, in real Chrome.
 *
 * `?mode=inline` (the default) is one dark-theme gallery of the real
 * components, a section per surface (`[data-surface]`), over one open task:
 *
 * - `n20-hover-card`: the working agents on a task's hover card;
 * - `n21-strip-rows`: nested agent rows of the Activity view, with a prompt
 *   row and the layout editor's sample task (no epic);
 * - `n22-search-results`: chat and message rows of a search, of an open task
 *   and of a task not open here (`closed`);
 * - `n24-home-focus`: Home's task group of an open task, a chat with no stated
 *   surface (`unknown`) and a task not open here (`closed`);
 * - `d3-queued-chip`: the "received from" chip of a queued agent message, from
 *   chats of the task and from one it does not hold (`elsewhere`);
 * - `n32-active-dock`: the dock's active-agent rows;
 * - `b8-reply-bar`: the bar above the message box replying to a bot and to a
 *   person;
 * - `b9-quote-strip`: a reply's quote strip on a person's bubble quoting the
 *   bot (`block`, `sent-text`), a person (`message`), nothing (`null-target`),
 *   and on the bot's own bubble (`bot-side`);
 * - `e1-usage-table`: the Usage dialog's "By agent" table, with a chat the
 *   task holds no record for (`unrecorded`).
 *
 * `?mode=chat-usage` opens the real Chat usage dialog for the bot, from
 * outside the task's session as the app mounts it. `?mode=archive-bot` opens
 * the real Archive bot confirm with the bot, a thread and a worker working.
 */

const EPIC_ID = "mascot-lists-epic";
const CLOSED_EPIC_ID = "mascot-lists-closed-epic";
const HOST_ID = "mascot-lists-host";
const VIEWER_ID = "mascot-lists-viewer";

const BOT_ID = "bot-a";
const THREAD_ID = "thread-a";
const WORKER_ID = "worker-a";

const BOT_TITLE = "Release helper";
const THREAD_TITLE = "Changelog thread";
const WORKER_TITLE = "Test fixer";

const OWN_LOOK: ChatAppearance = {
  mark: { kind: "mascot", shape: "cat" },
  color: "#e5484d",
};

type Mode = "inline" | "chat-usage" | "archive-bot";

function modeOfPage(): Mode {
  const mode = new URLSearchParams(window.location.search).get("mode");
  if (mode === "chat-usage" || mode === "archive-bot") return mode;
  return "inline";
}

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function makeMeta(epicId: string): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: epicId,
      title: "Task",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "u",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: encodeBase64(Y.encodeStateVector(new Y.Doc())),
  };
}

function openSession(epicId: string): OpenedStoreForTest {
  const session = openFixtureSession({
    epicId,
    userId: null,
    meta: makeMeta(epicId),
    seedDoc: Y.encodeStateAsUpdate(new Y.Doc()),
  });
  handleHostIds.set(session, HOST_ID);
  return session;
}

function chatOf(
  id: string,
  title: string,
  kind: "bot" | "thread" | "agent",
  overrides: Parameters<typeof chatProjection>[1],
) {
  return chatProjection(id, {
    title,
    hostId: HOST_ID,
    userId: VIEWER_ID,
    chatKind: kind,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  });
}

const CHATS = [
  chatOf(BOT_ID, BOT_TITLE, "bot", { appearance: OWN_LOOK }),
  chatOf(THREAD_ID, THREAD_TITLE, "thread", {
    threadOf: BOT_ID,
    parentId: BOT_ID,
  }),
  chatOf(WORKER_ID, WORKER_TITLE, "agent", { parentId: BOT_ID }),
];

const SESSION = openSession(EPIC_ID);
SESSION.store.setState({
  hostTransportStatus: "open",
  snapshotLoaded: true,
  chats: {
    allIds: CHATS.map((chat) => chat.id),
    byId: Object.fromEntries(CHATS.map((chat) => [chat.id, chat])),
  },
  tree: fixtureTreeSlice(
    CHATS.map((chat) => ({
      id: chat.id,
      parentId: chat.parentId,
      title: chat.title,
      type: "chat",
      createdAt: 1,
      updatedAt: 1,
    })),
  ),
  chatRecordListAuthoritative: true,
});

useAuthStore
  .getState()
  .setSignedIn(
    { userId: VIEWER_ID, userName: "Viewer", email: "viewer@example.com" },
    { userId: VIEWER_ID, username: "Viewer" },
    [],
  );

recordNegotiatedHostMethods(HOST_ID, ["host.usage.summary"]);

__setAgentActivityStateForTests(
  {
    [EPIC_ID]: {
      working: [BOT_ID, THREAD_ID, WORKER_ID],
      turn: [BOT_ID, THREAD_ID, WORKER_ID],
    },
  },
  "local",
  "connected",
);

const USAGE_TOKENS = {
  uncachedInputTokens: 100,
  cacheReadInputTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 50,
};
const ZERO_SPLIT = { costUsd: 0, factCount: 0, tokenCount: 0 };

function usageBucket(chatId: string, knownCostUsd: number) {
  return {
    chatId,
    epicId: EPIC_ID,
    factCount: 2,
    tokens: USAGE_TOKENS,
    knownCostUsd,
    knownCacheSavingsUsd: 0,
    knownReasoningTokens: 0,
    costProvenance: "providerReported",
  } as const;
}

const UNRECORDED_ID = "unrecorded-chat";
const USAGE_BUCKETS = [
  usageBucket(BOT_ID, 4),
  usageBucket(THREAD_ID, 3),
  usageBucket(WORKER_ID, 2),
  usageBucket(UNRECORDED_ID, 1),
];

function chatUsageSummary(): UsageSummaryResponse {
  return {
    servedBy: "cloud",
    summary: {
      window: {
        timezone: "UTC",
        windowDays: 12,
        startAtInclusive: 0,
        endAtExclusive: 1,
      },
      epicId: EPIC_ID,
      chatId: BOT_ID,
      totals: {
        factCount: 1,
        tokens: USAGE_TOKENS,
        knownCostUsd: 0.42,
        knownCacheSavingsUsd: 0,
        knownReasoningTokens: 0,
        costProvenance: "providerReported",
        provenanceSplit: {
          providerReported: ZERO_SPLIT,
          modelPriced: ZERO_SPLIT,
          unpriced: ZERO_SPLIT,
        },
      },
      buckets: [],
      chatBuckets: [],
      hostBuckets: [],
      distinctEpicCount: 1,
      distinctChatCount: 1,
      outcomeBreakdown: {
        completed: 1,
        stopped: 0,
        interrupted: 0,
        abnormal_exit: 0,
      },
      usageCompletenessBreakdown: { measured: 1, partial: 0, absent: 0 },
      turnRows: [],
      turnRowsTruncated: false,
    },
    coverage: {
      pricedFactCount: 1,
      unpricedFactCount: 0,
      pricedTokenCount: 150,
      unpricedTokenCount: 0,
    },
  };
}

/** The task's tab on the canvas, which the dock and the strip rows act in. */
const VIEW_TAB = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const localHost = {
  hostId: HOST_ID,
  websocketUrl: "ws://127.0.0.1:9/rpc",
  version: "2.0.0",
  pid: 4343,
  systemHostName: "mascot-lists-fixture",
  displayName: "mascot-lists-fixture",
  availability: "available",
} as const;

const SIGN_IN_TOKEN = "mascot-lists-token";
const baseUser = createAuthenticatedUserFixture(undefined);
const fixtureUser = createAuthenticatedUserFixture({
  user: { ...baseUser.user, id: VIEWER_ID },
});

/** A signed-in window: its host requests carry a bearer the runner accepts. */
class SignedInRunnerHost extends MockRunnerHost {
  override validateAuthTokenIdentity(bearer: string) {
    return Promise.resolve(
      bearer === SIGN_IN_TOKEN
        ? { kind: "valid" as const, user: fixtureUser }
        : { kind: "rejected" as const },
    );
  }
}

const runnerHost = new SignedInRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

await runnerHost.tokenStore.signIn(
  { token: SIGN_IN_TOKEN, refreshToken: "mascot-lists-refresh" },
  credentialsIdentityFromAuthenticatedUser(fixtureUser),
);
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "mascot-lists-dock-quotes-dialogs",
  extra: { "host.usage.summary": () => chatUsageSummary() },
});
const sessionHostClient = createFixtureSessionHostClient({
  queryClient,
  requestId: () => "mascot-lists-session-request",
  bearerToken: SIGN_IN_TOKEN,
  handlers: {},
});

useSettingsStore.getState().setTheme("dark");

/** The same kind of case in every list: a bot, a thread and a worker. */
const KINDS = [
  { item: "bot", id: BOT_ID, title: BOT_TITLE },
  { item: "thread", id: THREAD_ID, title: THREAD_TITLE },
  { item: "worker", id: WORKER_ID, title: WORKER_TITLE },
] as const;

function Surface(props: {
  readonly name: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <section
      data-surface={props.name}
      className="flex w-full flex-col gap-1.5 rounded-lg border border-border p-3"
    >
      <h2 className="text-ui-xs tracking-wider text-muted-foreground uppercase">
        {props.name}
      </h2>
      {props.children}
    </section>
  );
}

function Item(props: {
  readonly name: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div data-item={props.name} className="flex w-full items-center text-ui-sm">
      {props.children}
    </div>
  );
}

function stripAgent(id: string, title: string): StripAgent {
  return {
    id,
    title,
    titleKind: "agent",
    status: "turn",
    kind: "running",
    since: 0,
  };
}

function plainRow(agent: StripAgent): StripGroupRow {
  return { agent, notification: null, prompt: null };
}

function stripGroup(
  epicId: string | null,
  rows: ReadonlyArray<StripGroupRow>,
): StripTaskGroup {
  return {
    tabId: VIEW_TAB,
    epicId,
    active: true,
    ghost: false,
    rows,
    more: 0,
    showAll: () => undefined,
    disclosure: null,
    undrawnNeedsYou: null,
  };
}

const PROMPT_FEED_ID = "host:approval-thread-a";

const PROMPT_NOTIFICATION: MergedNotificationRow = {
  feedId: PROMPT_FEED_ID,
  source: "host",
  sourceId: "approval-thread-a",
  createdAt: 1_000,
  readAt: null,
  title: "Approval requested",
  body: "Waiting for approval",
  payload: {
    kind: "approval",
    epicId: EPIC_ID,
    chatId: THREAD_ID,
    approvalId: "approval-thread-a",
    sessionId: undefined,
    artifactId: undefined,
  },
  secrets: null,
  hostKind: "approval.requested",
  appLocalKind: null,
  globalEntry: null,
  severity: "needs_action",
  outcome: null,
  resolvedAt: null,
  sourceRef: "approval-thread-a",
  originHostId: null,
  category: "task",
};

function StripRows(): ReactNode {
  return (
    <>
      {KINDS.map((kind) => (
        <Item key={kind.item} name={kind.item}>
          <div className="w-full max-w-80">
            <StripAgentGroup
              group={stripGroup(EPIC_ID, [
                plainRow(stripAgent(kind.id, kind.title)),
              ])}
              caption={null}
            />
          </div>
        </Item>
      ))}
      <Item name="prompt">
        <div className="w-full max-w-80">
          <StripAgentGroup
            group={stripGroup(EPIC_ID, [
              {
                agent: {
                  id: PROMPT_FEED_ID,
                  title: "Needs approval",
                  titleKind: "agent",
                  status: "waiting",
                  kind: "approval",
                  since: 0,
                },
                notification: PROMPT_NOTIFICATION,
                prompt: null,
              },
            ])}
            caption={null}
          />
        </div>
      </Item>
      <Item name="sample">
        <div className="w-full max-w-80">
          <StripAgentGroup
            group={stripGroup(null, [
              plainRow(stripAgent(BOT_ID, "Sample agent")),
            ])}
            caption={null}
          />
        </div>
      </Item>
    </>
  );
}

const SEARCH_TITLES = {
  bot: "Search bot",
  thread: "Search thread",
  worker: "Search worker",
  closed: "Search closed",
} as const;
const HIT_TITLES = {
  bot: "Hit bot",
  thread: "Hit thread",
  worker: "Hit worker",
  closed: "Hit closed",
} as const;
const SEARCH_CHATS = [
  { key: "bot", epicId: EPIC_ID, chatId: BOT_ID },
  { key: "thread", epicId: EPIC_ID, chatId: THREAD_ID },
  { key: "worker", epicId: EPIC_ID, chatId: WORKER_ID },
  { key: "closed", epicId: CLOSED_EPIC_ID, chatId: BOT_ID },
] as const;

function SearchResults(): ReactNode {
  return (
    <ChatSearchResultsView
      results={{
        chatMatches: SEARCH_CHATS.map((chat) => ({
          epicId: chat.epicId,
          ownerUserId: VIEWER_ID,
          chatId: chat.chatId,
          title: SEARCH_TITLES[chat.key],
          lifecycleState: "active",
          updatedAt: 1,
          titleHighlights: [],
          messageMatchCount: 0,
        })),
        messageMatches: SEARCH_CHATS.map((chat) => ({
          epicId: chat.epicId,
          ownerUserId: VIEWER_ID,
          chatId: chat.chatId,
          title: HIT_TITLES[chat.key],
          lifecycleState: "active",
          updatedAt: 1,
          matchCount: 1,
          best: {
            messageId: `${chat.key}-hit`,
            tier: "assistant",
            createdAt: 1,
            interAgent: false,
            truncated: false,
            snippet: { text: "a line of the chat", highlights: [] },
          },
          messages: [],
        })),
        chatNextCursor: null,
        messageNextCursor: null,
      }}
      loadingMore={false}
      loadMoreError={null}
      messagesSearched
      onOpen={() => undefined}
      onShowMoreChats={() => undefined}
      onShowMoreMessages={() => undefined}
      renderExpansion={() => null}
      taskTitles={new Map()}
    />
  );
}

function focusAgent(
  agentId: string,
  title: string,
  surface: FocusAgentRow["surface"],
): FocusAgentRow {
  return {
    agentId,
    title,
    surface,
    tier: "turn",
    parentId: null,
    hostId: HOST_ID,
    hostUnattributed: false,
    stoppable: true,
  };
}

function focusGroup(
  epicId: string,
  agents: ReadonlyArray<FocusAgentRow>,
): FocusTaskGroup {
  return {
    epicId,
    taskTitle: "Release",
    task: {
      epicId,
      taskTitle: "Release",
      mountedHere: true,
      agents,
      needsYou: false,
      stoppable: true,
    },
    prompts: [],
    agents,
    jobs: [],
    browsers: [],
    backgroundVisible: false,
  };
}

const HOME_ACTIONS: HomeFocusRowActions = {
  openPrompt: () => undefined,
  openAgent: () => undefined,
  openTask: () => undefined,
  openBackground: () => undefined,
  openBrowser: () => undefined,
  stopAgent: () => undefined,
  stopManagedCommand: () => undefined,
  stopping: new Set(),
};

function HomeFocus(): ReactNode {
  return (
    <ul className="m-0 flex w-full list-none flex-col p-0 @container">
      <HomeFocusTaskGroups
        entries={[
          {
            key: "open",
            group: focusGroup(EPIC_ID, [
              focusAgent(BOT_ID, BOT_TITLE, "chat"),
              focusAgent(THREAD_ID, THREAD_TITLE, "chat"),
              focusAgent(WORKER_ID, WORKER_TITLE, "chat"),
              focusAgent("unknown-agent", "Unknown surface", null),
            ]),
            stopAllHostLabel: null,
          },
          {
            key: "closed",
            group: focusGroup(CLOSED_EPIC_ID, [
              focusAgent(BOT_ID, "Closed task bot", "chat"),
            ]),
            stopAllHostLabel: null,
          },
        ]}
        actions={HOME_ACTIONS}
        disclosure={{ isExpanded: () => true, toggle: () => undefined }}
      />
    </ul>
  );
}

const QUEUE_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet-4-5",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

const QUEUE_CONTENT: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Please look at the failing test." }],
    },
  ],
};

const QUEUE_SENDERS = [
  { item: "bot", agentId: BOT_ID, name: "Sender bot" },
  { item: "thread", agentId: THREAD_ID, name: "Sender thread" },
  { item: "worker", agentId: WORKER_ID, name: "Sender worker" },
  { item: "elsewhere", agentId: "outside-agent", name: "Sender elsewhere" },
] as const;

function receivedItem(
  item: string,
  agentId: string,
  name: string,
): OpenChatQueuedPromptItem {
  return {
    kind: "prompt",
    queueItemId: `queue-${item}`,
    messageId: `queue-${item}-message`,
    message: { kind: "user", content: QUEUE_CONTENT, browserAnnotations: [] },
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId,
      displayName: name,
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    settings: QUEUE_SETTINGS,
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    delivery: "same_turn",
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

function ReceivedChip(props: {
  readonly items: ReadonlyArray<OpenChatQueuedItem>;
}): ReactNode {
  return (
    <div className="w-full max-w-md">
      <QueuedMessagePanel
        queue={{ status: "running", items: [...props.items] }}
        activeTurnStatus="running"
        canAct
        resumeRequested={false}
        keepPausedRequested={false}
        readOnly={false}
        editingQueueItemId={null}
        scrollRegionMaxHeightClass="max-h-96"
        separated={false}
        open
        onOpenChange={() => undefined}
        onPause={() => null}
        onResume={() => null}
        onEdit={() => undefined}
        onCancel={() => undefined}
        onAbortSteer={() => undefined}
        onReorder={() => undefined}
        onSteerNow={() => undefined}
      />
    </div>
  );
}

function agentRow(id: string, title: string): AgentRow {
  return { id, title, activity: "turn", hostId: HOST_ID };
}

function ActiveDock(): ReactNode {
  return (
    <div className="w-full max-w-md">
      <AgentStopList
        epicId={EPIC_ID}
        viewTabId={VIEW_TAB}
        self={agentRow("dock-self", "Dock self")}
        descendants={KINDS.map((kind) => agentRow(kind.id, kind.title))}
      />
    </div>
  );
}

setCourierReply(
  { hostId: HOST_ID, chatId: BOT_ID },
  {
    author: BOT_TITLE,
    text: "the quoted text",
    quoted: { kind: "block", blockId: "block-1" },
  },
);
setCourierReply(
  { hostId: HOST_ID, chatId: THREAD_ID },
  {
    author: "Viewer",
    text: "a person's message",
    quoted: { kind: "message", messageId: "message-1" },
  },
);

const COURIER_SCOPE = {
  taskId: EPIC_ID,
  chatId: BOT_ID,
  hostId: HOST_ID,
  botChatId: BOT_ID,
  botName: BOT_TITLE,
  botTitle: BOT_TITLE,
  canCreateThread: false,
} as const;

function QuoteStrips(): ReactNode {
  return (
    <CourierChatScopeContext value={COURIER_SCOPE}>
      <Item name="block">
        <CourierQuoteStrip
          side="person"
          author={BOT_TITLE}
          text="the bot's line"
          target={{ kind: "block", blockId: "block-1" }}
        />
      </Item>
      <Item name="sent-text">
        <CourierQuoteStrip
          side="person"
          author={BOT_TITLE}
          text="the bot's sent line"
          target={{
            kind: "sent-text",
            receiverAgentId: WORKER_ID,
            messageText: "the bot's sent line",
            repliedAt: 1,
          }}
        />
      </Item>
      <Item name="message">
        <CourierQuoteStrip
          side="person"
          author="Viewer"
          text="a person's line"
          target={{ kind: "message", messageId: "message-1" }}
        />
      </Item>
      <Item name="null-target">
        <CourierQuoteStrip
          side="person"
          author="Viewer"
          text="a line with no target"
          target={null}
        />
      </Item>
      <Item name="bot-side">
        <CourierQuoteStrip
          side="bot"
          author={BOT_TITLE}
          text="the bot's own bubble quote"
          target={{ kind: "block", blockId: "block-1" }}
        />
      </Item>
    </CourierChatScopeContext>
  );
}

function InlineGallery(): ReactNode {
  return (
    <div className="min-h-safe-dvh w-full bg-canvas p-4 text-canvas-foreground">
      <div className="flex w-full max-w-[720px] flex-col gap-3">
        <Surface name="n20-hover-card">
          <div className="w-full max-w-80">
            <SideTabHoverCardBody
              title="Release"
              epicId={EPIC_ID}
              badge={null}
              agents={{ turn: 3, background: 0, coverage: "covered" }}
            />
          </div>
        </Surface>
        <Surface name="n21-strip-rows">
          <StripRows />
        </Surface>
        <Surface name="n22-search-results">
          <SearchResults />
        </Surface>
        <Surface name="n24-home-focus">
          <HomeFocus />
        </Surface>
        <Surface name="d3-queued-chip">
          {QUEUE_SENDERS.map((sender) => (
            <Item key={sender.item} name={sender.item}>
              <ReceivedChip
                items={[receivedItem(sender.item, sender.agentId, sender.name)]}
              />
            </Item>
          ))}
        </Surface>
        <Surface name="n32-active-dock">
          <ActiveDock />
        </Surface>
        <Surface name="b8-reply-bar">
          <Item name="bot">
            <div className="w-full max-w-md">
              <CourierReplyBar hostId={HOST_ID} chatId={BOT_ID} />
            </div>
          </Item>
          <Item name="person">
            <div className="w-full max-w-md">
              <CourierReplyBar hostId={HOST_ID} chatId={THREAD_ID} />
            </div>
          </Item>
        </Surface>
        <Surface name="b9-quote-strip">
          <QuoteStrips />
        </Surface>
        <Surface name="e1-usage-table">
          <UsageChatBreakdown
            epicId={EPIC_ID}
            rows={USAGE_BUCKETS}
            chatTitles={new Map([[UNRECORDED_ID, "Unrecorded chat"]])}
          />
        </Surface>
      </div>
    </div>
  );
}

// The Chat usage dialog opens from the store, as the tab strip's menu does.
if (modeOfPage() === "chat-usage") {
  useChatUsageDialogStore.getState().open({
    hostId: HOST_ID,
    chatId: BOT_ID,
    chatTitle: BOT_TITLE,
    epicId: EPIC_ID,
    ownerUserId: VIEWER_ID,
  });
}

function ArchiveBotModal(): ReactNode {
  const bot = CHATS[0];
  return (
    <div className="min-h-safe-dvh w-full bg-canvas p-4 text-canvas-foreground">
      <EpicSessionContext value={SESSION}>
        <EpicSessionHostClientContext value={sessionHostClient}>
          <ArchiveBotDialog
            epicId={EPIC_ID}
            bot={bot}
            hostId={HOST_ID}
            last={false}
            onOpenChange={() => undefined}
            onArchived={() => undefined}
            returnFocusTo={null}
            onFocusReturnComplete={undefined}
            onPresent={undefined}
          />
        </EpicSessionHostClientContext>
      </EpicSessionContext>
    </div>
  );
}

function ChatUsageModal(): ReactNode {
  // Mounted outside the task's session, as the app mounts it at its root.
  return (
    <div className="min-h-safe-dvh w-full bg-canvas p-4 text-canvas-foreground">
      <ChatUsageDialog />
    </div>
  );
}

export function MascotListsDockQuotesDialogsFixture(): ReactNode {
  const mode = modeOfPage();
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <EpicViewTabContext value={VIEW_TAB}>
          <TabHostContext value={HOST_ID}>
            {mode === "inline" ? <InlineGallery /> : null}
            {mode === "archive-bot" ? <ArchiveBotModal /> : null}
          </TabHostContext>
        </EpicViewTabContext>
      </EpicSessionContext>
      {mode === "chat-usage" ? <ChatUsageModal /> : null}
    </FixtureProviders>
  );
}

mountFixturePage(() => <MascotListsDockQuotesDialogsFixture />);
