import {
  botMentionHostClientMock,
  emptyBotMentionHostListsMock,
} from "@/components/bots/__tests__/bot-mention-host-test-support";
import { StrictMode, type ReactElement } from "react";
import { cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BotTestRunnerHost } from "@/components/bots/__tests__/bot-test-runner-host";
import { create, type StoreApi, type UseBoundStore } from "zustand";
import { vi } from "vitest";
import {
  HostClient,
  type HostRequester,
} from "@traycer-clients/shared/host-client/host-client";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  BotConversationSendRequest,
  BotThreadSummary,
} from "@traycer/protocol/host/bot/conversation-schemas";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import {
  negotiateBotSend,
  resetBotFailedRequestSupport,
  signInViewer,
  VIEWER_USER_ID,
} from "@/components/bots/__tests__/bot-failed-request-test-support";
import { ChatExpansionTestProviders } from "@/components/chat/__tests__/chat-expansion-test-providers";
import { TooltipProvider } from "@/components/ui/tooltip";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import type {
  BotActivity,
  BotSessionActivity,
} from "@/hooks/bots/use-bot-activity";
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import type { OpenSettingsModalOpts } from "@/stores/tabs/system-overlay-types";
import { resetHostDirectoryRows } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { emptyTranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";
import { BotChannelView } from "@/components/bots/bot-channel-view";
import type { BotOpenThread } from "@/stores/bots/bot-open-thread-store";
import { useBotDraftsStore } from "@/stores/bots/bot-drafts-store";
import type { BotMemberResolver } from "@/lib/bots/bot-member-names";
import { boxInput } from "@/components/bots/__tests__/bot-box-test-support";

type ChannelTranscriptState = Pick<
  ChatSessionState,
  | "snapshotLoaded"
  | "messages"
  | "events"
  | "transcriptRowContext"
  | "transcriptDerived"
  | "pendingUserMessages"
  | "queue"
  | "turnInProgress"
  | "messageDelivery"
  | "liveAssistantMessage"
  | "activeTurn"
  | "pendingApprovals"
  | "pendingFileEditApprovals"
  | "pendingInterviews"
  | "runStatus"
  | "transcriptWindow"
  | "transcriptBaselineEpoch"
  | "transcriptHydrationSequence"
  | "coldRewrittenMessageIds"
  | "backgroundItems"
  | "reportVisibleTranscriptRange"
  | "requestFindReadOrdinal"
  | "requestTranscriptOrdinal"
  | "holdTranscriptOrdinal"
>;

const mocks = vi.hoisted(() => ({
  channelHandle: null as ChatSessionStoreHandle | null,
  threadHandle: null as ChatSessionStoreHandle | null,
  client: null as HostRequester<HostRpcRegistry> | null,
  /** The client of the host that runs the bot, which takes an Update. */
  boundClient: null as HostRequester<HostRpcRegistry> | null,
  threads: [] as BotThreadSummary[],
  billingAdmin: false,
  openSettings: vi.fn<(opts: OpenSettingsModalOpts) => void>(),
}));

export { mocks };

vi.mock(
  "@/hooks/host/use-host-client-for-host-id",
  () => botMentionHostClientMock,
);
vi.mock(
  "@/hooks/bots/use-environment-host-lists-query",
  () => emptyBotMentionHostListsMock,
);

vi.mock("@/hooks/sandboxes/use-team-billing-admin", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-team-billing-admin")
  >()),
  useTeamBillingAdmin: (teamId: string | null) =>
    teamId !== null && mocks.billingAdmin,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/registries/chat-session-registry")
  >()),
  // The channel reads its own session; a thread's has rows where a case
  // gives it some.
  useChatSessionHandleForContainer: (
    _botId: string,
    chatId: string,
  ): ChatSessionStoreHandle | null => {
    if (chatId === CHANNEL_ID) return mocks.channelHandle;
    return chatId === THREAD_ID ? mocks.threadHandle : null;
  },
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => mocks.client,
}));
// The app's host binding names a client per host; here only the host that
// runs the bot has one.
vi.mock("@/lib/host/binding-host-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/binding-host-client")>()),
  resolveNamedHostClient: (_binding: unknown, hostId: string) =>
    hostId === BOUND_HOST_ID ? mocks.boundClient : null,
}));
vi.mock("@/hooks/host/use-host-supports-method", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-supports-method")
  >()),
  useHostMethodSupport: () => true,
}));
vi.mock("@/components/epic-tabs/pane-visibility-context", () => ({
  usePaneVisible: () => true,
  usePaneFocused: () => true,
  usePaneFocusProbe: () => () => true,
}));
vi.mock("@/hooks/bots/use-bot-conversation-list-query", () => ({
  useBotConversationListQuery: () => ({
    data: {
      conversations: channelState.listedConversationIds.map(
        (conversationId) => ({
          conversationId,
        }),
      ),
    },
    isError: false,
    refetch: vi.fn(),
  }),
}));
vi.mock("@/hooks/bots/use-bot-thread-list-query", () => ({
  useBotThreadListQuery: () => ({
    data: { threads: mocks.threads, threadAnchors: null },
    isError: false,
    refetch: vi.fn(),
  }),
}));
vi.mock("@/hooks/notifications/use-notification-indicators-query", () => ({
  useNotificationIndicators: () => ({ epics: {}, chats: {} }),
}));
vi.mock(
  "@/hooks/notifications/use-notification-mark-entity-read-mutation",
  () => ({
    useNotificationMarkEntityRead: () => ({ mutate: vi.fn() }),
  }),
);
vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  useGuiHarnessCatalogForClient: () => ({ harnesses: [] }),
}));
vi.mock("@/hooks/chats/use-chat-locate-row", () => ({
  useChatLocateRow: () => null,
  useChatLocateRowAnswer: () => ({ status: "waiting" }),
}));
// Opening Settings is the router's; the providers focus it sets is real.
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: mocks.openSettings }),
}));
vi.mock("@/hooks/bots/use-bot-activity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/bots/use-bot-activity")>()),
  useBotActivity: () => activityStore((state) => state.activity),
}));
vi.mock("@/components/chat/chat-messages", async () => {
  const { ChatExpansionTestProviders: Providers } =
    await import("@/components/chat/__tests__/chat-expansion-test-providers");
  const { use } = await import("react");
  const { ChatMessage } = await import("@/components/chat/chat-message");
  const { ChatTimelineHeaderContext } =
    await import("@/components/chat/chat-timeline-header-context");
  const noBackgroundToolBlockIds: ReadonlySet<string> = new Set();
  return {
    ChatMessages: (props: {
      messages: ReadonlyArray<ChatMessageModel>;
      instanceId: string;
    }) => (
      <Providers tileInstanceId={props.instanceId}>
        <div data-testid="chat-messages-stub">
          {use(ChatTimelineHeaderContext)}
          {props.messages.map((message) => (
            <ChatMessage
              key={message.id}
              message={message}
              actions={null}
              backgroundToolBlockIds={noBackgroundToolBlockIds}
              nextStepActions={null}
            />
          ))}
        </div>
      </Providers>
    ),
  };
});

