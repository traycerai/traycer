import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import {
  ChatMessages,
  type ChatMessageScrollRequest,
  type ChatScrollRequestOutcome,
} from "@/components/chat/chat-messages";
import { ElementHeightCapOverrideContext } from "@/components/chat/element-height-cap";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  ChatQuoteJumpContext,
  useChatQuoteJumpValue,
} from "@/components/chat/chat-quote-jump";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import { CourierReplyBar } from "@/components/courier/courier-reply-bar";
import { courierReplyQuoteNode } from "@/components/courier/courier-reply-quote";
import {
  botChatView,
  CourierSkinContext,
} from "@/components/courier/courier-skin-context";
import { DetailedBotScope } from "@/components/courier/detailed-bot-scope";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import {
  landingBlockIdForJumpTarget,
  messageIdForBlock,
  messageIdForTranscriptTarget,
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
  type BotChatView,
  type ChatTranscriptJumpTarget,
} from "@/stores/chats/chat-transcript-jump-store";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";
import {
  clearCourierReply,
  setCourierReply,
} from "@/stores/courier/courier-reply-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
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
 * person's message, then the bot's reply. The bot's early reply is one turn
 * of three sends to the person. Late in the chat:
 *
 * - the person's reply quotes the MIDDLE of those three sends by its block id,
 *   as the chat sends a reply (`courierReplyQuoteNode`): the product draws it
 *   as the strip, a jump to that send, not to the first part of the turn;
 * - the bot's reply quotes an EARLY person message (`quotedPersonMessage`): its
 *   bubble leads with the strip, a jump to that person's message.
 *
 * The fixture stands in for the one part that is the chat tile's: it provides
 * `ChatQuoteJumpContext` from the real `useChatQuoteJumpValue` - `jump` parks
 * the request in the real `useChatTranscriptJumpStore` - and consumes the
 * parked request as the tile's effect does, resolving the row with the tile's
 * own resolvers (`messageIdForBlock` for a block, as `scrollToBlock` does,
 * `messageIdForTranscriptTarget` for a message) and handing it to the list as
 * a `scrollRequest`. Cold mode starts with a slice and models the tile holding
 * the parked request until the missing row arrives.
 *
 * `window.__quoteJumpProbe.jumps()` reads the targets the strips jumped to.
 */

