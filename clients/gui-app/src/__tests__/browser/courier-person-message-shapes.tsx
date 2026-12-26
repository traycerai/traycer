import { useLayoutEffect, useMemo, type ReactNode } from "react";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { ChatMessages } from "@/components/chat/chat-messages";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import { pairCourierReactions } from "@/components/courier/courier-reaction-pairing";
import {
  CourierReactionsContext,
  type CourierReactionsValue,
} from "@/components/courier/courier-reactions-context";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { CourierTeamChatContext } from "@/components/courier/courier-thread-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useRenderedMessages } from "@/stores/chats/rendered-messages";
import type { RenderedMessagesDisplayContext } from "@/stores/chats/rendered-messages";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import { setInstanceLive } from "./chat-scroll-model-support";
import { useSettingsStore } from "@/stores/settings/settings-store";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";
import { createPageQueryClient } from "./page-query-client";

/** Saved person-message and reaction tool blocks, rendered through the real transcript projection. */

const EPIC_ID = "courier-person-shapes-epic";
const CHAT_ID = "courier-person-shapes-chat";
const HOST_ID = "courier-person-shapes-host";
const VIEW_TAB_ID = "courier-person-shapes-tab";
const INSTANCE_ID = "courier-person-shapes-instance";
const VIEWER_ID = "courier-person-shapes-viewer";
const BOT_NAME = "Release helper";
const PERSON_MESSAGE_ID = "person-message-1";
const REPLY_TEXT =
  "The saved reply is painted once from the stamped tool block.";

const CONTENT = {
  type: "doc" as const,
  content: [
    {
      type: "paragraph" as const,
      content: [
        { type: "text" as const, text: "Please check the release notes." },
      ],
    },
  ],
};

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

type AssistantBlock = Extract<Message, { role: "assistant" }>["blocks"][number];
type ToolCallStamp = {
  readonly agentMessageSend?: {
    readonly receiverAgentId: string;
    readonly message: string;
    readonly responseId: string | null;
    readonly expectReply: boolean;
  };
  readonly personReaction?: {
    readonly messageId: string;
    readonly emoji: "👍" | null;
  };
};

function userMessage(): Extract<Message, { role: "user" }> {
  return {
    role: "user",
    messageId: PERSON_MESSAGE_ID,
    sender: { type: "user", userId: VIEWER_ID },
    message: { kind: "user", content: CONTENT, browserAnnotations: [] },
    timestamp: 1_000,
    sessionAnchor: null,
  };
}

function toolCall(
  blockId: string,
  toolName: string,
  timestamp: number,
  options: {
    readonly detail: string;
    readonly extra: ToolCallStamp | undefined;
  },
): AssistantBlock {
  return {
    type: "tool_call" as const,
    blockId,
    toolName,
    status: "completed" as const,
    timestamp,
    startedAt: timestamp,
    endedAt: timestamp + 1,
    inputSummary: options.detail,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: options.extra?.agentMessageSend ?? null,
    request: null,
    managedCommand: null,
    sandbox: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    stopped: false,
    imageResults: [],
    ...(options.extra?.personReaction === undefined
      ? {}
      : { personReaction: options.extra.personReaction }),
  };
}

