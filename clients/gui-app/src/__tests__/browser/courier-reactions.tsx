import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR } from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import {
  personReactionContent,
  type PersonReactionEmoji,
  type PersonReactionWrite,
} from "@traycer/protocol/host/courier/person-reaction";
import { recordNegotiatedStreamMethodVersions } from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { ChatMessages } from "@/components/chat/chat-messages";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import { pairCourierReactions } from "@/components/courier/courier-reaction-pairing";
import {
  CourierReactionsContext,
  type CourierReactionsValue,
} from "@/components/courier/courier-reactions-context";
import { useHostServesPersonReactions } from "@/components/courier/courier-reaction-gate";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";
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

/**
 * REACTIONS BETWEEN A PERSON AND A BOT, in real Chrome.
 *
 * The real `ChatMessages` list in a bot's conversation
 * (`CourierConversationScope`), over a few exchanges: the person's message,
 * then the bot's reply. The reactions are the product's own: paired by
 * `pairCourierReactions` from rows, a bot's as a `traycer_react` tool call on
 * its assistant row, a person's as a user row holding `personReactionContent`,
 * and handed to the bubbles by the real `CourierReactionsContext`.
 * `window.__reactionsProbe` adds rows and switches the view.
 *
 * The last exchange (`message-8`, `message-9`) starts with the bot's 👍 under
 * the person's message, and the viewer's ❤️ and Ada's 🎉 under the bot's reply.
 * Before it, Ada's message (left-aligned) carries the bot's 😄.
 */

interface ReactionsProbe {
  readonly ready: true;
  /** The bot reacts to a person's message (`null` takes it back), as a new assistant row. */
  readonly botReacts: (
    messageId: string,
    emoji: PersonReactionEmoji | null,
  ) => void;
  /** A person reacts to the last bot reply (`null` takes it back), as a new row; the viewer's may still be sending. */
  readonly personReacts: (reaction: {
    readonly person: "viewer" | "ada";
    readonly emoji: PersonReactionEmoji | null;
    readonly sending: boolean;
  }) => void;
  /** Draws the conversation as the Detailed view does (`true`) or as bubbles. */
  readonly setDetailed: (detailed: boolean) => void;
  /** The host's `chat.subscribe` minor, as a handshake negotiates it (`null`: none yet). */
  readonly setHostMinor: (minor: number | null) => void;
  /** The host stores what the viewer sent: their rows stop saying Sending. */
  readonly landSent: () => void;
  /** The reactions the viewer's presses have sent, in order. */
  readonly sent: () => ReadonlyArray<PersonReactionWrite>;
}

declare global {
  interface Window {
    __reactionsProbe?: ReactionsProbe;
  }
}

useSettingsStore.getState().setTheme("dark");

const EPIC_ID = "courier-reactions-epic";
const CHAT_ID = "courier-reactions-chat";
const HOST_ID = "courier-reactions-host";
const VIEW_TAB_ID = "courier-reactions-tab";
const INSTANCE_ID = "courier-reactions-instance";
const VIEWER_ID = "courier-reactions-viewer";
const ADA_ID = "courier-reactions-ada";
const BOT_NAME = "Release helper";
const EXCHANGES = 5;
const TEAMMATE_ROW_INDEX = 900;
const TEAMMATE_ROW = `message-${String(TEAMMATE_ROW_INDEX)}`;
/** The last exchange: its person message and the bot's reply to it. */
const LAST_PERSON_ROW = `message-${String((EXCHANGES - 1) * 2)}`;
const LAST_SEND_ID = `send-${String(EXCHANGES - 1)}`;
const LAST_RECORD_ID = `record-${String(EXCHANGES - 1)}`;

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

function bubbleSend(id: string, message: string): ToolSegment {
  return toolSegment(id, {
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message,
      responseId: `${id}-response`,
      expectReply: false,
    },
  });
}

function reactCall(
  id: string,
  reaction: ToolSegment["personReaction"],
): ToolSegment {
  return toolSegment(id, {
    toolName: "mcp__traycer_a2a__traycer_react",
    ...(reaction === undefined ? {} : { personReaction: reaction }),
  });
}

