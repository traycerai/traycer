import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useState,
  type Dispatch,
  type ReactNode,
} from "react";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import { Bot } from "lucide-react";
import {
  ChatMessages,
  type ChatMessageScrollRequest,
} from "@/components/chat/chat-messages";
import { chatViewPersistenceIdentity } from "@/stores/chats/chat-tab-persistence-key";
import { peekSavedChatTabState } from "@/stores/chats/chat-tab-state-cache";
import { flushChatTabViewportHandoff } from "@/stores/chats/chat-tab-viewport-handoff";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { CourierRowAuthorsContext } from "@/components/courier/courier-thread-context";
import { useCommGraphAgents } from "@/components/epic-canvas/comm-graph/use-comm-graph-agents";
import {
  UNDELIVERABLE_STATUSES,
  sharedGraphRelays,
  useCommGraphRelays,
  useHeldCommGraphEvents,
  type CommGraphHistoryState,
  type CommGraphRelays,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import { useEnvironmentArmGraphEvents } from "@/hooks/environment/use-environment-arms";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { CommGraphCloudRelay } from "@/lib/comm-graph/comm-graph-cloud-relay";
import { createCommGraphCloudSubscriptionOpener } from "@/lib/comm-graph/comm-graph-cloud-stream-opener";
import { normalizeCloudEvent } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { hasReclassifiedCommGraphSupplier } from "@/lib/comm-graph/comm-graph-feed";
import {
  compareCommGraphEvents,
  type CommGraphEvent,
  type CommGraphHostStatus,
} from "@/lib/comm-graph/comm-graph-events";
import { getCommGraphCloudSubscriptionOpenerOverride } from "@/lib/comm-graph/comm-graph-opener-override";
import { useDurableStreamTransportFactory } from "@/lib/host/use-durable-stream-transport";
import {
  accountUserId,
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  conversationSource,
  feedToRead,
  openedConversation,
  sentAfter,
  type ConversationAction,
  type ConversationSource,
  type PagedConversationSource,
  type PairPosition,
  type PairState,
} from "@/components/agent-conversation/conversation-source";
import {
  usePairConversation,
  type ConversationTurn,
  type PairConversation,
  type PairReaders,
  type PairRelay,
} from "@/components/agent-conversation/use-pair-conversation";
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
  conversationRowId,
  isConversationMessage,
  type AgentConversation,
  type AgentConversationSides,
} from "@/components/agent-conversation/agent-conversation-rows";
import { useAgentConversationFocus } from "@/components/agent-conversation/agent-conversation-focus";

const NO_IDS: ReadonlySet<string> = new Set();
const NO_EVENTS: ReadonlyArray<CommGraphEvent> = [];

interface AgentConversationTileProps {
  readonly node: AgentConversationTileRef;
  readonly viewTabId: string;
  /** The pane the tab is in. */
  readonly paneId: string;
  /** Whether the tab is the active one, which takes the keyboard. */
  readonly isActive: boolean;
}

/**
 * The messages two chats of a task sent each other, read-only, as the bot
 * view draws a chat: a bubble per message with its writer's face and name, a
 * day line between days, oldest first. Read from the task's communication
 * log in pages, from the pair read where available and otherwise filtered
 * from feed pages. Opened at the message its line stands for, once that
 * message has arrived, unless the reader has moved by then.
 */
export function AgentConversationTile(
  props: AgentConversationTileProps,
): ReactNode {
  // A tab open while the account changes starts anew: nothing that was read or
  // refused as one is another's.
  const accountId = useAuthStore(accountUserId);
  return <AccountConversationTile key={accountId} {...props} />;
}

/** The tab as one account reads it. */
function AccountConversationTile(props: AgentConversationTileProps): ReactNode {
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
  const { source, computers, dispatch, changeSource } = useConversationSource({
    instanceId: node.instanceId,
    sides,
    sidesKey,
  });
  const view = { node, sides, active, visible: shown };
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
      <div className="flex min-h-0 flex-1 flex-col">
        {source.kind !== "denied" ? (
          <PairConversationBody
            {...view}
            source={source}
            computers={computers}
            dispatch={dispatch}
            changeSource={changeSource}
          />
        ) : null}
        {source.kind === "denied" ? (
          <UndeliveredConversationBody {...view} held={NO_EVENTS} />
        ) : null}
      </div>
    </div>
  );
}