/** What the bot is doing, as the scripted `useBotActivity` reads it. */
export const activityStore = create<{ activity: BotActivity | null }>()(() => ({
  activity: null,
}));

export const BOT_ID = "bot_01ARZ3NDEKTSV4RRFFQ69G5FAV";
/** The host serving the tab, which takes the sends. */
export const HOST_ID = "host-tab";
export const CHANNEL_ID = "conversation-channel";
export const THREAD_ID = "thread-1";
export const POST_ID = "post-1";
export const POST_REQUEST = "req-post";
export const POST_TEXT = "Is CI green?";

export const TEAMMATE_USER_ID = "user-teammate";
/** The host that runs the bot: another host than the one serving the tab. */
export const BOUND_HOST_ID = "host-runs-bot";

export const channelState: {
  sent: ReadonlyArray<BotConversationSendRequest>;
  boundHostId: string | null;
  heldSends: Promise<void> | null;
  refuseSends: boolean;
  answerThreadId: string | null;
  ensured: ReadonlyArray<string>;
  listedConversationIds: ReadonlyArray<string>;
  namedConversationId: string;
} = {
  sent: [],
  boundHostId: BOUND_HOST_ID,
  heldSends: null,
  refuseSends: false,
  answerThreadId: null,
  ensured: [],
  listedConversationIds: [CHANNEL_ID],
  namedConversationId: CHANNEL_ID,
};

