import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import {
  ChatMessages,
  type ChatMessageScrollRequest,
} from "@/components/chat/chat-messages";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  ChatQuoteJumpContext,
  type ChatQuoteJump,
} from "@/components/chat/chat-quote-jump";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import { replyContent } from "@/components/courier/__tests__/courier-reply-quote-support";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import {
  messageIdForTranscriptTarget,
  quoteTargetIsGone,
  sentMessageAnchorId,
  type QuoteJumpTarget,
} from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  chatTranscriptJumpForTile,
  chatTranscriptJumpKey,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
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

/**
 * A REPLY'S QUOTE TAKES THE READER TO THE MESSAGE IT ANSWERS, in real Chrome.
 *
 * The real `ChatMessages` list under the bubble view's skin, in a bot's
 * conversation (`CourierConversationScope`), over thirty-two exchanges: the
 * person's message, then the bot's reply. Late in the chat:
 *
 * - the person's reply quotes an EARLY bot message: its bubble leads with the
 *   quote as `replyQuote` builds it (`replyContent`), drawn by the product as
 *   the strip, a jump to that bot message;
 * - the bot's reply quotes an EARLY person message (`quotedPersonMessage`): its
 *   bubble leads with the strip, a jump to that person's message.
 *
 * The fixture stands in for the one part that is the chat tile's: it
 * provides `ChatQuoteJumpContext` as the tile does - `jump` parks the request
 * in the real `useChatTranscriptJumpStore`, `isGone` is the real
 * `quoteTargetIsGone` - and consumes the parked request as the tile's effect
 * does, resolving the target through the tile's own resolvers
 * (`messageIdForTranscriptTarget`, `sentMessageAnchorId`) and handing the row
 * to the list as a `scrollRequest`. What the tile adds beyond that (the host
 * locating a row that is not loaded) needs the real `ChatTile`, and is not
 * here: this list holds every row.
 *
 * `window.__quoteJumpProbe.jumps()` reads the targets the strips jumped to.
 */

interface QuoteJumpProbe {
  readonly ready: true;
  /** The targets the strips asked the tile to jump to, oldest first. */
  readonly jumps: () => ReadonlyArray<QuoteJumpTarget>;
  /** The row ids the list was asked to land on, oldest first. */
  readonly landings: () => ReadonlyArray<string>;
}

declare global {
  interface Window {
    __quoteJumpProbe?: QuoteJumpProbe;
  }
}

const EPIC_ID = "courier-quote-jump-epic";
const CHAT_ID = "courier-quote-jump-chat";
const HOST_ID = "courier-quote-jump-host";
const VIEW_TAB_ID = "courier-quote-jump-tab";
const INSTANCE_ID = "courier-quote-jump-instance";
const VIEWER_ID = "courier-quote-jump-viewer";
const BOT_NAME = "Release helper";
const EXCHANGES = 32;
/** The early bot answer the person's late reply quotes. */
const QUOTED_BOT_EXCHANGE = 2;
/** The early person message the bot's late reply quotes. */
const QUOTED_PERSON_EXCHANGE = 3;
const SEND_TEXT = (exchange: number): string =>
  `Answer ${String(exchange)}: the notes for that package are consistent with the changelog, and nothing in them needs a follow-up from you.`;
const QUESTION_TEXT = (exchange: number): string =>
  `Question ${String(exchange)}: can you check the release notes for the ${String(exchange)}th package?`;

function toolSegment(id: string, extra: Partial<ToolSegment>): ToolSegment {
  return {
    id,
    kind: "tool",
    toolName: "mcp__traycer_a2a__traycer_send_message",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: null,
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
    ...extra,
  };
}

function bubbleSend(
  id: string,
  message: string,
  quote: ToolSegment["quotedPersonMessage"],
): ToolSegment {
  return toolSegment(id, {
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message,
      responseId: `${id}-response`,
      expectReply: false,
    },
    ...(quote === undefined ? {} : { quotedPersonMessage: quote }),
  });
}

function botRow(index: number, at: number, send: ToolSegment): ChatMessage {
  return {
    ...makeMessageAt(index, "assistant", at),
    completedAt: at + 10,
    persistentMessageId: `record-${String(index)}`,
    segments: [send],
  };
}

