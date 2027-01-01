import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { ChatMessages } from "@/components/chat/chat-messages";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  ChatQuoteJumpContext,
  useChatQuoteJumpValue,
} from "@/components/chat/chat-quote-jump";
import {
  useChatMessageActions,
  type ChatMessageActionsInput,
} from "@/components/epic-canvas/renderers/use-chat-message-actions";
import { fakeChatActions } from "@/components/epic-canvas/renderers/__tests__/use-chat-message-actions-fixtures";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import {
  COURIER_PERSON_REPLY_AUTHOR,
  courierReplyQuoteNode,
} from "@/components/courier/courier-reply-quote";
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
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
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
import { supplyWithNoComputer } from "@/lib/composer/__tests__/supply-files-fixtures";

/**
 * A BOT'S GROUP CHAT, in real Chrome.
 *
 * The real `ChatMessages` list under the bubble view's skin, in a bot's
 * conversation (`CourierConversationScope`): the viewer, a teammate and the
 * bot, the teammate's rows naming them as a member other than the viewer
 * (`senderUserId`), as the chat tile's sender resolver names them.
 * `?solo=1` draws the same conversation with every person's message the
 * viewer's: a chat only the viewer wrote in. The viewer's last message replies
 * to the teammate's, its quote stored as replies were sent before they named
 * the writer ("You").
 */
const EPIC_ID = "courier-group-chat-epic";
const CHAT_ID = "courier-group-chat-chat";
const HOST_ID = "courier-group-chat-host";
const VIEW_TAB_ID = "courier-group-chat-tab";
const INSTANCE_ID = "courier-group-chat-instance";
const VIEWER_ID = "courier-group-chat-viewer";
const TEAMMATE_ID = "courier-group-chat-teammate";
const TEAMMATE_NAME = "Dana Okafor";
const BOT_NAME = "Release helper";
const PARAMS = new URLSearchParams(window.location.search);
/** `?reflow=1`: one long bot message, for what a message appended below it moves. */
const REFLOW = PARAMS.get("reflow") === "1";
/**
 * `?wrap=1`: six copies of the conversation, the bot's third message a long
 * run of paragraphs that wrap to more lines when their column narrows.
 */
const WRAP = PARAMS.get("wrap") === "1";
const SOLO = PARAMS.get("solo") === "1" || REFLOW || WRAP;
/**
 * `?wide=<px>`: the wide reading column at that width, for what sits beside the
 * column (the turn rail's hit strip).
 */
const WIDE_PX = Number(PARAMS.get("wide") ?? "0");
if (WIDE_PX > 0) {
  useLayoutStore.getState().setArrangement({
    ...useLayoutStore.getState().arrangement,
    readingWidth: "wide",
    wideReadingWidthPx: WIDE_PX,
  });
}
const START = new Date().setHours(10, 2, 0, 0);
const MINUTE = 60_000;

