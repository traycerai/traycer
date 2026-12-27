import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { Bot } from "lucide-react";
import {
  ChatMessages,
  type ChatMessageScrollRequest,
} from "@/components/chat/chat-messages";
import { chatViewPersistenceIdentity } from "@/stores/chats/chat-tab-persistence-key";
import { peekSavedChatTabState } from "@/stores/chats/chat-tab-state-cache";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { CourierRowAuthorsContext } from "@/components/courier/courier-thread-context";
import { useCommGraphAgents } from "@/components/epic-canvas/comm-graph/use-comm-graph-agents";
import {
  useCommGraphComposition,
  useCommGraphRelayHostIds,
  type CommGraphHistoryState,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import { useEnvironmentArmGraphEvents } from "@/hooks/environment/use-environment-arms";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { createCommGraphCloudSubscriptionOpener } from "@/lib/comm-graph/comm-graph-cloud-stream-opener";
import { normalizeCloudEvent } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { getCommGraphCloudSubscriptionOpenerOverride } from "@/lib/comm-graph/comm-graph-opener-override";
import { dialableHostEndpointFor } from "@/lib/host/transport-key";
import { useDurableStreamTransportFactory } from "@/lib/host/use-durable-stream-transport";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { usePairConversation } from "@/components/agent-conversation/use-pair-conversation";
import { chatRow, threadParentId } from "@/components/task-bots/chat-rows";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useEpicChatRetractedOnAnyHost } from "@/lib/epic-selectors";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useCloseCanvasTileWithNestedFocus } from "@/components/epic-canvas/renderers/use-close-canvas-tile-with-nested-focus";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { conversationSideOf } from "@/components/courier/use-courier-exchange-peers";
import { courierPeerName } from "@/components/courier/courier-bot-exchanges";
import type { AgentConversationTileRef } from "@/stores/epics/canvas/types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import {
  agentConversation,
  compareBySentTime,
  isConversationMessage,
  type AgentConversation,
  type AgentConversationSides,
} from "@/components/agent-conversation/agent-conversation-rows";
import { useAgentConversationFocus } from "@/components/agent-conversation/agent-conversation-focus";

const NO_IDS: ReadonlySet<string> = new Set();

/**
 * The messages two chats of a task sent each other, read-only, as the bot
 * view draws a chat: a bubble per message with its writer's face and name, a
 * day line between days, oldest first. Read from the task's communication
 * log, a page of the pair at a time where the cloud serves that read, and
 * otherwise through the subscription the task already shares; either way it
 * opens no chat session and marks nothing read. Opened at the message its
 * line stands for, once that message has arrived, unless the reader has
 * moved by then.
 */