const resolveMember: BotMemberResolver = (userId) =>
  userId === TEAMMATE_USER_ID
    ? { displayName: "Tess Teammate", avatarUrl: null }
    : null;

export function textDoc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

/** `senderUserId`'s post in the channel, its request open. */
export function memberPost(senderUserId: string): Message {
  return {
    role: "user",
    messageId: POST_ID,
    sender: { type: "user", userId: senderUserId },
    message: {
      kind: "user",
      content: textDoc(POST_TEXT),
      browserAnnotations: [],
    },
    timestamp: 1_000,
    sessionAnchor: null,
    conversationRequest: {
      requestId: POST_REQUEST,
      resolvedAt: null,
      resolvedByMessageId: null,
    },
  };
}

export const SECOND_REQUEST = "req-second";
export const SECOND_TEXT = "Did the nightly run?";

/** The viewer's later post in the channel, its request open too. */
export function secondPost(): Message {
  return {
    role: "user",
    messageId: "post-2",
    sender: { type: "user", userId: VIEWER_USER_ID },
    message: {
      kind: "user",
      content: textDoc(SECOND_TEXT),
      browserAnnotations: [],
    },
    timestamp: 1_500,
    sessionAnchor: null,
    conversationRequest: {
      requestId: SECOND_REQUEST,
      resolvedAt: null,
      resolvedByMessageId: null,
    },
  };
}

/** The thread `senderUserId`'s post opened. */
export function postThread(senderUserId: string): BotThreadSummary {
  return {
    threadId: THREAD_ID,
    conversationId: CHANNEL_ID,
    sessionChatId: "session-1",
    anchor: {
      messageId: POST_ID,
      requestId: POST_REQUEST,
      senderUserId,
      sentAt: 1_000,
      resolvedAt: null,
      excerpt: null,
    },
    replyCount: 1,
    lastReplyAt: 2_000,
    openRequestCount: 1,
    costUsd: null,
  };
}

export function sessionOn(
  state: "failed" | "parked",
  requestId: string | null,
): BotSessionActivity {
  return { state, startedAt: 1_000, step: null, requestId, reason: null };
}

export function failedOn(requestId: string): BotSessionActivity {
  return sessionOn("failed", requestId);
}

/** The bot's trunk failed answering `requestId`. */
export function trunkFailedOn(requestId: string): BotActivity {
  return { trunk: failedOn(requestId), threads: {} };
}

export function createChannelStore(
  messages: ReadonlyArray<Message>,
): UseBoundStore<StoreApi<ChannelTranscriptState>> {
  return create<ChannelTranscriptState>()(() => ({
    snapshotLoaded: true,
    messages,
    events: [],
    transcriptRowContext: {},
    transcriptDerived: null,
    pendingUserMessages: [],
    queue: { status: "idle", items: [] },
    turnInProgress: undefined,
    messageDelivery: null,
    liveAssistantMessage: null,
    activeTurn: null,
    pendingApprovals: [],
    pendingFileEditApprovals: [],
    pendingInterviews: [],
    runStatus: "idle",
    transcriptWindow: emptyTranscriptWindow(),
    transcriptBaselineEpoch: 0,
    transcriptHydrationSequence: 0,
    coldRewrittenMessageIds: new Set<string>(),
    backgroundItems: undefined,
    reportVisibleTranscriptRange: vi.fn(),
    requestFindReadOrdinal: vi.fn(),
    requestTranscriptOrdinal: vi.fn(),
    holdTranscriptOrdinal: () => () => undefined,
  }));
}

export const onOpenThread = vi.fn<(open: BotOpenThread | null) => void>();