function assistantMessage(
  blocks: ReadonlyArray<AssistantBlock>,
): Extract<Message, { role: "assistant" }> {
  return {
    role: "assistant",
    messageId: "turn-person-shapes",
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-person-shapes",
      displayName: BOT_NAME,
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [...blocks],
    startedAt: 1_010,
    timestamp: 1_010,
    turnId: "turn-person-shapes",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function savedMessages(
  shape: "today" | "new" | "reactions",
): ReadonlyArray<Message> {
  const person = userMessage();
  if (shape === "reactions") {
    return [
      person,
      assistantMessage([
        toolCall("harness-react-1", "mcp__traycer_a2a__traycer_react", 1_020, {
          detail: "React",
          extra: undefined,
        }),
        toolCall(
          "traycer_react:00000000-0000-4000-8000-000000000001",
          "traycer_react",
          1_021,
          {
            detail: "React",
            extra: {
              personReaction: { messageId: PERSON_MESSAGE_ID, emoji: "👍" },
            },
          },
        ),
        toolCall("harness-react-2", "mcp__traycer_a2a__traycer_react", 1_022, {
          detail: "React",
          extra: undefined,
        }),
        toolCall(
          "traycer_react:00000000-0000-4000-8000-000000000002",
          "traycer_react",
          1_025,
          {
            detail: "React",
            extra: {
              personReaction: { messageId: PERSON_MESSAGE_ID, emoji: null },
            },
          },
        ),
        toolCall("harness-react-3", "mcp__traycer_a2a__traycer_react", 1_024, {
          detail: "React",
          extra: undefined,
        }),
        toolCall(
          "traycer_react:00000000-0000-4000-8000-000000000003",
          "traycer_react",
          1_023,
          {
            detail: "React",
            extra: {
              personReaction: { messageId: PERSON_MESSAGE_ID, emoji: "👍" },
            },
          },
        ),
        toolCall(
          "traycer_reply:00000000-0000-4000-8000-000000000004",
          "traycer_reply",
          1_026,
          {
            detail: "Reply",
            extra: {
              agentMessageSend: {
                receiverAgentId: COURIER_PERSON_RECIPIENT,
                message: "The reaction is visible under the message.",
                responseId: null,
                expectReply: false,
              },
            },
          },
        ),
      ]),
    ];
  }
  const blocks = [
    toolCall("read-file", "Read", 1_020, {
      detail: "README.md",
      extra: undefined,
    }),
    toolCall("run-command", "Bash", 1_021, {
      detail: "bun run lint:files",
      extra: undefined,
    }),
    ...(shape === "today"
      ? [
          toolCall("harness-reply", "mcp__traycer_a2a__traycer_reply", 1_022, {
            detail: "Reply",
            extra: {
              agentMessageSend: {
                receiverAgentId: COURIER_PERSON_RECIPIENT,
                message: REPLY_TEXT,
                responseId: "response-1",
                expectReply: false,
              },
            },
          }),
        ]
      : [
          toolCall("harness-reply", "mcp__traycer_a2a__traycer_reply", 1_022, {
            detail: "Reply",
            extra: undefined,
          }),
          toolCall(
            "traycer_reply:00000000-0000-4000-8000-000000000005",
            "traycer_reply",
            1_023,
            {
              detail: "Reply",
              extra: {
                agentMessageSend: {
                  receiverAgentId: COURIER_PERSON_RECIPIENT,
                  message: REPLY_TEXT,
                  responseId: "response-1",
                  expectReply: false,
                },
              },
            },
          ),
        ]),
  ];
  return [person, assistantMessage(blocks)];
}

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

useSettingsStore.getState().setTheme("dark");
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
  requestIdPrefix: "courier-person-shapes",
  extra: {},
});

function Conversation(): ReactNode {
  const params = new URLSearchParams(window.location.search);
  const shapeParam = params.get("shape");
  const shape =
    shapeParam === "new" || shapeParam === "reactions" ? shapeParam : "today";
  const messages = savedMessages(shape);
  const detailed = params.get("detailed") === "1";
  const rendered = useRenderedMessages(
    {
      messages,
      events: [],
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
    () => ({ reactions, viewerUserId: VIEWER_ID, react: null }),
    [reactions],
  );
  useLayoutEffect(() => {
    setInstanceLive(INSTANCE_ID, true);
    return () => setInstanceLive(INSTANCE_ID, false);
  }, []);
  return (
    <CourierTeamChatContext value>
      <CourierSkinContext value={!detailed}>
        <CourierReactionsContext value={value}>
          <div
            className="flex min-h-0 flex-1 flex-col"
            data-chat-keyboard-scroll-scope=""
            data-active="true"
            data-testid="chat-tile"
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
                  taskTitle={BOT_NAME}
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
            </TileMinimapScope>
          </div>
        </CourierReactionsContext>
      </CourierSkinContext>
    </CourierTeamChatContext>
  );
}

export function CourierPersonMessageShapesFixture(): ReactNode {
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
              <Conversation />
            </div>
          </TabHostContext>
        </EpicViewTabContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <CourierPersonMessageShapesFixture />);