/**
 * What the tab reads the conversation from, by the rules `ConversationSource`
 * holds, and the computers that read the feed it is in.
 */
function useConversationSource(args: {
  readonly instanceId: string;
  readonly sides: AgentConversationSides;
  readonly sidesKey: string;
}): {
  readonly source: ConversationSource;
  readonly computers: CommGraphRelays;
  /** For what is read. */
  readonly dispatch: Dispatch<ConversationAction>;
  /** For what draws another list, with the reader's place kept. */
  readonly changeSource: Dispatch<ConversationAction>;
} {
  const { instanceId, sides, sidesKey } = args;
  const { hostIds } = useCommGraphAgents();
  const {
    relays: listed,
    awaitsList,
    noneDialable,
  } = useCommGraphRelays(hostIds, useEpicSessionHostId());
  const [source, dispatch] = useReducer(conversationSource, null, () =>
    openedConversation({
      read: { readId: 0, sidesKey, sides, feed: null },
      onScreen: null,
      waits: false,
      refused: NO_IDS,
    }),
  );
  const kind = source.kind;
  const relays = useMemo(
    () => (kind === "feed" ? sharedGraphRelays(listed, awaitsList) : listed),
    [awaitsList, kind, listed],
  );
  // Each way of reading the conversation draws a list of its own, which looks
  // up the reader's saved place as it is made, before the list that goes would
  // save it on its way out. So the list there is saves it first.
  const changeSource = useCallback(
    (action: ConversationAction) => {
      flushChatTabViewportHandoff([instanceId]);
      dispatch(action);
    },
    [instanceId],
  );
  const feed =
    source.kind === "denied"
      ? null
      : feedToRead({
          current: source.read.feed,
          relays,
          noneDialable,
          refused: source.refused,
        });
  const reclassified =
    source.kind === "feed" &&
    (hasReclassifiedCommGraphSupplier(source.read.suppliers, relays.feeds) ||
      (source.read.previous !== null &&
        hasReclassifiedCommGraphSupplier(
          source.read.previous.suppliers,
          relays.feeds,
        )));
  const outdated =
    source.kind !== "denied" &&
    (source.read.feed !== feed ||
      source.read.sidesKey !== sidesKey ||
      reclassified);
  useLayoutEffect(() => {
    if (outdated)
      changeSource({
        type: "start",
        sidesKey,
        sides,
        feed,
        discardPrevious: reclassified,
      });
  }, [changeSource, feed, outdated, reclassified, sides, sidesKey]);
  const computers = useMemo(
    (): CommGraphRelays => ({
      relays: {
        ...relays,
        // A successor must start after the previous read's cursor is dropped.
        hostIds: outdated
          ? []
          : relays.hostIds.filter(
              (hostId) => relays.feeds.get(hostId) === feed,
            ),
      },
      awaitsList,
      noneDialable,
    }),
    [awaitsList, feed, noneDialable, outdated, relays],
  );
  return { source, computers, dispatch, changeSource };
}

/** What every way of reading the conversation is given to draw it. */
interface ConversationBodyProps {
  readonly node: AgentConversationTileRef;
  readonly sides: AgentConversationSides;
  readonly active: boolean;
  readonly visible: boolean;
}

/**
 * The conversation from its own pages (`usePairConversation`), or, while it has
 * read none and has nobody to ask, what the task's shared feed holds.
 */