function bubbleSend(id: string, message: string): ToolSegment {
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

type Line =
  | {
      readonly who: "viewer" | "teammate";
      readonly text: string;
      /** The index of the person's message this one replies to. */
      readonly quotes?: number;
    }
  | { readonly who: "bot"; readonly sends: ReadonlyArray<string> };

const CHAT_LINES: ReadonlyArray<Line> = [
  { who: "viewer", text: "Can you get the 2.4 release notes ready?" },
  {
    who: "bot",
    sends: [
      "On it. I'll collect the merged pull requests since 2.3 and group them by area.",
    ],
  },
  {
    who: "teammate",
    text: "Please leave out the internal tooling changes, nobody outside needs those.",
  },
  {
    who: "teammate",
    text: "And mention the new export button, it's the headline.",
  },
  {
    who: "bot",
    sends: [
      "Got it: tooling changes left out, export button first.",
      "Draft is up: 14 changes in 4 areas. The export button leads, with a short how-to under it.",
    ],
  },
  {
    who: "viewer",
    text: "Looks good. Can you add the two bug fixes from Friday?",
  },
  {
    who: "bot",
    sends: ["Added both under Fixes, with links to their issues."],
  },
  { who: "teammate", text: "Ship it 🚀" },
  {
    who: "viewer",
    text: "Agreed, the export button reads well up top.",
    quotes: 3,
  },
  { who: "bot", sends: ["Published. The notes are on the release page."] },
];

const LONG_SEND = Array.from(
  { length: 24 },
  (_unused, index) =>
    `Paragraph ${String(index + 1)}: the notes for this part of the release are consistent with the changelog, and nothing in them needs a follow-up from you.`,
).join("\n\n");

const REFLOW_LINES: ReadonlyArray<Line> = [
  { who: "viewer", text: "Can you write up the release?" },
  { who: "bot", sends: [LONG_SEND] },
  { who: "viewer", text: "Thanks." },
];

const WRAP_TEXT = Array.from(
  { length: 58 },
  (_unused, index) =>
    `Paragraph ${String(index)} explains the release changes. The notes include some longer entries to show how the text wraps on a phone. Each one is followed by a few more words so that the lines break differently in a column that is a little narrower than before, whatever the width of the screen.`,
).join("\n\n");

const WRAP_LINES: ReadonlyArray<Line> = CHAT_LINES.map((line, index) =>
  index === 6 ? { who: "bot", sends: [WRAP_TEXT] } : line,
);

function linesFor(reflow: boolean, wrap: boolean): ReadonlyArray<Line> {
  if (reflow) return REFLOW_LINES;
  return wrap ? WRAP_LINES : CHAT_LINES;
}

const LINES = linesFor(REFLOW, WRAP);
const COPIES = WRAP ? 6 : 1;

function personMessageId(index: number): string {
  return `person-${String(index)}`;
}

function plainContent(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

/** The transcript the rows came from, as the chat's message actions read it. */
function openTranscript(): ReadonlyArray<OpenMessage> {
  return LINES.flatMap((line, index): OpenMessage[] =>
    line.who === "bot"
      ? []
      : [
          {
            role: "user",
            messageId: personMessageId(index),
            sender: {
              type: "user",
              userId: line.who === "viewer" || SOLO ? VIEWER_ID : TEAMMATE_ID,
            },
            message: {
              kind: "user",
              content: plainContent(line.text),
              browserAnnotations: [],
            },
            timestamp: START + index * 2 * MINUTE,
            sessionAnchor: null,
          },
        ],
  );
}

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
};

/** What a test drives the fixture with: a message appended after the last. */
declare global {
  interface Window {
    __courierGroupChat?: {
      /**
       * Appends a message by `who` and gives the id of its row. A teammate's
       * makes the chat known as a team's.
       */
      readonly addMessage: (who: "viewer" | "teammate") => string;
    };
  }
}

function appended(index: number, who: "viewer" | "teammate"): ChatMessage {
  const at = START + index * 2 * MINUTE;
  const row: ChatMessage = {
    ...makeMessageAt(index, "user", at),
    content: "One more thing.",
    persistentMessageId: personMessageId(index),
    structuredContent: plainContent("One more thing."),
  };
  return who === "viewer"
    ? row
    : { ...row, senderUserId: TEAMMATE_ID, senderLabel: TEAMMATE_NAME };
}

/** The conversation `COPIES` times over, each copy later than the one before. */
function conversation(): ChatMessage[] {
  const once = conversationOnce();
  if (COPIES === 1) return once;
  return Array.from({ length: COPIES }, (_unused, copy) =>
    once.map((message, index) => ({
      ...message,
      id: `row-${String(copy)}-${String(index)}`,
      persistentMessageId:
        message.persistentMessageId === null
          ? null
          : `${message.persistentMessageId}-${String(copy)}`,
      createdAt: message.createdAt + copy * 20 * MINUTE,
      segments: message.segments.map((segment) => ({
        ...segment,
        id: `${segment.id}-${String(copy)}`,
      })),
    })),
  ).flat();
}

function conversationOnce(): ChatMessage[] {
  return LINES.map((line, index) => {
    const at = START + index * 2 * MINUTE;
    if (line.who === "bot") {
      return {
        ...makeMessageAt(index, "assistant", at),
        completedAt: at + 10,
        persistentMessageId: `record-${String(index)}`,
        segments: line.sends.map((text, part) =>
          bubbleSend(`send-${String(index)}-${String(part)}`, text),
        ),
      };
    }
    const quoted = line.quotes === undefined ? null : LINES[line.quotes];
    const row: ChatMessage = {
      ...makeMessageAt(index, "user", at),
      content: line.text,
      persistentMessageId: personMessageId(index),
      structuredContent:
        quoted === null || quoted.who === "bot" || line.quotes === undefined
          ? plainContent(line.text)
          : {
              type: "doc",
              content: [
                // Stored as its sender saw it: "You" for any person's message,
                // as replies were sent before they named the writer.
                courierReplyQuoteNode({
                  author: COURIER_PERSON_REPLY_AUTHOR,
                  text: quoted.text,
                  quoted: {
                    kind: "message",
                    messageId: `message-${String(line.quotes)}`,
                  },
                }),
                {
                  type: "paragraph",
                  content: [{ type: "text", text: line.text }],
                },
              ],
            },
    };
    if (line.who === "viewer" || SOLO) return row;
    return {
      ...row,
      senderUserId: TEAMMATE_ID,
      senderLabel: TEAMMATE_NAME,
    };
  });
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
  requestIdPrefix: "courier-group-chat",
  extra: {},
});

