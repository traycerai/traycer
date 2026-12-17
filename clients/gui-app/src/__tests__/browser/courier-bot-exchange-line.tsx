import { useLayoutEffect, type ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { ChatMessages } from "@/components/chat/chat-messages";
import { TranscriptQueuePauseReasonSupportContext } from "@/components/chat/use-transcript-queue-pause-reason-support";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  answerRow,
  askingRow,
} from "@/components/chat/__tests__/request-answer-fixtures";
import { settlement } from "@/stores/chats/__tests__/request-test-support";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import {
  CourierChatScopeContext,
  type CourierChatScope,
} from "@/components/courier/courier-chat-scope";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { useAgentConversationFocus } from "@/components/agent-conversation/agent-conversation-focus";
import type { AgentConversationTarget } from "@/components/agent-conversation/agent-conversation-focus";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { agentConversationTileId } from "@/stores/epics/canvas/tile-schema/agent-conversation-tile";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type {
  ChatMessage,
  MessageSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";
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

/**
 * A BOT'S CONVERSATION WHERE IT EXCHANGED MESSAGES WITH OTHER BOTS, in real
 * Chrome: the real `ChatMessages` list under the bubble view's skin, in an
 * open task that holds this bot with a worker and a thread, four other bots,
 * and a thread of one of them. Yesterday the
 * person asked and the bot answered; today opens on the exchange, then the
 * bot's bubble. `?case=one` messaged one bot (and a worker, not drawn),
 * `?case=two` two bots, `?case=many` four, `?case=thread` one of its own
 * threads and a thread of another bot, `?case=received` heard from two bots
 * one after another (and a worker, not drawn), `?case=received-thread`
 * messaged its own thread and heard back. `?theme=light` or `dark`.
 */

const EPIC_ID = "exchange-line-epic";
const CHAT_ID = "exchange-line-bot";
const HOST_ID = "exchange-line-host";
const VIEW_TAB_ID = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
const INSTANCE_ID = "exchange-line-instance";
const PARAMS = new URLSearchParams(window.location.search);
const CASE = PARAMS.get("case") ?? "one";
const LONG_RECEIVED_NAMES = PARAMS.has("long");

const HOOK_ID = "exchange-hook-lab";
const FEED_ID = "exchange-feed-monitor";
const DOCS_ID = "exchange-docs-keeper";
const TRIAGE_ID = "exchange-triage";
const WORKER_ID = "exchange-worker";
const THREAD_ID = "exchange-own-thread";
const HOOK_THREAD_ID = "exchange-hook-thread";

const TODAY = new Date().setHours(10, 0, 0, 0);
const YESTERDAY = TODAY - 24 * 60 * 60_000;
const MINUTE = 60_000;

function send(
  id: string,
  receiver: string,
  message: string,
  at: number,
): ToolSegment {
  return {
    id,
    kind: "tool",
    toolName: "mcp__traycer_a2a__traycer_send_message",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: {
      receiverAgentId: receiver,
      message,
      responseId: `${id}-response`,
      expectReply: false,
    },
    managedCommand: null,
    agentMessageReceipt:
      receiver === COURIER_PERSON_RECIPIENT
        ? null
        : { receiverAgentId: receiver, messageId: `${id}-receipt` },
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
    startedAt: at,
    durationMs: null,
    parentId: null,
  };
}

function person(index: number, at: number, content: string): ChatMessage {
  return { ...makeMessageAt(index, "user", at), content };
}

function turn(
  index: number,
  at: number,
  segments: ReadonlyArray<MessageSegment>,
): ChatMessage {
  return {
    ...makeMessageAt(index, "assistant", at),
    completedAt: at + MINUTE,
    segments: [...segments],
  };
}

function bubble(id: string, text: string, at: number): ToolSegment {
  return send(id, COURIER_PERSON_RECIPIENT, text, at);
}

function received(
  index: number,
  from: string,
  title: string,
  at: number,
): ChatMessage {
  return {
    ...makeMessageAt(index, "user", at),
    content: "Here is what you asked for.",
    persistentMessageId: `received-${String(index)}`,
    senderLabel: title,
    agentSenderInfo: {
      agentId: from,
      senderTitle: title,
      expectReply: false,
      responseId: null,
    },
  };
}

const OPENING: ReadonlyArray<ChatMessage> = [
  person(0, YESTERDAY, "Can you get the release notes ready for tomorrow?"),
  turn(1, YESTERDAY + MINUTE, [
    bubble(
      "yes",
      "Yes. I'll gather what the other bots know first thing.",
      YESTERDAY + MINUTE,
    ),
  ]),
];

function today(): ReadonlyArray<ChatMessage> {
  switch (CASE) {
    case "hidden-notice": {
      const message = turn(2, TODAY, [
        send("to-hook", HOOK_ID, "Send me the changelog.", TODAY),
        {
          id: "hidden-routing-notice",
          kind: "provider_notice",
          status: "completed",
          noticeKind: "fallback_settled",
          tone: "info",
          title:
            "Fallback ended - no further providers will be tried for this turn",
          message: "What was tried is recorded below.",
          details: [
            { label: "Code", value: "FALLBACK_CANCELLED" },
            { label: "Cause", value: "You chose not to switch" },
          ],
          receipt: null,
          parentId: null,
        },
        send("to-feed", FEED_ID, "Send me the posts.", TODAY + 1),
        bubble("asked", "I asked both bots for their updates.", TODAY + MINUTE),
      ]);
      return [{ ...message, routingSettledNoticeId: "hidden-routing-notice" }];
    }
    case "two":
      return [
        turn(2, TODAY, [
          send("to-hook", HOOK_ID, "Send me the changelog.", TODAY),
          send("to-feed", FEED_ID, "Send me this week's posts.", TODAY),
          bubble(
            "asked",
            "I asked for the changelog and this week's posts. I'll draft the notes as soon as both arrive.",
            TODAY + MINUTE,
          ),
        ]),
      ];
    case "thread":
      return [
        turn(2, TODAY, [
          send(
            "to-thread",
            THREAD_ID,
            "Tighten the wording of the summary.",
            TODAY,
          ),
          send(
            "to-hook-thread",
            HOOK_THREAD_ID,
            "Is this still current?",
            TODAY,
          ),
          bubble(
            "asked",
            "I asked my wording thread to tighten the summary and Changelog bot to check it is still current.",
            TODAY + MINUTE,
          ),
        ]),
      ];
    case "received":
      return [
        received(2, HOOK_ID, "Changelog bot", TODAY),
        received(3, FEED_ID, "Feed watcher", TODAY + MINUTE),
        received(4, WORKER_ID, "Build checker", TODAY + MINUTE),
        turn(5, TODAY + 2 * MINUTE, [
          bubble(
            "got",
            "Both answers are in. Drafting the notes now.",
            TODAY + 2 * MINUTE,
          ),
        ]),
      ];
    case "hidden-answer": {
      const asked = askingRow(
        "host-permission",
        "host-request",
        settlement({ outcome: "allowedOnce", by: "host" }),
      );
      return [
        {
          ...asked,
          createdAt: TODAY,
          completedAt: TODAY,
          segments: asked.segments.map((segment) =>
            segment.kind === "approval"
              ? { ...segment, decision: { approved: true, reason: null } }
              : segment,
          ),
        },
        received(2, HOOK_ID, "Changelog bot", TODAY + MINUTE),
        { ...answerRow("host-request", null), createdAt: TODAY + 2 * MINUTE },
        received(4, FEED_ID, "Feed watcher", TODAY + 3 * MINUTE),
        turn(5, TODAY + 4 * MINUTE, [
          bubble(
            "after-hidden-answer",
            "Both answers arrived.",
            TODAY + 4 * MINUTE,
          ),
        ]),
      ];
    }
    case "received-thread":
      return [
        turn(2, TODAY, [
          send(
            "to-thread",
            THREAD_ID,
            "Tighten the wording of the summary.",
            TODAY,
          ),
        ]),
        received(3, THREAD_ID, "Changelog wording", TODAY + MINUTE),
        turn(4, TODAY + 2 * MINUTE, [
          bubble("got", "The summary reads better now.", TODAY + 2 * MINUTE),
        ]),
      ];
    case "many":
      return [
        turn(2, TODAY, [
          send("to-hook", HOOK_ID, "Send me the changelog.", TODAY),
          send("to-feed", FEED_ID, "Send me this week's posts.", TODAY),
          send("to-docs", DOCS_ID, "Which pages changed?", TODAY),
          send("to-triage", TRIAGE_ID, "Any open release blockers?", TODAY),
          bubble(
            "asked",
            "I asked the other bots what they have. I'll draft the notes as their answers come in.",
            TODAY + MINUTE,
          ),
        ]),
      ];
    default:
      return [
        turn(2, TODAY, [
          send("to-worker", WORKER_ID, "Check the build.", TODAY),
          send("to-hook", HOOK_ID, "Send me the changelog.", TODAY),
          bubble(
            "asked",
            "I asked Changelog bot for the changelog. I'll draft the notes as soon as it arrives.",
            TODAY + MINUTE,
          ),
        ]),
      ];
  }
}

const MESSAGES: ReadonlyArray<ChatMessage> = [...OPENING, ...today()];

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

function taskChat(
  id: string,
  title: string,
  chatKind: "bot" | "agent" | "thread",
  of: string,
) {
  let taskTitle = title;
  if (CASE === "many" && id === HOOK_ID) {
    taskTitle = "Changelog bot for long release notes and weekly updates";
  } else if (CASE === "many" && id === FEED_ID) {
    taskTitle = "Feed watcher for long form updates and publication monitoring";
  } else if (CASE === "received" && LONG_RECEIVED_NAMES && id === HOOK_ID) {
    taskTitle = "Changelog bot for long release notes and weekly updates";
  } else if (CASE === "received" && LONG_RECEIVED_NAMES && id === FEED_ID) {
    taskTitle = "Feed watcher for long form updates and publication monitoring";
  }
  return chatProjection(id, {
    title: taskTitle,
    hostId: HOST_ID,
    userId: null,
    chatKind,
    parentId: chatKind === "agent" ? of : null,
    ...(chatKind === "thread" ? { threadOf: of } : {}),
    createdAt: 1,
    updatedAt: 1,
  });
}

const CHATS = [
  taskChat(CHAT_ID, "Release bot", "bot", ""),
  taskChat(HOOK_ID, "Changelog bot", "bot", ""),
  taskChat(FEED_ID, "Feed watcher", "bot", ""),
  taskChat(DOCS_ID, "Docs keeper", "bot", ""),
  taskChat(TRIAGE_ID, "Triage", "bot", ""),
  taskChat(WORKER_ID, "Build checker", "agent", CHAT_ID),
  taskChat(THREAD_ID, "Changelog wording", "thread", CHAT_ID),
  taskChat(HOOK_THREAD_ID, "Feed history", "thread", HOOK_ID),
];

SESSION.store.setState({
  chats: {
    allIds: CHATS.map((chat) => chat.id),
    byId: Object.fromEntries(CHATS.map((chat) => [chat.id, chat])),
  },
});

useEpicCanvasStore.getState().openBotsPaneTileInTab(VIEW_TAB_ID, {
  id: CHAT_ID,
  instanceId: INSTANCE_ID,
  type: "chat",
  name: "Release bot",
  hostId: HOST_ID,
});

declare global {
  interface Window {
    __exchangeProbe?: {
      readonly tiles: () => ReadonlyArray<{
        readonly id: string;
        readonly type: string;
      }>;
      readonly targets: () => Readonly<Record<string, AgentConversationTarget>>;
      readonly conversationId: (peerId: string) => string;
    };
  }
}

window.__exchangeProbe = {
  tiles: () =>
    Object.values(useEpicCanvasStore.getState().canvasByTabId).flatMap(
      (canvas) =>
        canvas === undefined
          ? []
          : Object.values(canvas.tilesByInstanceId).flatMap((tile) =>
              tile === undefined ? [] : [{ id: tile.id, type: tile.type }],
            ),
    ),
  targets: () => useAgentConversationFocus.getState().targets,
  conversationId: (peerId) =>
    agentConversationTileId(EPIC_ID, [CHAT_ID, peerId]),
};

useSettingsStore
  .getState()
  .setTheme(PARAMS.get("theme") === "light" ? "light" : "dark");

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "courier-bot-exchange-line",
  extra: {},
});