function conversation(): ChatMessage[] {
  const rows: ChatMessage[] = [];
  for (let exchange = 0; exchange < EXCHANGES; exchange += 1) {
    const at = 1_000 + exchange * 100;
    rows.push({
      ...makeMessageAt(exchange * 2, "user", at),
      content: QUESTION_TEXT(exchange),
    });
    rows.push(
      botRow(
        exchange * 2 + 1,
        at + 10,
        bubbleSend(`send-${String(exchange)}`, SEND_TEXT(exchange), undefined),
      ),
    );
  }
  const at = 1_000 + EXCHANGES * 100;
  const typed = "Thanks, that is the one I meant.";
  // The person's reply, quoting an early bot message as the chat sends it.
  rows.push({
    ...makeMessageAt(EXCHANGES * 2, "user", at),
    content: typed,
    structuredContent: replyContent({
      author: BOT_NAME,
      quoted: SEND_TEXT(QUOTED_BOT_EXCHANGE),
      typed: [typed],
    }),
    senderUserId: VIEWER_ID,
  });
  // The bot's reply, quoting an early person message.
  rows.push(
    botRow(
      EXCHANGES * 2 + 1,
      at + 10,
      bubbleSend(
        "send-late",
        "Understood, here is the follow-up for that one.",
        {
          messageId: `message-${String(QUOTED_PERSON_EXCHANGE * 2)}`,
          text: QUESTION_TEXT(QUOTED_PERSON_EXCHANGE),
          senderUserId: VIEWER_ID,
        },
      ),
    ),
  );
  return rows;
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

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "courier-quote-jump",
  extra: {},
});

function Conversation(): ReactNode {
  const [messages] = useState<ChatMessage[]>(conversation);
  const [scrollRequest, setScrollRequest] =
    useState<ChatMessageScrollRequest | null>(null);
  const [jumps, setJumps] = useState<readonly QuoteJumpTarget[]>([]);
  const [landings, setLandings] = useState<readonly string[]>([]);
  const subagentDrillIn = useSubagentDrillIn(true);
  const requestTileJump = useChatTranscriptJumpStore((s) => s.requestTileJump);
  const consumeJump = useChatTranscriptJumpStore((s) => s.consumeJump);
  const parked = useChatTranscriptJumpStore((s) =>
    chatTranscriptJumpForTile(
      s.requestsByChatId[chatTranscriptJumpKey(HOST_ID, CHAT_ID)],
      INSTANCE_ID,
    ),
  );

  useLayoutEffect(() => {
    setInstanceLive(INSTANCE_ID, true);
  }, []);
  useLayoutEffect(() => {
    window.__quoteJumpProbe = {
      ready: true,
      jumps: () => jumps,
      landings: () => landings,
    };
    return () => {
      window.__quoteJumpProbe = undefined;
    };
  }, [jumps, landings]);

  // What `chat-tile.tsx` provides in both views: the jump parks a request for
  // this tile, and `isGone` is the real rule over the rows this tile holds.
  const quoteJump = useMemo<ChatQuoteJump>(
    () => ({
      jump: (target) => {
        setJumps((before) => [...before, target]);
        requestTileJump(HOST_ID, CHAT_ID, INSTANCE_ID, target);
      },
      isGone: (target) =>
        quoteTargetIsGone({ target, messages, transcriptWindow: null }),
    }),
    [messages, requestTileJump],
  );

  // The tile's effect on a parked request: resolve the row with the tile's own
  // resolvers, hand it to the list, and consume the request.
  useEffect(() => {
    if (parked === undefined) return;
    const target = parked.target;
    let rowId: string | null = null;
    if (target.kind === "message") {
      rowId = messageIdForTranscriptTarget(messages, target.messageId);
    } else if (target.kind === "sent-message") {
      rowId = sentMessageAnchorId(messages, target);
    }
    if (rowId === null) return;
    const landing = rowId;
    const { requestId } = parked;
    // Handed on after the effect, as the tile's own landing is, rather than
    // set while the effect runs.
    queueMicrotask(() => {
      setLandings((before) => [...before, landing]);
      setScrollRequest({
        kind: "message",
        messageId: landing,
        blockId: null,
        requestId,
      });
      consumeJump(HOST_ID, CHAT_ID, requestId);
    });
  }, [consumeJump, messages, parked]);

  const noop = useCallback(() => undefined, []);
  return (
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
                getMessageActions={() => null}
                nextStepActions={null}
                instanceId={INSTANCE_ID}
                visible
                systemOverlayActive={false}
                scrollRequest={scrollRequest}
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

export function CourierQuoteJumpFixture(): ReactNode {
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

mountFixturePage(() => <CourierQuoteJumpFixture />);
