import type { ReactNode } from "react";
import { useCallback, useLayoutEffect, useMemo } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import {
  botGreetingMessageId,
  COURIER_PERSON_RECIPIENT,
} from "@traycer/protocol/host/courier/constants";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { ChatMessages } from "@/components/chat/chat-messages";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import { ChatGreetingHeader } from "@/components/task-bots/intro-conversation";
import { LiveGreetingContext } from "@/components/task-bots/new-bot-conversation";
import { liveGreetingState } from "@/lib/bots-in-tasks/bot-greeting-row";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";
import {
  choiceField,
  plainOption,
  questionInput,
  stampOf,
} from "@/stores/chats/__tests__/request-test-support";
import { recordChatGreeting } from "@/stores/task-bots/chat-greeting-store";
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
 * A NEW BOT'S LIVE GREETING IN ITS BOTS-VIEW CHAT, in real Chrome.
 *
 * The real list in the courier skin, fed as the chat tile feeds it: the raw
 * transcript (the list projects it), the greeting's state through
 * `liveGreetingState` into `LiveGreetingContext`, all under the real
 * `ChatGreetingHeader`, with a live greeting recorded in the real store. The
 * message box and the working line above it belong to the chat tile and are
 * not drawn here. `?state=` picks the transcript: `running` (only the
 * greeting's row, its turn under way), `replied` (an ended turn that greeted
 * and asked a question) or `failed` (an ended turn with only an error), `stopped` (an ended turn stopped
 * after its first message, before its question). The `retried-*` states hold
 * the same transcripts for a chat whose device recorded a fixed greeting.
 */
const EPIC_ID = "courier-live-greeting-epic";
const CHAT_ID = "courier-live-greeting-chat";
const HOST_ID = "courier-live-greeting-host";
const VIEW_TAB_ID = "courier-live-greeting-tab";
const INSTANCE_ID = "courier-live-greeting-instance";
const VIEWER_ID = "courier-live-greeting-viewer";
const BOT_NAME = "Release helper";
const STATES = [
  "running",
  "replied",
  "failed",
  "stopped",
  "retried-running",
  "retried-replied",
  "retried-answered",
] as const;
type State = (typeof STATES)[number];

function readState(): State {
  const value = new URLSearchParams(window.location.search).get("state");
  const state = STATES.find((candidate) => candidate === value);
  if (state === undefined) throw new Error(`unknown state: ${String(value)}`);
  return state;
}

function toolCall(
  id: string,
  toolName: string,
  overrides: Partial<ToolSegment>,
): ToolSegment {
  return {
    id,
    kind: "tool",
    toolName,
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    managedCommand: null,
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
    startedAt: Date.now(),
    durationMs: null,
    parentId: null,
    ...overrides,
  };
}

const HELLO_SEND = toolCall(
  "send-hello",
  "mcp__traycer_a2a__traycer_send_message",
  {
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message:
        "Hi Sam, I'm the Release helper. I can look after changelogs and release notes for this task.",
      responseId: "reply-response",
      expectReply: false,
    },
  },
);

const QUESTION_CALL = toolCall(
  "ask",
  "mcp__traycer_a2a__traycer_request_input",
  {
    request: stampOf(
      "ask-request",
      questionInput(null, [
        choiceField("take-on", {
          label: "What should I take on?",
          options: [
            plainOption("notes", "Write the release notes"),
            plainOption("review", "Review the latest changes"),
            plainOption("check", "Check the changelog"),
          ],
          allowsCustomAnswer: true,
          pick: null,
        }),
      ]),
      null,
    ),
  },
);

function greetingTurn(state: State): ChatMessage[] {
  const at = Date.now();
  const greeting: ChatMessage = {
    ...makeMessageAt(0, "user", at),
    id: botGreetingMessageId(CHAT_ID),
    content: "Greet the person.",
    agentSenderInfo: {
      agentId: "traycer:system",
      senderTitle: null,
      expectReply: false,
      responseId: null,
    },
  };
  const ended = {
    ...makeMessageAt(1, "assistant", at + 10),
    completedAt: at + 20,
    persistentMessageId: "record-1",
  };
  const replied: ChatMessage = {
    ...ended,
    segments: [HELLO_SEND, QUESTION_CALL],
  };
  switch (state) {
    case "running":
    case "retried-running":
      return [greeting];
    case "replied":
    case "retried-replied":
      return [greeting, replied];
    case "retried-answered":
      return [
        greeting,
        replied,
        {
          ...makeMessageAt(2, "user", at + 30),
          content: "Review the latest changes",
          senderUserId: VIEWER_ID,
        },
      ];
    case "stopped":
      return [
        greeting,
        {
          ...ended,
          segments: [HELLO_SEND],
          stopped: {
            stoppedAt: at + 20,
            reason: null,
            turnHadOutput: true,
            turnReplySegments: [],
          },
        },
      ];
    case "failed":
      return [
        greeting,
        {
          ...ended,
          manualRungAnchorId: "greeting-error",
          segments: [
            {
              id: "greeting-error",
              kind: "error",
              message: "The model could not be reached.",
              recoverable: false,
              code: null,
              failure: null,
              hostTimestamp: null,
            },
          ],
        },
      ];
  }
}

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function makeMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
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
    hostStateVectorBase64: encodeBase64(Y.encodeStateVector(new Y.Doc())),
  };
}

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  meta: makeMeta(),
  seedDoc: Y.encodeStateAsUpdate(new Y.Doc()),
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

recordChatGreeting({
  chatId: CHAT_ID,
  taskId: EPIC_ID,
  script: "bot",
  // A retried create whose first answer was lost recorded `fixed`, with the
  // greeting row in the transcript all the same.
  mode: readState().startsWith("retried") ? "fixed" : "live",
  at: Date.now(),
  opensInTabId: null,
});

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "courier-live-greeting",
  extra: {},
});

function Conversation(props: { readonly state: State }): ReactNode {
  const transcript = useMemo(() => greetingTurn(props.state), [props.state]);
  const working =
    props.state === "running" || props.state === "retried-running";
  const state = liveGreetingState({ messages: transcript, working });
  const live = useMemo(() => ({ state, working }), [state, working]);
  const subagentDrillIn = useSubagentDrillIn(true);
  useLayoutEffect(() => {
    setInstanceLive(INSTANCE_ID, true);
  }, []);
  const noop = useCallback(() => undefined, []);
  return (
    <CourierSkinContext value>
      <div
        className="flex min-h-0 flex-1 flex-col"
        data-chat-keyboard-scroll-scope=""
        data-active="true"
      >
        <TileMinimapScope tileInstanceId={INSTANCE_ID}>
          <CourierConversationScope
            taskId={EPIC_ID}
            chatId={CHAT_ID}
            sessionHostId={HOST_ID}
            messageInput
            loaded
            messages={transcript}
            transcriptWindow={null}
          >
            <LiveGreetingContext value={live}>
              <ChatGreetingHeader
                chatId={CHAT_ID}
                hasMessages={state === "absent" && transcript.length > 0}
              >
                <ChatMessages
                  taskTitle={BOT_NAME}
                  taskId={CHAT_ID}
                  epicId={EPIC_ID}
                  hostId={null}
                  payerHostId={null}
                  messages={transcript}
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
              </ChatGreetingHeader>
            </LiveGreetingContext>
          </CourierConversationScope>
        </TileMinimapScope>
      </div>
    </CourierSkinContext>
  );
}

export function CourierLiveGreetingFixture(): ReactNode {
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
              <Conversation state={readState()} />
            </div>
          </TabHostContext>
        </EpicViewTabContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <CourierLiveGreetingFixture />);