function PairConversationBody(
  props: ConversationBodyProps & {
    readonly source: PagedConversationSource;
    /** The computers that read its feed. */
    readonly computers: CommGraphRelays;
    readonly dispatch: Dispatch<ConversationAction>;
    readonly changeSource: Dispatch<ConversationAction>;
  },
): ReactNode {
  const { source, computers, dispatch, changeSource, ...view } = props;
  const { node, visible } = view;
  const { read, refused } = source;
  const { readId } = read;
  const leave = useCallback(() => {
    changeSource({ type: "leave", readId });
  }, [changeSource, readId]);
  const readers = useMemo(
    (): PairReaders => ({
      onStep: (step, supplier) => {
        const send = step.type === "newest" ? changeSource : dispatch;
        send({ type: "read", readId, step, supplier });
      },
      onUnserved: leave,
      onDenied: (feed) => {
        changeSource({ type: "denied", feed });
      },
    }),
    [changeSource, dispatch, leave, readId],
  );
  const { relay, undeliverable, nobodyToAsk, retry, exhausted } =
    useConversationRelay({
      epicId: node.epicId,
      wanted: visible || read.opening === null,
      read,
      computers,
      onExhausted: source.kind === "pair" ? leave : null,
    });
  const openTransport = useDurableStreamTransportFactory();
  const openerOverride = getCommGraphCloudSubscriptionOpenerOverride();
  const opener = useMemo(
    () =>
      openerOverride ?? createCommGraphCloudSubscriptionOpener(openTransport),
    [openTransport, openerOverride],
  );
  const pair = usePairConversation({
    epicId: node.epicId,
    from: source.kind,
    read,
    relay,
    opener,
    visible,
    readers,
  });
  const waits =
    nobodyToAsk &&
    (source.kind === "pair" || !exhausted) &&
    !pair.opened &&
    refused.size === 0;
  useLayoutEffect(() => {
    if (source.waits !== waits) changeSource({ type: "wait", waits });
  }, [changeSource, source.waits, waits]);
  if (source.waits) return <WaitingConversationBody {...view} />;
  return (
    <PairConversationView
      // Another read's messages are another list.
      key={pair.drawn.readId}
      {...view}
      sides={pair.drawn.sides}
      pair={pair}
      undeliverable={undeliverable || nobodyToAsk}
      retry={source.kind === "feed" ? retry : null}
    />
  );
}

/**
 * The pair's messages: the newest at once, older ones as the reader scrolls to
 * the top or the tab lands on an older message, new ones live while the tab is
 * shown. The task's team environments' messages still come whole from their own
 * arms (`useEnvironmentArmGraphEvents`), merged in by event id.
 */
export function PairConversationView(
  props: ConversationBodyProps & {
    readonly pair: PairConversation;
    /** Nothing can be delivered for now, whatever is in already. */
    readonly undeliverable: boolean;
    readonly retry: (() => void) | null;
  },
): ReactNode {
  const { node, sides, active, visible, pair, undeliverable } = props;
  const { opened, drawn } = pair;
  const arm = useArmMessages(node.epicId, sides);
  const events = useMemo(
    () => mergedEvents(drawn.events, arm.messages),
    [arm.messages, drawn.events],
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
  // A message that is not in yet: the one the tab was opened at, the place the
  // reader left it, or, for a reader looking at none at all, any: a page can be
  // empty and still lead to older messages. The live feed can be about to bring
  // it, so that comes first.
  const missesMessage =
    landing.pending ||
    restorePending ||
    (visible && conversation.rows.length === 0);
  const older = useOlderPages({
    pair,
    events,
    messageMissing: missesMessage && (undeliverable || !pair.replaying),
  });
  const allRead = pair.complete && arm.historySettled;
  const history = pairHistoryState({
    unavailable: undeliverable,
    // Empty is only a fact once no page is left, no message is held back and
    // every arm is in.
    settled: opened && (conversation.rows.length > 0 || allRead),
  });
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
      retry={props.retry}
    />
  );
}

/**
 * Reads back while something older is wanted: what comes before the first of
 * the pages' messages, which the reader is looking at, or a message that is
 * missing.
 *
 * Asked again whenever the read can be (its relay back, a page landed), so a
 * reader resting there is not left waiting for a scroll.
 */
function useOlderPages(args: {
  readonly pair: PairConversation;
  /** The messages in the list. */
  readonly events: ReadonlyArray<CommGraphEvent>;
  /** A message the tab needs is not in, and only an older page can bring it. */
  readonly messageMissing: boolean;
}): AgentConversationOlderPages {
  const { pair, events, messageMissing } = args;
  const { loadOlder, loadingOlder } = pair;
  // The first message in view, as the list last said.
  const [topRowId, setTopRowId] = useState<string | null>(null);
  const wantsOlder =
    hasReadBackTo(pair.before, events, topRowId) || messageMissing;
  useEffect(() => {
    if (wantsOlder) loadOlder?.();
  }, [loadOlder, wantsOlder]);
  const loading = loadingOlder || (wantsOlder && loadOlder !== null);
  return useMemo(
    () => ({ loading, onTopMessageChange: setTopRowId }),
    [loading],
  );
}