function exchanges(): ChatMessage[] {
  const rows: ChatMessage[] = [];
  for (let exchange = 0; exchange < EXCHANGES; exchange += 1) {
    const at = 1_000 + exchange * 100;
    if (exchange === EXCHANGES - 1) {
      // A teammate's message, drawn on the left, before the last exchange.
      rows.push({
        ...makeMessageAt(TEAMMATE_ROW_INDEX, "user", at - 50),
        id: TEAMMATE_ROW,
        content: "Ada asks: does the changelog mention the rename?",
        senderUserId: ADA_ID,
        senderLabel: "Ada",
      });
    }
    rows.push({
      ...makeMessageAt(exchange * 2, "user", at),
      content: `Question ${String(exchange)}: can you check the release notes for the ${String(exchange)}th package?`,
    });
    const last = exchange === EXCHANGES - 1;
    rows.push({
      ...makeMessageAt(exchange * 2 + 1, "assistant", at + 10),
      completedAt: at + 20,
      persistentMessageId: `record-${String(exchange)}`,
      segments: [
        ...(last
          ? [
              reactCall("react-first", {
                messageId: LAST_PERSON_ROW,
                emoji: "👍",
              }),
              reactCall("react-teammate", {
                messageId: TEAMMATE_ROW,
                emoji: "😄",
              }),
            ]
          : []),
        bubbleSend(
          `send-${String(exchange)}`,
          `Answer ${String(exchange)}: the notes for that package are consistent with the changelog, and nothing in them needs a follow-up from you.`,
        ),
      ],
    });
  }
  rows.push(
    personReactionRow(1_000_000, VIEWER_ID, null, "❤️"),
    personReactionRow(1_000_001, ADA_ID, "Ada", "🎉"),
  );
  return rows;
}

function personReactionRow(
  index: number,
  senderUserId: string,
  senderLabel: string | null,
  emoji: PersonReactionEmoji | null,
): ChatMessage {
  return personReactionRowOn(index, senderUserId, senderLabel, {
    onMessageId: LAST_RECORD_ID,
    onBlockId: LAST_SEND_ID,
    emoji,
  });
}

function personReactionRowOn(
  index: number,
  senderUserId: string,
  senderLabel: string | null,
  reaction: PersonReactionWrite,
): ChatMessage {
  return {
    ...makeMessageAt(index, "user", 10_000 + index),
    structuredContent: personReactionContent(reaction),
    senderUserId,
    senderLabel,
  };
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

/** A host that handles reactions, as its handshake says; the page's probe moves it. */
function negotiateHostMinor(minor: number | null): void {
  recordNegotiatedStreamMethodVersions(
    HOST_ID,
    new Map(minor === null ? [] : [["chat.subscribe", { major: 1, minor }]]),
  );
}
negotiateHostMinor(CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR);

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
  requestIdPrefix: "courier-reactions",
  extra: {},
});

function Conversation(): ReactNode {
  const [messages, setMessages] = useState<ChatMessage[]>(exchanges);
  const [detailed, setDetailed] = useState(false);
  const subagentDrillIn = useSubagentDrillIn(true);
  const sent = useRef<PersonReactionWrite[]>([]);
  const servesReactions = useHostServesPersonReactions(HOST_ID);

  useLayoutEffect(() => {
    setInstanceLive(INSTANCE_ID, true);
    window.__reactionsProbe = {
      ready: true,
      setDetailed,
      setHostMinor: negotiateHostMinor,
      landSent: () => {
        setMessages((before) =>
          before.map((row) => ({ ...row, statusLabel: null })),
        );
      },
      sent: () => [...sent.current],
      personReacts: ({ person, emoji, sending }) => {
        setMessages((before) => {
          const row =
            person === "viewer"
              ? personReactionRow(
                  2_000_000 + before.length,
                  VIEWER_ID,
                  null,
                  emoji,
                )
              : personReactionRow(
                  2_000_000 + before.length,
                  ADA_ID,
                  "Ada",
                  emoji,
                );
          return [
            ...before,
            sending ? { ...row, statusLabel: "Sending" } : row,
          ];
        });
      },
      botReacts: (messageId, emoji) => {
        setMessages((before) => [
          ...before,
          {
            ...makeMessageAt(
              3_000_000 + before.length,
              "assistant",
              20_000 + before.length,
            ),
            completedAt: 20_001 + before.length,
            persistentMessageId: `record-react-${String(before.length)}`,
            segments: [
              reactCall(`react-${String(before.length)}`, { messageId, emoji }),
            ],
          },
        ]);
      },
    };
    return () => {
      window.__reactionsProbe = undefined;
    };
  }, []);

  // The viewer's send, as the tile makes it: one more row of theirs, saying
  // Sending until the probe lands it.
  const react = useMemo(
    () =>
      servesReactions
        ? (reaction: PersonReactionWrite): void => {
            sent.current.push(reaction);
            setMessages((before) => [
              ...before,
              {
                ...personReactionRowOn(
                  2_000_000 + before.length,
                  VIEWER_ID,
                  null,
                  reaction,
                ),
                statusLabel: "Sending",
              },
            ]);
          }
        : null,
    [servesReactions],
  );

  const reactions = useMemo(() => pairCourierReactions(messages), [messages]);
  const value = useMemo<CourierReactionsValue>(
    () => ({ reactions, viewerUserId: VIEWER_ID, react }),
    [reactions, react],
  );
  return (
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
  );
}

export function CourierReactionsFixture(): ReactNode {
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

mountFixturePage(() => <CourierReactionsFixture />);