export function AgentConversationTile(props: {
  readonly node: AgentConversationTileRef;
  readonly viewTabId: string;
  /** The pane the tab is in. */
  readonly paneId: string;
  /** Whether the tab is the active one, which takes the keyboard. */
  readonly isActive: boolean;
}): ReactNode {
  const { node, viewTabId, paneId, isActive } = props;
  const gone = useConversationSideGone(node.fromChatId, node.toChatId);
  const close = useCloseCanvasTileWithNestedFocus(
    viewTabId,
    paneId,
    node.instanceId,
  );
  const { sides, key: sidesKey } = useConversationSides(
    node.fromChatId,
    node.toChatId,
  );
  // Hidden under another tab it is kept mounted, and then takes no keys.
  const paneVisible = usePaneVisible();
  const tabSelected = useTabBodySelected();
  const shown = paneVisible && tabSelected;
  const active = isActive && shown;
  // Once the pair read cannot serve this conversation, the tab reads the
  // task's whole feed for the rest of its life.
  const [feedOnly, setFeedOnly] = useState(false);
  const fallBack = useCallback(() => {
    setFeedOnly(true);
  }, []);
  const body = feedOnly ? (
    <FeedConversationBody
      node={node}
      sides={sides}
      active={active}
      visible={shown}
    />
  ) : (
    <PairConversationGate
      node={node}
      sides={sides}
      sidesKey={sidesKey}
      active={active}
      visible={shown}
      onFallback={fallBack}
    />
  );
  // One tree whether or not a side has gone, so the list underneath keeps its
  // place when the notice appears: the messages stay, since the log still
  // holds them, and a quiet line above says a side has gone, with Close.
  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-canvas">
      {gone ? (
        <ConversationGone
          onClose={() => {
            close("user");
          }}
        />
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col">{body}</div>
    </div>
  );
}

/**
 * Whether the pair read can be asked yet: it needs a cloud verdict and a
 * host to relay through. Until both exist the whole-feed body says where the
 * conversation stands; once they do, the pair body reads it. Leaves the tree
 * when the tab falls back for good, so a fallen-back tab watches the relays
 * once, in the whole-feed body.
 */
function PairConversationGate(props: {
  readonly node: AgentConversationTileRef;
  readonly sides: AgentConversationSides;
  readonly sidesKey: string;
  readonly active: boolean;
  readonly visible: boolean;
  readonly onFallback: () => void;
}): ReactNode {
  const { node, sides, sidesKey, active, visible, onFallback } = props;
  const { hostIds } = useCommGraphAgents(false);
  const tabHostId = useEpicSessionHostId();
  const { relayHostIds, directory, hasReadySessionFor } =
    useCommGraphRelayHostIds(hostIds, tabHostId);
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const [pairRelayHostId, setPairRelayHostId] = useState<string | null>(null);
  const relayHostId = nextPairRelayHostId(
    pairRelayHostId,
    relayHostIds,
    directory,
    hasReadySessionFor,
  );
  if (
    cloudAuthorized &&
    relayHostId !== null &&
    relayHostId !== pairRelayHostId
  ) {
    setPairRelayHostId(relayHostId);
  }
  const noRelay = directory !== undefined && relayHostId === null;
  const pairPossible = cloudAuthorized && !noRelay;
  // Before the paged read first runs, a missing verdict or relay only waits
  // (a tab opened during sign-in, or before the task's hosts are known, still
  // gets the paged read). It has run once it had a relay to page through;
  // after that, losing the verdict is a fallback like any other: the tab stays
  // on the whole-feed view for its life rather than remount the paged body
  // later. A relay is not lost here: a started read keeps its own until
  // another takes over, and falls back itself when that one's feed ends.
  const lostAfterStart = pairRelayHostId !== null && !cloudAuthorized;
  useEffect(() => {
    if (lostAfterStart) onFallback();
  }, [lostAfterStart, onFallback]);
  if (!pairPossible) {
    return (
      <FeedConversationBody
        node={node}
        sides={sides}
        active={active}
        visible={visible}
      />
    );
  }
  return (
    <PairConversationBody
      // A side that changes (a thread found later) starts the read again, and
      // so does another relay: it can serve another feed (a team computer its
      // environment's), so nothing read through one is carried on to the next.
      key={`${sidesKey}${SIDE}${pairRelayHostId ?? ""}`}
      node={node}
      sides={sides}
      relayHostId={relayHostId}
      active={active}
      visible={visible}
      onFallback={onFallback}
    />
  );
}

/**
 * The relay the pair is read through, given the one it is read through now.
 * That one stays until the directory lists another in its place. While the
 * directory is unknown, or lists none to dial, `relayHostIds` holds the task's
 * own hosts as a guess: enough to start a read, never to replace its relay.
 */
function nextPairRelayHostId(
  current: string | null,
  relayHostIds: ReadonlyArray<string>,
  directory: readonly HostDirectoryEntry[] | undefined,
  hasReadySessionFor: (hostId: string) => boolean,
): string | null {
  if (current === null) return relayHostIds.at(0) ?? null;
  if (directory === undefined) return current;
  const listed = relayHostIds.filter(
    (hostId) =>
      // The cloud is never a directory row, and is a relay only of a task it
      // serves.
      hostId === POOL_HOST_ID ||
      directory.some(
        (entry) =>
          entry.hostId === hostId &&
          dialableHostEndpointFor(entry, hasReadySessionFor(hostId)) !== null,
      ),
  );
  return listed.includes(current) ? current : (listed.at(0) ?? current);
}

/**
 * The conversation from its own pages (`usePairConversation`): the newest
 * messages at once, older ones as the reader scrolls to the top or the tab
 * lands on an older message, new ones live while the tab is shown. The task's
 * team environments' messages still come whole from their own arms
 * (`useEnvironmentArmGraphEvents`), merged in by event id.
 */
function PairConversationBody(props: {
  readonly node: AgentConversationTileRef;
  readonly sides: AgentConversationSides;
  readonly relayHostId: string | null;
  readonly active: boolean;
  readonly visible: boolean;
  readonly onFallback: () => void;
}): ReactNode {
  const { node, sides, relayHostId, active, visible, onFallback } = props;
  const relayClient = useHostClientForHostId(relayHostId);
  const openTransport = useDurableStreamTransportFactory();
  const openerOverride = getCommGraphCloudSubscriptionOpenerOverride();
  const opener = useMemo(
    () =>
      openerOverride ?? createCommGraphCloudSubscriptionOpener(openTransport),
    [openTransport, openerOverride],
  );
  const pair = usePairConversation({
    epicId: node.epicId,
    sides,
    relayHostId,
    // A null relay must not fall through to the tab's own host client.
    client: relayHostId === null ? null : relayClient,
    opener,
    visible,
  });
  useEffect(() => {
    if (pair.status === "fallback") onFallback();
  }, [onFallback, pair.status]);
  const arm = useEnvironmentArmGraphEvents(node.epicId);
  const armMessages = useMemo(
    () => pairArmMessages(arm.events, sides),
    [arm.events, sides],
  );
  const events = useMemo(
    () => mergedPairEvents(pair.events, armMessages),
    [armMessages, pair.events],
  );
  const [previous, setPrevious] = useState<AgentConversation | null>(null);
  const conversation = useMemo(
    () => agentConversation(events, sides, previous),
    [events, previous, sides],
  );
  if (conversation !== previous) setPrevious(conversation);
  const openedLanding = useLandingRequest(node.id, conversation.rowByMessageId);
  // Where the reader left this tab, read once as the list will restore it;
  // given up, like a landing, once the reader moves first.
  const [savedAnchor] = useState(() => savedReadingAnchor(node));
  const [readerMoved, setReaderMoved] = useState(false);
  const restorePending =
    !readerMoved &&
    savedAnchor !== null &&
    !conversation.rows.some(
      (row) => savedAnchor === row.id || savedAnchor.startsWith(`${row.id}#`),
    );
  const landingReaderMoved = openedLanding.readerMoved;
  const landing = useMemo(
    (): AgentConversationLanding => ({
      ...openedLanding,
      readerMoved: () => {
        setReaderMoved(true);
        landingReaderMoved();
      },
    }),
    [landingReaderMoved, openedLanding],
  );
  // Whether the list's first row is in view, as the list last said.
  const [startVisible, setStartVisible] = useState(false);
  // Read back while something older is wanted: a message the tab was opened
  // at, the place the reader left it, the top the reader is looking at, or a
  // first message to show, since a page can be empty before the start.
  // Asked again whenever the read can be (its relay back, a page landed), so
  // a reader resting at the top is not left waiting for a scroll.
  const { loadOlder, loadingOlder, reachedStart } = pair;
  const wantsOlder =
    landing.pending ||
    restorePending ||
    startVisible ||
    conversation.rows.length === 0;
  useEffect(() => {
    if (wantsOlder && !loadingOlder && !reachedStart) loadOlder();
  }, [loadOlder, loadingOlder, reachedStart, wantsOlder]);
  const older = useMemo(
    (): AgentConversationOlderPages => ({
      loading: loadingOlder,
      onStartVisibleChange: setStartVisible,
    }),
    [loadingOlder],
  );
  // Empty is only a fact once no page is left and every arm is in.
  const history: CommGraphHistoryState =
    pair.status === "ready" &&
    (conversation.rows.length > 0 || (reachedStart && arm.historySettled))
      ? "complete"
      : "loading";
  return (
    <AgentConversationView
      node={node}
      tileId={node.instanceId}
      active={active}
      visible={visible}
      conversation={conversation}
      history={history}
      landing={landing}
      older={older}
    />
  );
}

/**
 * The row a reader who scrolled away from the newest messages left this tab
 * at, as the list saved it (`peekSavedChatTabState`, under the identity the
 * list's courier view keys it by), or `null` when they left it at the end.
 */
function savedReadingAnchor(node: AgentConversationTileRef): string | null {
  const saved = peekSavedChatTabState(
    chatViewPersistenceIdentity(
      {
        tileInstanceId: node.instanceId,
        epicId: node.epicId,
        chatId: node.id,
        hostId: null,
      },
      true,
    ),
  );
  if (saved === null || saved.mode !== "free-scrolling") return null;
  return saved.anchorRowKey ?? saved.anchorMessageId;
}

/**
 * The conversation from the task's whole communication log, through the
 * subscription the task already shares: what the tab reads when the pair
 * read cannot serve it, exactly as it always has.
 */
function FeedConversationBody(props: {
  readonly node: AgentConversationTileRef;
  readonly sides: AgentConversationSides;
  readonly active: boolean;
  readonly visible: boolean;
}): ReactNode {
  const { node, sides, active, visible } = props;
  const { hostIds } = useCommGraphAgents(false);
  const tabHostId = useEpicSessionHostId();
  const { snapshot, history } = useCommGraphComposition(
    node.epicId,
    hostIds,
    tabHostId,
  );
  // The last conversation, handed back when the log grew only elsewhere.
  const [previous, setPrevious] = useState<AgentConversation | null>(null);
  const conversation = useMemo(
    () => agentConversation(snapshot.events, sides, previous),
    [previous, sides, snapshot.events],
  );
  if (conversation !== previous) setPrevious(conversation);
  const landing = useLandingRequest(node.id, conversation.rowByMessageId);
  return (
    <AgentConversationView
      node={node}
      tileId={node.instanceId}
      active={active}
      visible={visible}
      conversation={conversation}
      history={history}
      landing={landing}
      older={null}
    />
  );
}

/**
 * Each team-environment message of the pair, normalized once per row the arm
 * holds, so its drawn row survives every later page and live row.
 */
const armRowByEvent = new WeakMap<
  HostCommunicationGraphCloudFeedEvent,
  CommGraphEvent
>();

function pairArmMessages(
  arm: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
  sides: AgentConversationSides,
): CommGraphEvent[] {
  const rows: CommGraphEvent[] = [];
  for (const event of arm) {
    if (!isConversationMessage(sides, event)) continue;
    let row = armRowByEvent.get(event);
    if (row === undefined) {
      row = normalizeCloudEvent(event);
      armRowByEvent.set(event, row);
    }
    rows.push(row);
  }
  return rows;
}

/**
 * The pair's own rows with its arms' messages, each event once, by when they
 * were sent. With no arm message it is the pair's rows as they are.
 */
function mergedPairEvents(
  pair: ReadonlyArray<CommGraphEvent>,
  arm: ReadonlyArray<CommGraphEvent>,
): ReadonlyArray<CommGraphEvent> {
  if (arm.length === 0) return pair;
  const seen = new Set(pair.map((event) => event.eventId));
  const added = arm.filter((event) => !seen.has(event.eventId));
  if (added.length === 0) return pair;
  return [...pair, ...added].sort(compareBySentTime);
}

/**
 * Whether a side of the conversation is gone: its record was retracted while
 * this app knew it, deleted or no longer shared. A chat simply missing from
 * this device's lists is not gone; its messages still show. A conversation
 * names its chats by id alone, so a retraction on any host counts.
 */
function useConversationSideGone(from: string, to: string): boolean {
  const fromRetracted = useEpicChatRetractedOnAnyHost(from);
  const toRetracted = useEpicChatRetractedOnAnyHost(to);
  return fromRetracted || toRetracted;
}

/** One quiet line over the conversation once a side has gone, with Close. */
function ConversationGone(props: { readonly onClose: () => void }): ReactNode {
  return (
    <div
      data-testid="agent-conversation-gone"
      className="flex shrink-0 items-center justify-center gap-2 px-4 pt-2 text-ui-xs text-muted-foreground"
    >
      <span>
        A bot or thread in this conversation is no longer in the task.
      </span>
      <Button type="button" variant="outline" size="xs" onClick={props.onClose}>
        Close
      </Button>
    </div>
  );
}

/** What lands the tab on the message it was opened at. */
export interface AgentConversationLanding {
  readonly request: ChatMessageScrollRequest | null;
  /** A message to land on is named whose row is not in yet. */
  readonly pending: boolean;
  readonly settled: (requestId: number) => void;
  readonly readerMoved: () => void;
}

/** How the view asks for, and shows, older pages of a paged conversation. */
export interface AgentConversationOlderPages {
  readonly loading: boolean;
  readonly onStartVisibleChange: (startVisible: boolean) => void;
}

/** {@link AgentConversationTile}'s body, for a conversation already read. */
export function AgentConversationView(props: {
  readonly node: AgentConversationTileRef;
  /** The tab's own instance, which its list keeps its place under. */
  readonly tileId: string;
  readonly active: boolean;
  readonly visible: boolean;
  readonly conversation: AgentConversation;
  readonly history: CommGraphHistoryState;
  readonly landing: AgentConversationLanding;
  /** Older pages of a paged conversation, or `null` when all of it is read. */
  readonly older: AgentConversationOlderPages | null;
}): ReactNode {
  const { node, tileId, conversation, history, landing, older } = props;
  const subagentDrillIn = useSubagentDrillIn(true);
  return (
    <div
      className="flex h-full min-h-0 w-full flex-col bg-canvas text-canvas-foreground"
      data-testid="agent-conversation-tile"
    >
      <div className="flex shrink-0 justify-center px-4 pt-3 pb-1">
        <div className="flex max-w-full min-w-0 items-center gap-2 rounded-full border border-border px-3 py-1 text-ui-sm">
          <ConversationSide chatId={node.fromChatId} />
          <span aria-label="and" className="shrink-0 text-muted-foreground">
            ⇄
          </span>
          <ConversationSide chatId={node.toChatId} />
        </div>
      </div>
      <HistoryNotice
        history={history}
        empty={conversation.rows.length === 0}
        visible={props.visible}
      />

      {conversation.rows.length === 0 ? null : (
        <CourierSkinContext value>
          <CourierRowAuthorsContext value={conversation.authors}>
            <div
              className="relative flex min-h-0 flex-1 flex-col"
              data-chat-keyboard-scroll-scope=""
              data-active={props.active ? "true" : "false"}
            >
              <ChatMessages
                taskTitle={node.name}
                taskId={node.id}
                epicId={node.epicId}
                hostId={null}
                payerHostId={null}
                messages={conversation.rows}
                transcriptWindow={null}
                onVisibleOrdinalRangeChange={ignore}
                onListStartVisibleChange={older?.onStartVisibleChange}
                onFindReadOrdinalChange={ignore}
                baselineEpoch={0}
                hydrationSequence={0}
                coldRewrittenMessageIds={NO_IDS}
                backgroundItems={undefined}
                getMessageActions={noActions}
                nextStepActions={null}
                instanceId={tileId}
                visible={props.visible}
                systemOverlayActive={false}
                scrollRequest={landing.request}
                onScrollRequestSettled={landing.settled}
                onReaderMoved={landing.readerMoved}
                layoutHandleRef={null}
                composerOverlayHeight={0}
                subagentDrillIn={subagentDrillIn}
              />
              {older !== null && older.loading ? (
                // Over the list, never in its flow: showing or hiding it
                // moves no row the reader is looking at.
                <p
                  data-testid="agent-conversation-older"
                  className="pointer-events-none absolute inset-x-0 top-0 m-0 bg-canvas/90 py-1 text-center text-ui-xs text-muted-foreground"
                >
                  Loading earlier messages…
                </p>
              ) : null}
            </div>
          </CourierRowAuthorsContext>
        </CourierSkinContext>
      )}
    </div>
  );
}

const HISTORY_NOTICE: Readonly<Record<CommGraphHistoryState, string>> = {
  loading: "Loading this task's messages…",
  unavailable: "Messages can't be loaded right now.",
  complete: "No messages between them yet.",
};

/**
 * One quiet line on where the conversation stands, or nothing once it is all
 * in and holds a message. Never the chat's own empty state, which invites a
 * message this tab cannot send. Its region stays mounted, taking no room
 * when empty, so a reader waiting on a long load hears the line change; a
 * hidden tab announces nothing.
 */
function HistoryNotice(props: {
  readonly history: CommGraphHistoryState;
  readonly empty: boolean;
  readonly visible: boolean;
}): ReactNode {
  const { history, empty, visible } = props;
  const silent = history === "complete" && !empty;
  return (
    <div
      role="status"
      aria-live={visible ? "polite" : "off"}
      className="shrink-0"
    >
      {silent ? null : (
        <p
          data-testid="agent-conversation-notice"
          className={cn(
            "m-0 text-center text-muted-foreground",
            empty ? "p-6 text-ui-sm" : "py-1 text-ui-xs",
          )}
        >
          {HISTORY_NOTICE[history]}
        </p>
      )}
    </div>
  );
}

function ignore(): void {}

function noActions(): null {
  return null;
}

/** One side of the conversation in its heading: its mark and its name. */
function ConversationSide(props: { readonly chatId: string }): ReactNode {
  const { chatId } = props;
  const chat = useMaybeEpicStore(
    useCallback(
      (state: OpenEpicState) => chatRow(state.chats.byId, chatId),
      [chatId],
    ),
    null,
  );
  const thread = chat !== null && threadParentId(chat) !== null;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <TaskChatMark
        chat={{ chatId, ownerUserId: null, hostId: chat?.hostId ?? null }}
        className="size-4"
        fallback={<Bot className="size-4 text-muted-foreground" aria-hidden />}
        mascotSize="xs"
      />
      <span className="min-w-0 truncate">
        {courierPeerName(chatId, chat?.title ?? "", thread ? "thread" : "bot")}
      </span>
    </span>
  );
}