/** The tab's host client, over a messenger whose `bot.conversation.send` records what it is asked. */
function hostClientRecordingSends(): HostRequester<HostRpcRegistry> {
  const queryClient = new QueryClient();
  let seq = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `request-${String(++seq)}`,
    handlers: {
      "bot.conversation.send": (params) => {
        channelState.sent = [...channelState.sent, params];
        if (channelState.refuseSends) {
          return Promise.reject(new Error("host refused the retry"));
        }
        const hold = channelState.heldSends;
        const response = {
          messageId: "message-new",
          requestId: "req-new",
          delivery: hold === null ? ("written" as const) : ("queued" as const),
          threadId: channelState.answerThreadId,
        };
        return hold === null
          ? Promise.resolve(response)
          : hold.then(() => response);
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockRemoteHostEntry.hostId ? mockRemoteHostEntry : null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return spine.createRequester(mockRemoteHostEntry);
}

/** The bot's host's client, over a messenger whose `providers.ensurePack` records the provider. */
function boundHostClientRecordingUpdates(): HostRequester<HostRpcRegistry> {
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "request-update",
    handlers: {
      "providers.ensurePack": (params) => {
        channelState.ensured = [...channelState.ensured, params.providerId];
        return Promise.resolve({ managedInstallState: null });
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    findHostById: (hostId) =>
      hostId === mockRemoteHostEntry.hostId ? mockRemoteHostEntry : null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return spine.createRequester(mockRemoteHostEntry);
}

/** The channel with `post` in it, the viewer's own unless a case says otherwise. */
export function mountChannel(
  openThread: BotOpenThread | null,
  post: Message,
): void {
  mountChannelWith(openThread, [post]);
}

export function mountChannelWith(
  openThread: BotOpenThread | null,
  posts: ReadonlyArray<Message>,
): () => void {
  mocks.channelHandle = {
    store: createChannelStore(posts),
  } as ChatSessionStoreHandle;
  // One client for the mount, as the app has: a rerender keeps its cache.
  const queryClient = new QueryClient();
  const tree = (): ReactElement => (
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <BotTestRunnerHost>
          <TooltipProvider>
            <ChatExpansionTestProviders tileInstanceId="tile-1">
              <BotChannelView
                tiles={null}
                botId={BOT_ID}
                hostId={HOST_ID}
                boundHostId={channelState.boundHostId}
                boundHostEpoch={1}
                botTitle="Release Bot"
                directive={null}
                appConversationChatId={channelState.namedConversationId}
                trunkChatId="trunk-chat"
                onOpenTurn={vi.fn()}
                landOn={null}
                openMemory={null}
                onOpenMemory={vi.fn()}
                environmentId="env-1"
                botNameOf={() => null}
                environmentBots={null}
                openExchange={null}
                exchangeRail={{ open: () => undefined, close: () => undefined }}
                resolveMember={resolveMember}
                tasks={[]}
                surfaceActions={null}
                openThread={openThread}
                onOpenThread={onOpenThread}
                setupHistory={null}
              />
            </ChatExpansionTestProviders>
          </TooltipProvider>
        </BotTestRunnerHost>
      </QueryClientProvider>
    </StrictMode>
  );
  const view = render(tree());
  return () => view.rerender(tree());
}

export function channelBox(): HTMLElement {
  return boxInput("Message Release Bot");
}

export function resetChannelFixture(): void {
  channelState.listedConversationIds = [CHANNEL_ID];
  channelState.namedConversationId = CHANNEL_ID;
  channelState.sent = [];
  channelState.boundHostId = BOUND_HOST_ID;
  channelState.heldSends = null;
  channelState.refuseSends = false;
  channelState.answerThreadId = null;
  onOpenThread.mockClear();
  mocks.openSettings.mockClear();
  useProvidersFocusStore.getState().clearFocusHarnessId();
  mocks.threads = [];
  mocks.billingAdmin = false;
  activityStore.setState({ activity: null });
  mocks.client = hostClientRecordingSends();
  channelState.ensured = [];
  mocks.boundClient = boundHostClientRecordingUpdates();
  // A host that can retry and replace, and a viewer who wrote the post.
  negotiateBotSend(HOST_ID, { major: 1, minor: 1 });
  signInViewer(VIEWER_USER_ID);
}

export function cleanupChannelFixture(): void {
  // What a box held unsent is kept under the bot, past its view.
  useBotDraftsStore.setState({ answers: {}, threadBoxes: {} });
  cleanup();
  resetHostDirectoryRows();
  resetBotFailedRequestSupport();
  mocks.channelHandle = null;
  mocks.threadHandle = null;
  mocks.client = null;
  mocks.boundClient = null;
}
