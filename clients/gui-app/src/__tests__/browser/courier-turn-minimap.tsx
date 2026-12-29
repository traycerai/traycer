import { useCallback, useLayoutEffect, useState } from "react";
import type { ReactNode } from "react";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { ChatMessages } from "@/components/chat/chat-messages";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { ThemeProvider } from "@/providers/theme-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import { setInstanceLive } from "./chat-scroll-model-support";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * THE TURN MINIMAP IN A BOT'S BUBBLE VIEW, in real Chrome.
 *
 * The real `ChatMessages` list under the bubble view's skin, in a bot's
 * conversation, over thirty exchanges: the person's message, then the bot's
 * reply. The rail, its list card and the jump are the product's own.
 */

const EPIC_ID = "courier-turn-minimap-epic";
const CHAT_ID = "courier-turn-minimap-chat";
const HOST_ID = "courier-turn-minimap-host";
const VIEW_TAB_ID = "courier-turn-minimap-tab";
const INSTANCE_ID = "courier-turn-minimap-instance";
const VIEWER_ID = "courier-turn-minimap-viewer";
const BOT_NAME = "Release helper";
const EXCHANGES = 30;
const PARAMS = new URLSearchParams(window.location.search);
/**
 * `?long=1`: every third question is a multi-line paragraph so the person's
 * bubbles fill the reading column when the pane is narrow.
 */
const LONG_QUESTIONS = PARAMS.get("long") === "1";
/** `?events=1`: a trigger's event arrives after every reply. */
const SERVICE_EVENTS = PARAMS.get("events") === "1";
const MINIMAP_SIDE = PARAMS.get("side");
if (MINIMAP_SIDE === "left" || MINIMAP_SIDE === "right") {
  useLayoutStore.getState().setArrangement({
    ...useLayoutStore.getState().arrangement,
    minimapSide: MINIMAP_SIDE,
  });
}

function questionContent(exchange: number): string {
  const lead = `Question ${String(exchange)}: can you check the notes for the ${String(exchange)}th package?`;
  if (!LONG_QUESTIONS || exchange % 3 !== 2) return lead;
  return `${lead} Please compare the migration steps against the previous release, confirm that every changed dependency is listed in the changelog, and flag any breaking default or removed option before we cut the candidate build.`;
}

function toolSegment(id: string, message: string): ToolSegment {
  return {
    id,
    kind: "tool",
    toolName: "mcp__traycer_a2a__traycer_send_message",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message,
      responseId: `${id}-response`,
      expectReply: false,
    },
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    status: "completed",
    isStreaming: false,
    endState: null,
    stopped: false,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    startedAt: 1,
    durationMs: null,
    parentId: null,
  };
}

function serviceEvent(exchange: number, at: number): ChatMessage {
  const title = `Checkout error ${String(exchange)}`;
  return {
    ...makeMessageAt(EXCHANGES * 2 + exchange, "user", at),
    content: `What to do with each event: Look into it.\n\n- ${title}`,
    externalMessage: {
      sender: { displayName: null, provider: "sentry" },
      replyable: false,
      late: false,
      event: {
        title,
        url: null,
        reference: `CHECKOUT-${String(exchange)}`,
        facts: ["New issue"],
        triggers: [],
        batch: null,
      },
    },
  };
}

function conversation(): ChatMessage[] {
  const rows: ChatMessage[] = [];
  for (let exchange = 0; exchange < EXCHANGES; exchange += 1) {
    const at = 1_000 + exchange * 100;
    rows.push({
      ...makeMessageAt(exchange * 2, "user", at),
      content: questionContent(exchange),
    });
    rows.push({
      ...makeMessageAt(exchange * 2 + 1, "assistant", at + 10),
      completedAt: at + 20,
      persistentMessageId: `record-${String(exchange * 2 + 1)}`,
      segments: [
        toolSegment(
          `send-${String(exchange)}`,
          `Answer ${String(exchange)}: the notes for that package are consistent with the changelog, and nothing in them needs a follow-up from you.`,
        ),
      ],
    });
    if (SERVICE_EVENTS) rows.push(serviceEvent(exchange, at + 30));
  }
  return rows;
}

function makeMeta(): EarlyMetaEpic {
  return {
    epicLight: {
      id: EPIC_ID,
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
  };
}

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  context: makeMeta(),
});
handleHostIds.set(SESSION, HOST_ID);
SESSION.store.setState({
  chats: {
    allIds: [CHAT_ID],
    byId: {
      [CHAT_ID]: chatProjection(CHAT_ID, {
        title: BOT_NAME,
        hostId: HOST_ID,
        userId: VIEWER_ID,
        chatKind: "bot",
        createdAt: 1,
        updatedAt: 1,
      }),
    },
  },
});

const queryClient = createPageQueryClient();
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "courier-turn-minimap",
  extra: {},
});

function Conversation(): ReactNode {
  const [messages] = useState<ChatMessage[]>(conversation);
  const subagentDrillIn = useSubagentDrillIn(true);
  useLayoutEffect(() => {
    setInstanceLive(INSTANCE_ID, true);
  }, []);
  const noop = useCallback(() => undefined, []);
  return (
    <CourierSkinContext value>
      <TileMinimapScope tileInstanceId={INSTANCE_ID}>
        <div
          className="flex min-h-0 flex-1 flex-col"
          data-chat-keyboard-scroll-scope=""
          data-active="true"
        >
          <CourierConversationScope
            taskId={EPIC_ID}
            chatId={CHAT_ID}
            sessionHostId={HOST_ID}
            messageInput
            loaded
            messages={messages}
            transcriptWindow={null}
          >
            <ChatMessages
              taskTitle={BOT_NAME}
              taskId={CHAT_ID}
              epicId={EPIC_ID}
              hostId={null}
              payerHostId={null}
              messages={messages}
              transcriptWindow={null}
              onVisibleOrdinalRangeChange={noop}
              onFindReadOrdinalChange={noop}
              baselineEpoch={0}
              hydrationSequence={0}
              coldRewrittenMessageIds={new Set()}
              backgroundItems={undefined}
              getMessageActions={() => null}
              nextStepActions={null}
              instanceId={INSTANCE_ID}
              visible
              systemOverlayActive={false}
              scrollRequest={null}
              onScrollRequestSettled={null}
              onReaderMoved={null}
              layoutHandleRef={null}
              composerOverlayHeight={0}
              subagentDrillIn={subagentDrillIn}
            />
          </CourierConversationScope>
        </div>
      </TileMinimapScope>
    </CourierSkinContext>
  );
}

useAuthStore.setState({
  status: "signed-in",
  profile: {
    userId: VIEWER_ID,
    userName: "Vera Viewer",
    email: "viewer@example.com",
  },
});

export function CourierTurnMinimapFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <ThemeProvider>
        <EpicSessionContext value={SESSION}>
          <EpicViewTabContext value={VIEW_TAB_ID}>
            <TabHostContext value={HOST_ID}>
              <div className="flex h-safe-dvh w-full flex-col bg-canvas text-canvas-foreground">
                <Conversation />
              </div>
            </TabHostContext>
          </EpicViewTabContext>
        </EpicSessionContext>
      </ThemeProvider>
    </FixtureProviders>
  );
}

mountFixturePage(() => <CourierTurnMinimapFixture />);