/**
 * The two sides of the conversation between `from` and `to`, each the chats
 * that stand for one of them by the rules a line names them with
 * (`conversationSideOf`). Read from the task, so a restored tab gets the same
 * sides; which side it was opened from does not matter.
 */
function useConversationSides(
  from: string,
  to: string,
): { readonly sides: AgentConversationSides; readonly key: string } {
  const key = useMaybeEpicStore(
    useCallback(
      (state: OpenEpicState) =>
        [
          conversationSideOf(state, from, to).join(ID),
          conversationSideOf(state, to, from).join(ID),
        ].join(SIDE),
      [from, to],
    ),
    `${from}${SIDE}${to}`,
  );
  return useMemo(() => {
    const [a, b] = key.split(SIDE);
    return { sides: { a: new Set(a.split(ID)), b: new Set(b.split(ID)) }, key };
  }, [key]);
}

const ID = "\u0000";
const SIDE = "\u0001";

/**
 * The jump to the message the tab was opened at, once its row is in: asked
 * once per open, and dropped for good when it lands or the reader moves
 * first, so a late row never pulls a reader who has scrolled away.
 */
function useLandingRequest(
  tileId: string,
  rowByMessageId: ReadonlyMap<string, string>,
): AgentConversationLanding {
  const target = useAgentConversationFocus((state) =>
    Object.hasOwn(state.targets, tileId) ? state.targets[tileId] : null,
  );
  const finish = useAgentConversationFocus((state) => state.finish);
  const rowId =
    target === null ? null : (rowByMessageId.get(target.messageId) ?? null);
  const request = useMemo((): ChatMessageScrollRequest | null => {
    if (target === null || rowId === null) return null;
    return {
      kind: "message",
      messageId: rowId,
      blockId: null,
      requestId: target.requestId,
    };
  }, [rowId, target]);
  // Landed, or given up: the target is dropped from the store, so a tab drawn
  // again does not land a second time. An older request settling late leaves
  // a newer one alone.
  const settled = useCallback(
    (requestId: number) => {
      finish(tileId, requestId);
    },
    [finish, tileId],
  );
  // A reader who moves before the row arrives keeps their place.
  const readerMoved = useCallback(() => {
    if (target !== null) finish(tileId, target.requestId);
  }, [finish, target, tileId]);
  return {
    request,
    pending: target !== null && rowId === null,
    settled,
    readerMoved,
  };
}