interface QuoteJumpProbe {
  readonly ready: true;
  /** The targets the strips asked the tile to jump to, oldest first. */
  readonly jumps: () => ReadonlyArray<ChatTranscriptJumpTarget>;
  /** The row ids the list was asked to land on, oldest first. */
  readonly landings: () => ReadonlyArray<string>;
  /** Parks `target` for the tile, as the Bots search does on opening a hit. */
  readonly requestJump: (target: ChatTranscriptJumpTarget) => void;
  /** Parks a gliding `target` for the tile, as pressing a reply quote does. */
  readonly requestGlideJump: (target: ChatTranscriptJumpTarget) => void;
  /** Toggles Settings "Panel animations" (`useThemeLibraryStore.panelAnimations`). */
  readonly setPanelAnimations: (enabled: boolean) => void;
  /** Appends a new bot reply at the bottom of the transcript. */
  readonly appendMessage: (text: string) => void;
  /** Appends more text to the latest bot reply, as a streaming reply grows. */
  readonly growLastMessage: (extraText: string) => void;
  /** Switches between Focus (`true`) and Detailed (`false`) views, keying the list. */
  readonly switchView: (courier: boolean) => void;
  /** Requests handed to `ChatMessages`, oldest first. */
  readonly issuedRequests: () => ReadonlyArray<{
    readonly requestId: number;
    readonly messageId: string | null;
    readonly blockId: string | null;
    readonly glide: BotChatView | undefined;
  }>;
  /** Outcomes reported by `ChatMessages.onScrollRequestSettled`, oldest first. */
  readonly outcomes: () => ReadonlyArray<{
    readonly requestId: number;
    readonly outcome: ChatScrollRequestOutcome;
  }>;
  /** Toggles `PaneVisibilityContext` and `ChatMessages.visible`. */
  readonly setPaneVisible: (visible: boolean) => void;
  /** Jumps the transcript to its end (`kind: "end"`). */
  readonly jumpToEnd: () => void;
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
/** The early turn of three sends, whose middle one the person's late reply quotes. */
const MULTI_SEND_EXCHANGE = 2;
const MULTI_SEND_IDS = ["send-2-a", "send-2-b", "send-2-c"] as const;
const MIDDLE_SEND_ID = MULTI_SEND_IDS[1];
/** The early person message the bot's late reply quotes. */
const QUOTED_PERSON_EXCHANGE = 3;
const SEND_TEXT = (exchange: number, part: string): string =>
  `Answer ${String(exchange)}${part}: the notes for that package are consistent with the changelog, and nothing in them needs a follow-up from you.`;
/**
 * `?split=1` draws one bot record as two rows around work the bots view does
 * not draw: the first holds a send to the person, the second only private
 * prose, as a record with a steer in it is projected. `?split=retry` instead
 * holds a refused send of the same text in the first row, and its completed
 * retry, after the steer, in the second.
 */
const PARAMS = new URLSearchParams(window.location.search);
const THEME = PARAMS.get("theme");
if (THEME === "dark" || THEME === "light") {
  useSettingsStore.getState().setTheme(THEME);
}
const SPLIT_MODE = PARAMS.get("split");
const SPLIT = SPLIT_MODE === "1" || SPLIT_MODE === "retry";
/** `?view=detailed` opens the chat in its Detailed view. */
const STARTS_DETAILED = PARAMS.get("view") === "detailed";
/**
 * `?replies=1` is a short conversation instead: the person replies to a long
 * bot message, to a short one, and to one no longer in the chat.
 */
const REPLIES_MODE = PARAMS.get("replies") === "1";
/** `?blockquote=1` appends a person bubble holding a plain markdown blockquote. */
const WITH_BLOCKQUOTE = PARAMS.get("blockquote") === "1";
/**
 * `?glide=1` adds a near reply quote (~1.5 viewports up) and a second near
 * target for mid-glide retargeting alongside the existing far reply quotes.
 */
const GLIDE_MODE = PARAMS.get("glide") === "1";
/** `?readyQuote=1` adds a quote to the near reply at the tail of the list. */
const READY_QUOTE_MODE = PARAMS.get("readyQuote") === "1";
const NEAR_EXCHANGE = 26;
const RETARGET_EXCHANGE = 23;
const READY_QUOTE_TARGET_MESSAGE_ID = `message-${String(EXCHANGES * 2 + 2)}`;
const READY_QUOTE_TARGET_TEXT = "Checking the near question just above.";
if (PARAMS.get("panelAnimations") === "0") {
  useThemeLibraryStore.setState({ panelAnimations: false });
}
/** `?tallCard=75` repeats `send-2-b`'s text N times so the quoted card is tall. */
const TALL_CARD_PARAM = Number(PARAMS.get("tallCard") ?? "0");
const TALL_CARD_REPEAT =
  Number.isFinite(TALL_CARD_PARAM) && TALL_CARD_PARAM > 1
    ? Math.floor(TALL_CARD_PARAM)
    : 1;
/** `?heightCap=12500` overrides the transcript element height cap via context. */
const HEIGHT_CAP_PARAM = Number(PARAMS.get("heightCap") ?? "0");
const HEIGHT_CAP_OVERRIDE =
  Number.isFinite(HEIGHT_CAP_PARAM) && HEIGHT_CAP_PARAM > 0
    ? Math.floor(HEIGHT_CAP_PARAM)
    : null;
/**
 * `?cold=46` (or `48`) starts with only rows from that index to the tail loaded;
 * when a parked jump targets an unloaded row, the full conversation loads 300 ms
 * later while the parked request stays pending.
 */
const COLD_PARAM = PARAMS.get("cold");
const COLD_START_INDEX =
  COLD_PARAM !== null && /^\d+$/u.test(COLD_PARAM) ? Number(COLD_PARAM) : null;
const COLD_HYDRATION_DELAY_MS = 300;
/**
 * `?markdown=bold|link|code|list` puts markdown in `MIDDLE_SEND_ID`, quotes it
 * raw in the late reply bubble, and arms `CourierReplyBar` for that send.
 */
const MARKDOWN_SAMPLES: Readonly<Record<string, string | undefined>> = {
  bold: "**The database change** (cloud, staging first): check the migration notes before rolling out.",
  link: "Follow [the runbook](https://example.com/runbook) before starting the rollout.",
  code: "Run `bun run setup` in the workspace root before starting.",
  list: "- first step\n- second step",
};
const MARKDOWN_PARAM = PARAMS.get("markdown");
const MARKDOWN_SAMPLE =
  MARKDOWN_PARAM !== null && Object.hasOwn(MARKDOWN_SAMPLES, MARKDOWN_PARAM)
    ? (MARKDOWN_SAMPLES[MARKDOWN_PARAM] ?? null)
    : null;
const SPLIT_EXCHANGE = 5;
const SPLIT_RECORD = "record-split";
const SPLIT_SEND_ID = "send-split";
const SPLIT_SEND_TEXT = "The release shipped to every region";
const SPLIT_PROSE = "Private working notes the bots view does not draw";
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

function botRow(
  index: number,
  at: number,
  sends: ReadonlyArray<ToolSegment>,
): ChatMessage {
  return {
    ...makeMessageAt(index, "assistant", at),
    completedAt: at + 10,
    persistentMessageId: `record-${String(index)}`,
    segments: sends,
  };
}

function middleSendBody(): string {
  if (MARKDOWN_SAMPLE !== null) return MARKDOWN_SAMPLE;
  const base = SEND_TEXT(MULTI_SEND_EXCHANGE, "b");
  if (TALL_CARD_REPEAT <= 1) return base;
  return Array.from({ length: TALL_CARD_REPEAT }, () => base).join(" ");
}

const LONG_TEXT = [
  "The rollout plan for the new inbox is ready. Here is each step and what would make us stop.",
  "",
  "**Monday.** Open it to five teammates. Leave the old inbox available until everyone has tried both, and ask each of them for one thing that got slower.",
  "",
  "**Tuesday.** Read the replies. If any reply landed in a different conversation, stop here and turn the new inbox off for everyone.",
  "",
  "**Wednesday.** Open it to the support team. They work from phones in the morning, so check the phone layout with them before anything else.",
  "",
  "- Unread counts match on both devices",
  "- A reply sent while offline arrives once",
  "- Search finds a message from the old inbox",
  "",
  "**Thursday.** Open it to everyone, with the old inbox still one click away in Settings.",
  "",
  "**Friday.** Remove the old inbox if nobody went back to it for a full day. If somebody did, ask them why and move this step to the next week.",
].join("\n");
const SHORT_TEXT = "The invites went out at 9:40.";
const GONE_TEXT = [
  "Three people have not opened the new inbox yet: Mira, Jonas and Priya. Mira is on leave until Thursday, and the other two were only added this morning.",
  "",
  "I can remind Jonas and Priya now, or wait until tomorrow so it does not feel like pressure on their first day.",
  "",
  "If you want a reminder, it would say that the old inbox is still there and that switching back takes one click.",
].join("\n");

function saidRow(index: number, at: number, text: string): ChatMessage {
  return { ...makeMessageAt(index, "user", at), content: text };
}

function repliedRow(
  index: number,
  at: number,
  text: string,
  quoted: { readonly text: string; readonly blockId: string },
): ChatMessage {
  return {
    ...saidRow(index, at, text),
    structuredContent: {
      type: "doc",
      content: [
        courierReplyQuoteNode({
          author: BOT_NAME,
          text: quoted.text,
          quoted: { kind: "block", blockId: quoted.blockId },
        }),
        { type: "paragraph", content: [{ type: "text", text }] },
      ],
    },
  };
}

function repliesConversation(): ChatMessage[] {
  const at = (index: number): number =>
    new Date(2026, 11, 21, 9, 30).getTime() + index * 240_000;
  const bot = (index: number, id: string, text: string): ChatMessage => ({
    ...botRow(index, at(index), [bubbleSend(id, text, undefined)]),
    completedAt: at(index) + 14_000,
  });
  return [
    saidRow(0, at(0), "How do we open the new inbox to the team?"),
    bot(1, "send-long", LONG_TEXT),
    saidRow(2, at(2), "Good. Send the invites for Monday."),
    bot(3, "send-short", SHORT_TEXT),
    repliedRow(
      4,
      at(4),
      "Move Wednesday to Thursday, the support team is away.",
      { text: LONG_TEXT, blockId: "send-long" },
    ),
    bot(5, "send-ack-1", "Done. Wednesday and Thursday are swapped."),
    repliedRow(6, at(6), "Thanks, I got mine.", {
      text: SHORT_TEXT,
      blockId: "send-short",
    }),
    bot(7, "send-ack-2", "Good to know it arrived."),
    repliedRow(8, at(8), "Wait until tomorrow.", {
      text: GONE_TEXT,
      blockId: "send-not-in-this-chat",
    }),
    bot(9, "send-ack-3", "Will do. I will remind them tomorrow at 10."),
  ];
}

function conversation(): ChatMessage[] {
  const rows: ChatMessage[] = [];
  for (let exchange = 0; exchange < EXCHANGES; exchange += 1) {
    const at = 1_000 + exchange * 100;
    rows.push({
      ...makeMessageAt(exchange * 2, "user", at),
      content: QUESTION_TEXT(exchange),
    });
    if (SPLIT && exchange === SPLIT_EXCHANGE) {
      const retry = SPLIT_MODE === "retry";
      const first = retry
        ? [
            {
              ...bubbleSend("send-errored", SPLIT_SEND_TEXT, undefined),
              status: "errored" as const,
            },
          ]
        : [bubbleSend(SPLIT_SEND_ID, SPLIT_SEND_TEXT, undefined)];
      rows.push({
        ...botRow(exchange * 2 + 1, at + 10, first),
        persistentMessageId: SPLIT_RECORD,
      });
      rows.push({
        ...(retry
          ? botRow(900, at + 20, [
              bubbleSend("send-retry", SPLIT_SEND_TEXT, undefined),
            ])
          : {
              ...makeMessageAt(900, "assistant", at + 20),
              completedAt: at + 30,
            }),
        content: SPLIT_PROSE,
        persistentMessageId: SPLIT_RECORD,
      });
      continue;
    }
    const sends =
      exchange === MULTI_SEND_EXCHANGE
        ? MULTI_SEND_IDS.map((id) =>
            bubbleSend(
              id,
              id === MIDDLE_SEND_ID
                ? middleSendBody()
                : SEND_TEXT(exchange, id.slice(-1)),
              undefined,
            ),
          )
        : [
            bubbleSend(
              `send-${String(exchange)}`,
              SEND_TEXT(exchange, ""),
              undefined,
            ),
          ];
    rows.push(botRow(exchange * 2 + 1, at + 10, sends));
  }
  const at = 1_000 + EXCHANGES * 100;
  const typed = "Thanks, that is the one I meant.";
  // The person's reply, quoting an early bot message as the chat sends it.
  rows.push({
    ...makeMessageAt(EXCHANGES * 2, "user", at),
    content: typed,
    structuredContent: {
      type: "doc",
      content: [
        courierReplyQuoteNode({
          author: BOT_NAME,
          text: MARKDOWN_SAMPLE ?? SEND_TEXT(MULTI_SEND_EXCHANGE, "b"),
          quoted: { kind: "block", blockId: MIDDLE_SEND_ID },
        }),
        { type: "paragraph", content: [{ type: "text", text: typed }] },
      ],
    },
  });
  // The bot's reply, quoting an early person message.
  rows.push(
    botRow(EXCHANGES * 2 + 1, at + 10, [
      bubbleSend(
        "send-late",
        "Understood, here is the follow-up for that one.",
        {
          messageId: `message-${String(QUOTED_PERSON_EXCHANGE * 2)}`,
          text: QUESTION_TEXT(QUOTED_PERSON_EXCHANGE),
          senderUserId: VIEWER_ID,
        },
      ),
    ]),
  );
  if (GLIDE_MODE) {
    // A near person reply (~1.5 viewports up, inside `QUOTE_GLIDE_NEAR_VIEWPORTS`).
    rows.push({
      ...makeMessageAt(EXCHANGES * 2 + 2, "user", at + 20),
      content: "Checking the near question just above.",
      structuredContent: {
        type: "doc",
        content: [
          courierReplyQuoteNode({
            author: "You",
            text: QUESTION_TEXT(NEAR_EXCHANGE),
            quoted: {
              kind: "message",
              messageId: `message-${String(NEAR_EXCHANGE * 2)}`,
            },
          }),
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Checking the near question just above." },
            ],
          },
        ],
      },
    });
    // A second reply quote for mid-glide retargeting.
    rows.push(
      botRow(EXCHANGES * 2 + 3, at + 30, [
        bubbleSend(
          "send-late-retarget",
          "And here is the note for the other question.",
          {
            messageId: `message-${String(RETARGET_EXCHANGE * 2)}`,
            text: QUESTION_TEXT(RETARGET_EXCHANGE),
            senderUserId: VIEWER_ID,
          },
        ),
      ]),
    );
    if (READY_QUOTE_MODE) {
      rows.push({
        ...makeMessageAt(EXCHANGES * 2 + 4, "user", at + 40),
        content: "Checking the question just above.",
        structuredContent: {
          type: "doc",
          content: [
            courierReplyQuoteNode({
              author: "You",
              text: READY_QUOTE_TARGET_TEXT,
              quoted: {
                kind: "message",
                messageId: READY_QUOTE_TARGET_MESSAGE_ID,
              },
            }),
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Checking the question just above." },
              ],
            },
          ],
        },
      });
    }
  }
  if (WITH_BLOCKQUOTE) {
    rows.push({
      ...makeMessageAt(EXCHANGES * 2 + 2, "user", at + 20),
      content: "> A quoted sentence.\n\nMy reply below it.",
      structuredContent: {
        type: "doc",
        content: [
          {
            type: "blockquote",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "A quoted sentence." }],
              },
            ],
          },
          {
            type: "paragraph",
            content: [{ type: "text", text: "My reply below it." }],
          },
        ],
      },
    });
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

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "courier-quote-jump",
  extra: {},
});