function messageActionsInput(
  transcript: ReadonlyArray<OpenMessage>,
): ChatMessageActionsInput {
  return {
    dispatchUi: () => undefined,
    activeInlineEdit: null,
    canModifyMessages: true,
    sendWaits: false,
    sendWaitsRefusal: () => null,
    canAct: true,
    messageDelivery: null,
    setupCardShown: false,
    workingRowShown: false,
    interviewDeliveryRetryProtocolSupported: false,
    currentComposerSettings: SETTINGS,
    editSettings: SETTINGS,
    slashCatalog: null,
    mentionRoots: [],
    fallbackToGlobalMentionRoots: false,
    isActive: true,
    currentEpicId: EPIC_ID,
    node: { id: CHAT_ID, instanceId: INSTANCE_ID, name: BOT_NAME },
    chatTitle: null,
    forkParent: { kind: "known", parentId: null },
    messages: transcript,
    events: [],
    transcriptWindow: null,
    profile: {
      userId: VIEWER_ID,
      userName: "Vera Viewer",
      email: "viewer@example.com",
    },
    chatActions: fakeChatActions(() => null),
    pendingActions: {},
    acceptedActions: {},
    confirmingDeleteMessageId: null,
    setForkTarget: () => undefined,
    worktreeBinding: null,
    revertOnEditOpen: false,
    revertOnEditRevertArtifacts: true,
    messageInput: true,
    queuedCount: 0,
    supplyFiles: supplyWithNoComputer,
    getDraftBlobBridgeSupported: () => false,
    getEditCommentsSupported: () => false,
  };
}

function Conversation(): ReactNode {
  const [messages, setMessages] = useState<ChatMessage[]>(conversation);
  // The two long conversations open before the chat is known to be a team's.
  const [teamChat, setTeamChat] = useState(!REFLOW && !WRAP);
  const nextIndex = useRef(messages.length);
  useLayoutEffect(() => {
    window.__courierGroupChat = {
      addMessage: (who) => {
        const row = appended(nextIndex.current, who);
        nextIndex.current += 1;
        setMessages((current) => [...current, row]);
        if (who === "teammate") setTeamChat(true);
        return row.id;
      },
    };
  }, []);
  const subagentDrillIn = useSubagentDrillIn(true);
  useLayoutEffect(() => {
    setInstanceLive(INSTANCE_ID, true);
  }, []);
  const noop = useCallback(() => undefined, []);
  const [transcript] = useState(openTranscript);
  // The chat's real message actions, as the chat tile gives them to the list.
  const [actionsInput] = useState(() => messageActionsInput(transcript));
  const { messageActionsFor } = useChatMessageActions(actionsInput);
  // What the chat tile provides, so a reply's quote draws as its strip.
  const quoteJump = useChatQuoteJumpValue({
    memberName: () => null,
    enabled: true,
    jump: noop,
    messages,
    transcriptWindow: null,
  });
  return (
    <CourierTeamChatContext value={teamChat}>
      <CourierSkinContext value>
        <ChatQuoteJumpContext value={quoteJump}>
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
                  getMessageActions={messageActionsFor}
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
        </ChatQuoteJumpContext>
      </CourierSkinContext>
    </CourierTeamChatContext>
  );
}

// A bot's bubbles offer Create thread once its computer takes thread creation.
recordNegotiatedHostManifest(HOST_ID, {
  "epic.createChat": { major: 1, minor: 6 },
});

useAuthStore.setState({
  status: "signed-in",
  profile: {
    userId: VIEWER_ID,
    userName: "Vera Viewer",
    email: "viewer@example.com",
  },
});

export function CourierGroupChatFixture(): ReactNode {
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

mountFixturePage(() => <CourierGroupChatFixture />);