const SCOPE: CourierChatScope = {
  taskId: EPIC_ID,
  chatId: CHAT_ID,
  hostId: HOST_ID,
  botChatId: CHAT_ID,
  botName: "Release bot",
  botTitle: "Release bot",
  canCreateThread: false,
};

function Transcript(): ReactNode {
  const subagentDrillIn = useSubagentDrillIn(true);
  useLayoutEffect(() => {
    setInstanceLive(INSTANCE_ID, true);
  }, []);
  return (
    <CourierSkinContext value>
      <CourierChatScopeContext value={SCOPE}>
        <TranscriptQueuePauseReasonSupportContext
          value={CASE === "hidden-notice"}
        >
          <div
            className="flex min-h-0 flex-1 flex-col"
            data-chat-keyboard-scroll-scope=""
            data-active="true"
          >
            <TileMinimapScope tileInstanceId={INSTANCE_ID}>
              <ChatMessages
                taskTitle="Release bot"
                taskId={CHAT_ID}
                epicId={EPIC_ID}
                hostId={null}
                payerHostId={null}
                messages={MESSAGES}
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
                visible
                systemOverlayActive={false}
                scrollRequest={null}
                onScrollRequestSettled={null}
                onReaderMoved={null}
                layoutHandleRef={null}
                composerOverlayHeight={0}
                subagentDrillIn={subagentDrillIn}
              />
            </TileMinimapScope>
          </div>
        </TranscriptQueuePauseReasonSupportContext>
      </CourierChatScopeContext>
    </CourierSkinContext>
  );
}

export function CourierBotExchangeLineFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <EpicViewTabContext value={VIEW_TAB_ID}>
          <TabHostContext value={HOST_ID}>
            <div className="flex h-safe-dvh w-full flex-col bg-canvas text-canvas-foreground">
              <Transcript />
            </div>
          </TabHostContext>
        </EpicViewTabContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <CourierBotExchangeLineFixture />);