/** The host this conversation is read through. */
interface ConversationRelay {
  /** `null` while no host has its turn. */
  readonly relay: PairRelay | null;
  /** The host whose turn it is cannot deliver for now. */
  readonly undeliverable: boolean;
  /** No host has its turn, and none is there to be given one. */
  readonly nobodyToAsk: boolean;
  readonly exhausted: boolean;
  readonly retry: (() => void) | null;
}

interface RelayTurnState {
  /** The read whose relay says so. */
  readonly readId: number;
  readonly turn: ConversationTurn | null;
  readonly status: CommGraphHostStatus;
  /** Every host has been asked, and none is left to ask. */
  readonly exhausted: boolean;
}

function noTurn(readId: number): RelayTurnState {
  return { readId, turn: null, status: "connecting", exhausted: false };
}

/**
 * The relay of `read` alone, by the rules the task's shared feed changes its by
 * (`CommGraphCloudRelay`), among the `computers` of its feed. Which of them have
 * failed is forgotten with the read. It has none while not `wanted`, except that
 * the one an older page is out with (`olderAsked`) is kept until the page is
 * back. Once every host has failed it says so (`onExhausted`), unless nobody is
 * known to be there: one that is only away is asked again when it is back.
 */
function useConversationRelay(args: {
  readonly epicId: string;
  readonly wanted: boolean;
  readonly read: PairState;
  readonly computers: CommGraphRelays;
  readonly onExhausted: (() => void) | null;
}): ConversationRelay {
  const { epicId, wanted, read, computers, onExhausted } = args;
  const { readId, olderAsked } = read;
  const { relays, awaitsList, noneDialable } = computers;
  // The cloud answers only a session it still vouches for, and the host that
  // relays the read does not know the app's verdict.
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const [state, setState] = useState(() => noTurn(readId));
  const relay = useMemo(() => {
    const made = new CommGraphCloudRelay(
      epicId,
      (opened) => {
        const over = new AbortController();
        const turn = { ...opened, ended: over.signal };
        setState({ ...noTurn(readId), turn });
        return {
          close: () => {
            over.abort();
            setState(noTurn(readId));
          },
        };
      },
      () => {
        const status = made.getRelayStatus();
        const exhausted = made.isExhausted();
        setState((said) => {
          const current = said.readId === readId ? said : noTurn(readId);
          return current.status === status && current.exhausted === exhausted
            ? said
            : { ...current, status, exhausted };
        });
      },
    );
    return made;
  }, [epicId, readId]);
  const { turn, status, exhausted } =
    state.readId === readId ? state : noTurn(readId);
  const client = useHostClientForHostId(turn?.hostId ?? null);
  // With nobody known to be there to take over, the host in use goes on until
  // its own read or feed ends its turn: it can be restarting. The list is then
  // taken as it is, so a host that comes back is not one of those that failed.
  const keepsHost = noneDialable && turn !== null;
  useEffect(() => {
    if (keepsHost) relay.reconcileSuccessors(relays);
    else relay.reconcileRelays(relays);
  }, [keepsHost, relay, relays]);
  const current = useMemo(
    () => (turn === null ? null : { turn, client }),
    [client, turn],
  );
  const needed = wanted || (olderAsked !== null && olderAsked === current);
  useEffect(() => {
    if (!authorized || !needed) return;
    relay.attach();
    return () => {
      relay.detach();
      setState(noTurn(readId));
    };
  }, [authorized, needed, readId, relay]);
  // Asked of the relay itself, which has just been told of `relays`: a host
  // that is back in them is about to be asked.
  useEffect(() => {
    if (exhausted && !noneDialable && relay.isExhausted()) onExhausted?.();
  }, [exhausted, noneDialable, onExhausted, relay, relays]);
  const retry = useCallback(() => {
    if (!relay.isAttached()) return;
    relay.detach();
    relay.attach();
  }, [relay]);
  return {
    relay: current,
    undeliverable:
      exhausted || (turn !== null && UNDELIVERABLE_STATUSES.has(status)),
    exhausted,
    retry: exhausted && !relay.isUnsupported() ? retry : null,
    nobodyToAsk:
      !authorized ||
      (turn === null &&
        !awaitsList &&
        (relays.hostIds.length === 0 || (exhausted && noneDialable))),
  };
}

