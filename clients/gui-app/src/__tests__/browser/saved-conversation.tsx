import { useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import type {
  ChatEvent,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";
import { ChatMessages } from "@/components/chat/chat-messages";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import { pairCourierReactions } from "@/components/courier/courier-reaction-pairing";
import {
  CourierReactionsContext,
  type CourierReactionsValue,
} from "@/components/courier/courier-reactions-context";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { ChatTitleKindContext } from "@/lib/bots-in-tasks/chat-title-kind-context";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
} from "@/stores/chats/rendered-messages";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import { setInstanceLive } from "./chat-scroll-model-support";
import { createPageQueryClient } from "./page-query-client";
import { SAVED_CONVERSATION_VIEWER_ID } from "./saved-conversation-messages";
import { useSettingsStore } from "@/stores/settings/settings-store";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

const EPIC_ID = "saved-conversation-epic";
const CHAT_ID = "saved-conversation-chat";
const HOST_ID = "saved-conversation-host";
const VIEW_TAB_ID = "saved-conversation-tab";
const INSTANCE_ID = "saved-conversation-instance";

const PARAMS = new URLSearchParams(window.location.search);
useSettingsStore
  .getState()
  .setTheme(PARAMS.get("theme") === "light" ? "light" : "dark");
const queryClient = createPageQueryClient();
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "saved-conversation",
  extra: {},
});

const DISPLAY_CONTEXT: RenderedMessagesDisplayContext = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    senderLabel: "Claude",
    providerLabel: "Claude Code",
    modelLabel: "Sonnet",
  }),
  resolveAgentReasoningLabel: () => null,
  resolveAgentServiceTierLabel: () => null,
  contentBlocksPreview: () => "",
};

interface SavedConversationProps {
  readonly botName: string;
  readonly kind: ChatTitleKind;
  readonly messages: ReadonlyArray<Message>;
  readonly events?: readonly ChatEvent[];
  readonly hidden: HiddenChat | null;
  /** The bot's workers in the task, by id. */
  readonly workers?: Readonly<Record<string, string>>;
}

/**
 * How the app hides a chat: `kept` leaves its box laid out (another tab of its
 * pane), `collapsed` takes the box away (another task).
 */
export type HiddenChat = "kept" | "collapsed";

function makeMeta() {
  return {
    epicLight: {
      id: EPIC_ID,
      title: "Task",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open" as const,
      createdAt: 0,
      updatedAt: 0,
      createdBy: "u",
      version: "1",
    },
    permissionRole: "editor" as const,
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
  };
}

function Conversation(props: SavedConversationProps): ReactNode {
  const { botName, messages, hidden } = props;
  const detailed = PARAMS.get("detailed") === "1";
  const rendered = useRenderedMessages(
    {
      messages,
      events: props.events ?? [],
      rowContext: {},
      setupCardWindows: [],
      pendingUserMessages: [],
      withdrawnMessageId: null,
      liveAssistantMessage: null,
      activeTurn: null,
      runStatus: "idle",
      epicId: EPIC_ID,
      ownerId: CHAT_ID,
      ownerKind: "chat",
      viewTabId: VIEW_TAB_ID,
    },
    DISPLAY_CONTEXT,
  );
  const subagentDrillIn = useSubagentDrillIn(true);
  const reactions = useMemo(() => pairCourierReactions(rendered), [rendered]);
  const value = useMemo<CourierReactionsValue>(
    () => ({
      reactions,
      viewerUserId: SAVED_CONVERSATION_VIEWER_ID,
      react: null,
    }),
    [reactions],
  );
  useLayoutEffect(() => {
    setInstanceLive(INSTANCE_ID, true);
    return () => setInstanceLive(INSTANCE_ID, false);
  }, []);
  return (
    <CourierSkinContext value={!detailed}>
      <CourierReactionsContext value={value}>
        <div
          className="flex min-h-0 flex-1 flex-col"
          data-chat-keyboard-scroll-scope=""
          data-active="true"
          data-testid="chat-tile"
          style={{
            visibility: hidden === "kept" ? "hidden" : undefined,
            display: hidden === "collapsed" ? "none" : undefined,
          }}
        >
          <TileMinimapScope tileInstanceId={INSTANCE_ID}>
            <CourierConversationScope
              taskId={EPIC_ID}
              chatId={CHAT_ID}
              sessionHostId={HOST_ID}
              messageInput
              loaded
              messages={rendered}
              transcriptWindow={null}
            >
              <ChatMessages
                taskTitle={botName}
                taskId={CHAT_ID}
                epicId={EPIC_ID}
                hostId={null}
                payerHostId={null}
                messages={rendered}
                transcriptWindow={null}
                onVisibleOrdinalRangeChange={() => undefined}
                onFindReadOrdinalChange={() => undefined}
                baselineEpoch={0}
                hydrationSequence={0}
                coldRewrittenMessageIds={new Set()}
                backgroundItems={undefined}
                getMessageActions={() => null}
                nextStepActions={null}
                instanceId={INSTANCE_ID}
                visible={hidden === null}
                systemOverlayActive={false}
                scrollRequest={null}
                onScrollRequestSettled={null}
                onReaderMoved={null}
                layoutHandleRef={null}
                composerOverlayHeight={0}
                subagentDrillIn={subagentDrillIn}
              />
            </CourierConversationScope>
          </TileMinimapScope>
        </div>
      </CourierReactionsContext>
    </CourierSkinContext>
  );
}

function openSession({
  botName,
  kind,
  workers = {},
}: SavedConversationProps): OpenedStoreForTest {
  const session = openFixtureSession({
    epicId: EPIC_ID,
    userId: null,
    context: makeMeta(),
  });
  handleHostIds.set(session, HOST_ID);
  session.store.setState({
    chats: {
      allIds: [CHAT_ID, ...Object.keys(workers)],
      byId: {
        ...Object.fromEntries(
          Object.entries(workers).map(([id, title]) => [
            id,
            chatProjection(id, {
              title,
              hostId: HOST_ID,
              userId: SAVED_CONVERSATION_VIEWER_ID,
              parentId: CHAT_ID,
            }),
          ]),
        ),
        [CHAT_ID]: chatProjection(CHAT_ID, {
          title: botName,
          hostId: HOST_ID,
          userId: SAVED_CONVERSATION_VIEWER_ID,
          chatKind: kind === "agent" ? "agent" : "bot",
          createdAt: 1,
          updatedAt: 1,
        }),
      },
    },
  });
  return session;
}

/**
 * A saved conversation of a bot or a worker, drawn whole by the real
 * transcript: `?detailed=1` gives the Detailed view, `?theme=light` the light
 * theme.
 */
export function SavedConversation(props: SavedConversationProps): ReactNode {
  const [session] = useState(() => openSession(props));
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={session}>
        <EpicViewTabContext value={VIEW_TAB_ID}>
          <TabHostContext value={HOST_ID}>
            <ChatTitleKindContext value={props.kind}>
              <div className="flex h-safe-dvh w-full flex-col bg-canvas text-canvas-foreground">
                <Conversation {...props} />
              </div>
            </ChatTitleKindContext>
          </TabHostContext>
        </EpicViewTabContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}