const FULL_CONVERSATION = REPLIES_MODE ? repliesConversation() : conversation();

/** What the tile provides around the list in each view. */
function ViewScope(props: {
  readonly courierSkin: boolean;
  readonly messages: ReadonlyArray<ChatMessage>;
  readonly children: ReactNode;
}): ReactNode {
  if (!props.courierSkin) {
    return (
      <DetailedBotScope chatId={CHAT_ID}>{props.children}</DetailedBotScope>
    );
  }
  return (
    <CourierConversationScope
      taskId={EPIC_ID}
      chatId={CHAT_ID}
      sessionHostId={HOST_ID}
      messageInput
      loaded
      messages={props.messages}
      transcriptWindow={null}
    >
      {props.children}
    </CourierConversationScope>
  );
}

function Conversation(): ReactNode {
  const [messages, setMessages] = useState<ChatMessage[]>(() =>
    COLD_START_INDEX === null
      ? FULL_CONVERSATION
      : FULL_CONVERSATION.slice(COLD_START_INDEX),
  );
  const [courierSkin, setCourierSkin] = useState(!STARTS_DETAILED);
  const quoteView = botChatView(courierSkin);
  const [paneVisible, setPaneVisible] = useState(true);
  const [scrollRequest, setScrollRequest] =
    useState<ChatMessageScrollRequest | null>(null);
  const [jumps, setJumps] = useState<readonly ChatTranscriptJumpTarget[]>([]);
  const [landings, setLandings] = useState<readonly string[]>([]);
  const [issuedRequests, setIssuedRequests] = useState<
    ReadonlyArray<{
      readonly requestId: number;
      readonly messageId: string | null;
      readonly blockId: string | null;
      readonly glide: BotChatView | undefined;
    }>
  >([]);
  const [outcomes, setOutcomes] = useState<
    readonly {
      readonly requestId: number;
      readonly outcome: ChatScrollRequestOutcome;
    }[]
  >([]);
  const coldHydrationScheduledRef = useRef(false);
  const heldRequestIdRef = useRef<number | null>(null);
  const endRequestIdRef = useRef(10_000);
  const subagentDrillIn = useSubagentDrillIn(true);
  const requestTileJump = useChatTranscriptJumpStore((s) => s.requestTileJump);
  const requestTileGlideJump = useChatTranscriptJumpStore(
    (s) => s.requestTileGlideJump,
  );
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
    if (MARKDOWN_SAMPLE === null) return undefined;
    setCourierReply(
      { hostId: HOST_ID, chatId: CHAT_ID },
      {
        author: BOT_NAME,
        text: MARKDOWN_SAMPLE,
        quoted: { kind: "block", blockId: MIDDLE_SEND_ID },
      },
    );
    return () => {
      clearCourierReply({ hostId: HOST_ID, chatId: CHAT_ID });
    };
  }, []);
  // What `chat-tile.tsx` provides: a reply quote parks a gliding jump for this
  // tile, while a non-quote jump (`requestJump`, as Bots search parks) lands in
  // one frame.
  const quoteJumpAction = useCallback(
    (target: ChatTranscriptJumpTarget): void => {
      setJumps((before) => [...before, target]);
      requestTileGlideJump(HOST_ID, CHAT_ID, INSTANCE_ID, {
        target,
        view: quoteView,
      });
    },
    [quoteView, requestTileGlideJump],
  );
  const requestJumpAction = useCallback(
    (target: ChatTranscriptJumpTarget): void => {
      setJumps((before) => [...before, target]);
      requestTileJump(HOST_ID, CHAT_ID, INSTANCE_ID, target);
    },
    [requestTileJump],
  );
  const setPanelAnimations = useCallback((enabled: boolean): void => {
    useThemeLibraryStore.setState({ panelAnimations: enabled });
  }, []);
  const appendMessage = useCallback((text: string): void => {
    setMessages((before) => {
      const nextIndex = before.length + 100;
      const at = 10_000 + nextIndex * 10;
      return [
        ...before,
        botRow(nextIndex, at, [
          bubbleSend(`send-appended-${String(nextIndex)}`, text, undefined),
        ]),
      ];
    });
  }, []);
  const growLastMessage = useCallback((extraText: string): void => {
    setMessages((before) => {
      const last = before.at(-1);
      if (last === undefined) return before;
      const segments = last.segments;
      const lastSeg = segments.at(-1);
      if (
        lastSeg === undefined ||
        lastSeg.kind !== "tool" ||
        lastSeg.agentMessageSend === null
      ) {
        return before;
      }
      const grown: ToolSegment = {
        ...lastSeg,
        agentMessageSend: {
          ...lastSeg.agentMessageSend,
          message: `${lastSeg.agentMessageSend.message}\n\n${extraText}`,
        },
      };
      return [
        ...before.slice(0, -1),
        {
          ...last,
          segments: [...segments.slice(0, -1), grown],
        },
      ];
    });
  }, []);
  const switchView = useCallback((courier: boolean): void => {
    setCourierSkin(courier);
  }, []);
  const jumpToEnd = useCallback((): void => {
    endRequestIdRef.current += 1;
    setIssuedRequests((before) => [
      ...before,
      {
        requestId: endRequestIdRef.current,
        messageId: null,
        blockId: null,
        glide: undefined,
      },
    ]);
    setScrollRequest({
      kind: "end",
      requestId: endRequestIdRef.current,
      animated: false,
    });
  }, []);
  const onSurfaceScrollRequestSettled = useCallback(
    (requestId: number, outcome: ChatScrollRequestOutcome): void => {
      setOutcomes((before) => [...before, { requestId, outcome }]);
      setScrollRequest((current) =>
        current?.requestId === requestId ? null : current,
      );
    },
    [],
  );
  useLayoutEffect(() => {
    window.__quoteJumpProbe = {
      ready: true,
      jumps: () => jumps,
      landings: () => landings,
      requestJump: requestJumpAction,
      requestGlideJump: quoteJumpAction,
      issuedRequests: () => issuedRequests,
      setPanelAnimations,
      appendMessage,
      growLastMessage,
      switchView,
      outcomes: () => outcomes,
      setPaneVisible,
      jumpToEnd,
    };
    return () => {
      window.__quoteJumpProbe = undefined;
    };
  }, [
    appendMessage,
    growLastMessage,
    issuedRequests,
    jumpToEnd,
    jumps,
    landings,
    outcomes,
    quoteJumpAction,
    requestJumpAction,
    setPanelAnimations,
    switchView,
  ]);

  const quoteJump = useChatQuoteJumpValue({
    memberName: () => null,
    enabled: true,
    jump: quoteJumpAction,
    messages,
    transcriptWindow: null,
  });

  // The tile's effect on a parked request: resolve the row with the tile's own
  // resolvers, hand it to the list, and consume the request. In cold mode, if
  // the row is not loaded yet, hydrate the full conversation 300 ms later while
  // keeping the parked request pending.
  useEffect(() => {
    if (parked === undefined) return;
    const target = parked.target;
    let rowId: string | null = null;
    if (target.kind === "message") {
      rowId = messageIdForTranscriptTarget(messages, target.messageId);
    } else if (target.kind === "block") {
      rowId = messageIdForBlock(messages, target.blockId);
    } else if (target.kind === "person-reply") {
      const sendId = landingBlockIdForJumpTarget(messages, target);
      rowId = sendId === null ? null : messageIdForBlock(messages, sendId);
    }
    if (rowId === null) {
      heldRequestIdRef.current = parked.requestId;
      if (COLD_START_INDEX !== null && !coldHydrationScheduledRef.current) {
        coldHydrationScheduledRef.current = true;
        window.setTimeout(() => {
          setMessages(FULL_CONVERSATION);
        }, COLD_HYDRATION_DELAY_MS);
      }
      return;
    }
    const landing = rowId;
    const blockId = landingBlockIdForJumpTarget(messages, target);
    const { requestId } = parked;
    const held = heldRequestIdRef.current === requestId;
    if (held) heldRequestIdRef.current = null;
    const glide = held ? undefined : parked.glide;
    // Handed on after the effect, as the tile's own landing is, rather than
    // set while the effect runs.
    queueMicrotask(() => {
      setLandings((before) => [...before, landing]);
      setIssuedRequests((before) => [
        ...before,
        {
          requestId,
          messageId: landing,
          blockId,
          glide,
        },
      ]);
      setScrollRequest({
        kind: "message",
        messageId: landing,
        blockId,
        requestId,
        ...(glide === undefined ? {} : { glide }),
      });
      consumeJump(HOST_ID, CHAT_ID, requestId);
    });
  }, [consumeJump, messages, parked]);

  const noop = useCallback(() => undefined, []);
  return (
    <PaneVisibilityContext value={paneVisible}>
      <ElementHeightCapOverrideContext value={HEIGHT_CAP_OVERRIDE}>
        <CourierSkinContext value={courierSkin}>
          <ChatQuoteJumpContext value={quoteJump}>
            <div
              className="flex min-h-0 flex-1 flex-col"
              style={{ display: paneVisible ? undefined : "none" }}
              data-chat-keyboard-scroll-scope=""
              data-active="true"
            >
              <TileMinimapScope tileInstanceId={INSTANCE_ID}>
                <ViewScope courierSkin={courierSkin} messages={messages}>
                  <ChatMessages
                    key={courierSkin ? "courier" : "transcript"}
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
                    visible={paneVisible}
                    systemOverlayActive={false}
                    scrollRequest={scrollRequest}
                    onScrollRequestSettled={onSurfaceScrollRequestSettled}
                    onReaderMoved={null}
                    layoutHandleRef={null}
                    composerOverlayHeight={0}
                    subagentDrillIn={subagentDrillIn}
                  />
                  {MARKDOWN_SAMPLE !== null ? (
                    <div
                      className="border-t border-border bg-background px-4 py-3"
                      data-chat-composer=""
                    >
                      <CourierReplyBar hostId={HOST_ID} chatId={CHAT_ID} />
                    </div>
                  ) : null}
                </ViewScope>
              </TileMinimapScope>
            </div>
          </ChatQuoteJumpContext>
        </CourierSkinContext>
      </ElementHeightCapOverrideContext>
    </PaneVisibilityContext>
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