function pairHistoryState(input: {
  readonly unavailable: boolean;
  readonly settled: boolean;
}): CommGraphHistoryState {
  if (input.unavailable) return "unavailable";
  return input.settled ? "complete" : "loading";
}

/**
 * Whether a reader whose view begins at `topRowId` has come back as far as
 * `place`: no message sent since then is above that row. A team environment's,
 * sent before it, can go on above.
 */
function hasReadBackTo(
  place: PairPosition | null,
  events: ReadonlyArray<CommGraphEvent>,
  topRowId: string | null,
): boolean {
  if (place === null) return false;
  for (const event of events) {
    if (conversationRowId(event) === topRowId) return true;
    const sent = { capturedAt: event.timestamp, eventId: event.eventId ?? "" };
    if (!sentAfter(place, sent)) return false;
  }
  return false;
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
 * The conversation from what the task's shared feed already holds, brought for
 * the graph, while there is nobody to ask. It opens nothing.
 */
function WaitingConversationBody(props: ConversationBodyProps): ReactNode {
  const held = useHeldCommGraphEvents(props.node.epicId);
  const withText = useMemo(
    () => held.filter((row) => row.messageText !== null),
    [held],
  );
  return <UndeliveredConversationBody {...props} held={withText} />;
}

/** The conversation from `held` and the arms, with nothing on its way. */
function UndeliveredConversationBody(
  props: ConversationBodyProps & {
    readonly held: ReadonlyArray<CommGraphEvent>;
  },
): ReactNode {
  const { held, ...view } = props;
  const { node, sides } = view;
  const arm = useArmMessages(node.epicId, sides);
  const events = useMemo(
    () => mergedEvents(held, arm.messages),
    [arm.messages, held],
  );
  return <ReadConversation {...view} events={events} history="unavailable" />;
}

/** The conversation among `events`, with no older ones to ask for. */
function ReadConversation(
  props: ConversationBodyProps & {
    readonly events: ReadonlyArray<CommGraphEvent>;
    readonly history: CommGraphHistoryState;
  },
): ReactNode {
  const { node, sides, active, visible, events, history } = props;
  // The last conversation, handed back when the log grew only elsewhere.
  const [previous, setPrevious] = useState<AgentConversation | null>(null);
  const conversation = useMemo(
    () => agentConversation(events, sides, previous),
    [events, previous, sides],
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
      retry={null}
    />
  );
}

/** The pair's messages from the task's team environments. */
function useArmMessages(
  epicId: string,
  sides: AgentConversationSides,
): {
  readonly messages: ReadonlyArray<CommGraphEvent>;
  readonly historySettled: boolean;
} {
  const { events, historySettled } = useEnvironmentArmGraphEvents(epicId);
  const messages = useMemo(
    () => pairArmMessages(events, sides),
    [events, sides],
  );
  return { messages, historySettled };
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
 * `events` and those only `other` has, each event once, in display order. With
 * none to add it is `events` as it is.
 */
function mergedEvents(
  events: ReadonlyArray<CommGraphEvent>,
  other: ReadonlyArray<CommGraphEvent>,
): ReadonlyArray<CommGraphEvent> {
  if (other.length === 0) return events;
  const seen = new Set(events.map((event) => event.eventId));
  const added = other.filter((event) => !seen.has(event.eventId));
  if (added.length === 0) return events;
  return [...events, ...added].sort(compareCommGraphEvents);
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
  /** The message whose row is the first in view, `null` when it has none. */
  readonly onTopMessageChange: (rowId: string | null) => void;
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
  readonly retry: (() => void) | null;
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
        retry={props.retry}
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
                onTopMessageChange={older?.onTopMessageChange}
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
              {older?.loading === true ? (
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
  readonly retry: (() => void) | null;
}): ReactNode {
  const { history, empty, visible, retry } = props;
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
      {retry === null ? null : (
        <div className="flex justify-center pb-2">
          <Button type="button" variant="outline" size="xs" onClick={retry}>
            Try again
          </Button>
        </div>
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
