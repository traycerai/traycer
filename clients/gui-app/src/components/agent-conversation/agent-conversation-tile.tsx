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
  useCommGraphComposition,
  useCommGraphDirectory,
  useCommGraphRelayHostIds,
  useHeldCommGraphLog,
  type CommGraphHistoryState,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import { useEnvironmentArmGraphEvents } from "@/hooks/environment/use-environment-arms";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import {
  CommGraphCloudRelay,
  type CommGraphRelayReconciliation,
} from "@/lib/comm-graph/comm-graph-cloud-relay";
import { createCommGraphCloudSubscriptionOpener } from "@/lib/comm-graph/comm-graph-cloud-stream-opener";
import { normalizeCloudEvent } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import {
  compareCommGraphEvents,
  type CommGraphEvent,
  type CommGraphHostStatus,
} from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphFeedOf,
  ownCommGraphFeed,
  verifiedCommGraphFeed,
  type CommGraphDirectory,
} from "@/lib/comm-graph/comm-graph-feed";
import type { CommGraphCloudLog } from "@/lib/comm-graph/comm-graph-feed-evidence";
import { getCommGraphCloudSubscriptionOpenerOverride } from "@/lib/comm-graph/comm-graph-opener-override";
import { useDurableStreamTransportFactory } from "@/lib/host/use-durable-stream-transport";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  conversationSource,
  heldMessages,
  heldTeamMessages,
  isPairOpened,
  messagesInLog,
  NOTHING_HELD,
  openedConversation,
  shownPairMessages,
  withLog,
  type ConversationAction,
  type HeldMessages,
  type LogReading,
  type PairReach,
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
  // Kept here, over the pair body, which starts again when a side changes.
  const [source, dispatch] = useReducer(conversationSource, null, () =>
    openedConversation(sides, sidesKey, NOTHING_HELD),
  );
  const directory = useCommGraphDirectory();
  const naming: ConversationAction = { type: "directory", directory };
  if (conversationSource(source, naming) !== source) dispatch(naming);
  // Each way of reading the conversation draws a list of its own, which looks
  // up the reader's saved place as it is made, before the list that goes would
  // save it on its way out. So the list there is saves it first.
  const { instanceId } = node;
  const changeSource = useCallback(
    (action: ConversationAction) => {
      flushChatTabViewportHandoff([instanceId]);
      dispatch(action);
    },
    [instanceId],
  );
  // A side that changes (a thread found later) starts the read again.
  const outdated = source.kind === "pair" && source.key !== sidesKey;
  useLayoutEffect(() => {
    if (outdated) changeSource({ type: "sides", key: sidesKey, sides });
  }, [changeSource, outdated, sides, sidesKey]);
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
        {source.kind === "pair" ? (
          <PairConversationBody
            key={source.key}
            {...view}
            sides={source.sides}
            sidesKey={source.key}
            read={source.read}
            shownReach={source.reach}
            dispatch={dispatch}
            changeSource={changeSource}
          />
        ) : null}
        {source.kind === "feed" ? (
          <FeedConversationBody
            {...view}
            read={source.read}
            dispatch={dispatch}
          />
        ) : null}
        {source.kind === "denied" ? (
          <DeniedConversationBody
            {...view}
            read={source.read}
            directory={directory}
            dispatch={dispatch}
          />
        ) : null}
      </div>
    </div>
  );
}

/** What every way of reading the conversation is given to draw it. */
interface ConversationBodyProps {
  readonly node: AgentConversationTileRef;
  readonly sides: AgentConversationSides;
  readonly active: boolean;
  readonly visible: boolean;
}

/**
 * The conversation from its own pages (`usePairConversation`). It leaves them
 * for good only when the cloud or a host does not serve them. With nobody to ask
 * it shows what it has read over whatever the task's shared feed already holds,
 * and once every host has failed, the whole feed. Both end when a host can be
 * asked again, and the pages go on from where they were.
 */
function PairConversationBody(
  props: ConversationBodyProps & {
    readonly sidesKey: string;
    readonly read: PairState;
    /** The reach the list there is was drawn for. */
    readonly shownReach: PairReach;
    /** For what is read. */
    readonly dispatch: Dispatch<ConversationAction>;
    /** For what draws another list, with the reader's place kept. */
    readonly changeSource: Dispatch<ConversationAction>;
  },
): ReactNode {
  const { sidesKey, read, shownReach, dispatch, changeSource, ...view } = props;
  const { node, sides, visible } = view;
  const opened = isPairOpened(read);
  const readers = useMemo(
    (): PairReaders => ({
      onStep: (step) => {
        dispatch({ type: "read", key: sidesKey, step });
      },
      onUnserved: () => {
        changeSource({ type: "leave", key: sidesKey });
      },
      onDenied: (feed) => {
        changeSource({ type: "denied", feed });
      },
    }),
    [changeSource, dispatch, sidesKey],
  );
  const relay = useConversationRelay({
    epicId: node.epicId,
    wanted: visible || !opened,
    olderAsked: read.olderAsked,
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
    sides,
    read,
    relay: relay.relay,
    opener,
    visible,
    readers,
  });
  const { reach } = relay;
  useLayoutEffect(() => {
    if (shownReach !== reach) {
      changeSource({ type: "reach", key: sidesKey, reach });
    }
  }, [changeSource, reach, shownReach, sidesKey]);
  switch (shownReach) {
    case "none":
      return (
        <WaitingConversationBody {...view} read={read} dispatch={dispatch} />
      );
    case "failed":
      return <FeedConversationBody {...view} read={read} dispatch={dispatch} />;
    case "some":
      return (
        <PairConversationView
          {...view}
          pair={pair}
          opened={opened}
          undeliverable={relay.undeliverable}
        />
      );
  }
}

/**
 * The pair's messages: the newest at once, older ones as the reader scrolls to
 * the top or the tab lands on an older message, new ones live while the tab is
 * shown. The task's team environments' messages still come whole from their own
 * arms (`useEnvironmentArmGraphEvents`), merged in by event id.
 */
function PairConversationView(
  props: ConversationBodyProps & {
    readonly pair: PairConversation;
    /** The newest messages are in. */
    readonly opened: boolean;
    /** The relay cannot deliver, whatever is in already. */
    readonly undeliverable: boolean;
  },
): ReactNode {
  const { node, sides, active, visible, pair, opened, undeliverable } = props;
  const arm = useArmMessages(node.epicId, sides);
  const events = useMemo(
    () => mergedEvents(pair.events, arm.messages),
    [arm.messages, pair.events],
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
  // Read back while something older is wanted: the top the reader is looking
  // at, or a message that is not in yet. That is the one the tab was opened at,
  // the place the reader left it, or, for a reader looking at none at all, any:
  // a page can be empty and still lead to older messages. The live feed can be
  // about to bring it, so that comes first.
  //
  // Asked again whenever the read can be (its relay back, a page landed), so
  // a reader resting at the top is not left waiting for a scroll.
  const { loadOlder, loadingOlder } = pair;
  const missesMessage =
    landing.pending ||
    restorePending ||
    (visible && conversation.rows.length === 0);
  const wantsOlder =
    startVisible || (missesMessage && (undeliverable || !pair.replaying));
  useEffect(() => {
    if (wantsOlder) loadOlder?.();
  }, [loadOlder, wantsOlder]);
  const older = useMemo(
    (): AgentConversationOlderPages => ({
      loading: loadingOlder,
      onStartVisibleChange: setStartVisible,
    }),
    [loadingOlder],
  );
  const history = pairHistoryState({
    undeliverable,
    // Empty is only a fact once no page is left, no message is held back and
    // every arm is in.
    settled:
      opened &&
      (conversation.rows.length > 0 || (pair.complete && arm.historySettled)),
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
    />
  );
}

/** The host this conversation is read through. */
interface ConversationRelay {
  readonly relay: PairRelay | null;
  readonly reach: PairReach;
  /** The host whose turn it is cannot deliver for now. */
  readonly undeliverable: boolean;
}

interface RelayTurnState {
  readonly turn: ConversationTurn | null;
  readonly status: CommGraphHostStatus;
  /** Every host has been asked, and none is left to ask. */
  readonly exhausted: boolean;
}

const NO_TURN: RelayTurnState = {
  turn: null,
  status: "connecting",
  exhausted: false,
};

/**
 * This conversation's own relay, by the rules the task's shared feed changes
 * its by (`CommGraphCloudRelay`). It has none while not `wanted`, except that
 * the one an older page is out with (`olderAsked`) is kept until the page is
 * back. Once every host has failed it stays attached, wanted or not, so that
 * only a host that comes back is asked again.
 */
function useConversationRelay(args: {
  readonly epicId: string;
  readonly wanted: boolean;
  readonly olderAsked: object | null;
}): ConversationRelay {
  const { epicId, wanted, olderAsked } = args;
  const { hostIds } = useCommGraphAgents(false);
  const { relayHostIds, relayReadinessKeys, directory, noneDialable } =
    useCommGraphRelayHostIds(hostIds, useEpicSessionHostId());
  const { list, feedOf } = useRelayList({
    relayHostIds,
    relayReadinessKeys,
    directory,
  });
  // The cloud answers only a session it still vouches for, and the host that
  // relays the read does not know the app's verdict.
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const [{ turn, status, exhausted }, setState] = useState(NO_TURN);
  const [relay] = useState(() => {
    const made = new CommGraphCloudRelay(
      epicId,
      (opened) => {
        const over = new AbortController();
        setState({ ...NO_TURN, turn: { ...opened, ended: over.signal } });
        return {
          close: () => {
            over.abort();
            setState(NO_TURN);
          },
        };
      },
      () => {
        const next = {
          status: made.getRelayStatus(),
          exhausted: made.isExhausted(),
        };
        setState((current) =>
          current.status === next.status && current.exhausted === next.exhausted
            ? current
            : { ...current, ...next },
        );
      },
    );
    return made;
  });
  const hostId = turn?.hostId ?? null;
  const client = useHostClientForHostId(hostId);
  const feed = hostId === null ? null : feedOf(hostId);
  // With nobody known to be there to take over, the host in use goes on until
  // its own read or feed ends its turn: it can be restarting.
  const keepsHost = noneDialable && feed !== null;
  useEffect(() => {
    if (keepsHost) relay.reconcileSuccessors(list);
    else relay.reconcileRelays(list);
  }, [keepsHost, list, relay]);
  const current = useMemo(
    () => (turn === null || feed === null ? null : { turn, feed, client }),
    [client, feed, turn],
  );
  const needed =
    wanted || exhausted || (olderAsked !== null && olderAsked === current);
  useEffect(() => {
    if (!authorized || !needed) return;
    relay.attach();
    return () => {
      relay.detach();
      setState(NO_TURN);
    };
  }, [authorized, needed, relay]);
  return {
    relay: current,
    reach: pairReach({
      unavailable:
        !authorized ||
        (turn === null && directory !== undefined && list.hostIds.length === 0),
      exhausted,
    }),
    undeliverable: turn !== null && UNDELIVERABLE_STATUSES.has(status),
  };
}

/** By host, the feed the directory last said it reads (`commGraphFeedOf`). */
type SaidFeeds = ReadonlyMap<string, string>;

const NOTHING_SAID: SaidFeeds = new Map();

/** `said` with what `directory` says now. What it does not say now stands. */
function withSaidFeeds(
  said: SaidFeeds,
  directory: CommGraphDirectory,
): SaidFeeds {
  const news = (directory ?? []).flatMap(({ hostId }) => {
    const feed = commGraphFeedOf(hostId, directory);
    return feed === null || feed === said.get(hostId)
      ? []
      : [[hostId, feed] as const];
  });
  return news.length === 0 ? said : new Map([...said, ...news]);
}

/**
 * The relays of the task's shared feed that a conversation can be read through,
 * and the feed each reads.
 *
 * A host's turn reads one feed. So the feed is part of what the host is dialed
 * by: once it has changed owners, or is known to have one, its turn is over, and
 * it is asked again whatever it answered before. While its owner is not known,
 * the feed is one that stands for it, and a host that a known directory does not
 * list reads none: nothing could ever say whose messages it brought.
 */
function useRelayList(relays: {
  readonly relayHostIds: ReadonlyArray<string>;
  readonly relayReadinessKeys: ReadonlyMap<string, string>;
  readonly directory: CommGraphDirectory;
}): {
  readonly list: CommGraphRelayReconciliation;
  readonly feedOf: (hostId: string) => string | null;
} {
  const { relayHostIds, relayReadinessKeys, directory } = relays;
  const [last, setLast] = useState(NOTHING_SAID);
  const said = useMemo(() => withSaidFeeds(last, directory), [directory, last]);
  if (said !== last) setLast(said);
  const feedOf = useCallback(
    (hostId: string) =>
      verifiedCommGraphFeed(
        said.get(hostId) ??
          commGraphFeedOf(hostId, directory) ??
          ownCommGraphFeed(hostId),
        directory,
      ),
    [directory, said],
  );
  const list = useMemo(() => {
    const readinessKeys = new Map<string, string>();
    for (const hostId of relayHostIds) {
      const feed = feedOf(hostId);
      if (feed === null) continue;
      const dialedBy = relayReadinessKeys.get(hostId) ?? "";
      readinessKeys.set(hostId, `${dialedBy}\u0000${feed}`);
    }
    return { hostIds: [...readinessKeys.keys()], readinessKeys };
  }, [feedOf, relayHostIds, relayReadinessKeys]);
  return { list, feedOf };
}

function pairReach(input: {
  readonly unavailable: boolean;
  readonly exhausted: boolean;
}): PairReach {
  if (input.unavailable) return "none";
  return input.exhausted ? "failed" : "some";
}

function pairHistoryState(input: {
  readonly undeliverable: boolean;
  readonly settled: boolean;
}): CommGraphHistoryState {
  if (input.undeliverable) return "unavailable";
  return input.settled ? "complete" : "loading";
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

/** What draws the messages the tab holds beside the task's log. */
interface LoggedConversationProps extends ConversationBodyProps {
  readonly read: HeldMessages;
  readonly dispatch: Dispatch<ConversationAction>;
}

/**
 * `read` with what the log says of it (`withLog`), at once in what is drawn and
 * from then on in the tab's state, so it holds however the tab reads next.
 */
function useReadWithLog(
  { read, dispatch }: Pick<LoggedConversationProps, "read" | "dispatch">,
  log: CommGraphCloudLog,
  settles: boolean,
): HeldMessages {
  const reading = useMemo((): LogReading => ({ log, settles }), [log, settles]);
  const left = useMemo(() => withLog(read, reading), [read, reading]);
  useLayoutEffect(() => {
    if (left !== read) dispatch({ type: "log", reading });
  }, [dispatch, left, read, reading]);
  return left;
}

/**
 * The conversation from the task's whole communication log, through the
 * subscription the task already shares: what the tab reads when the pair
 * read cannot serve it. A message the pair read already brought stays until the
 * log has come past it without holding it, and is then gone for good.
 */
function FeedConversationBody(props: LoggedConversationProps): ReactNode {
  const { read, dispatch, ...view } = props;
  const { node, sides } = view;
  const { hostIds } = useCommGraphAgents(false);
  const tabHostId = useEpicSessionHostId();
  const { history, log } = useCommGraphComposition(
    node.epicId,
    hostIds,
    tabHostId,
  );
  const left = useReadWithLog({ read, dispatch }, log, true);
  const held = useMemo(
    () => mergedEvents(messagesInLog(left, log, sides), heldMessages(left)),
    [left, log, sides],
  );
  return <HeldConversationBody {...view} held={held} history={history} />;
}

/**
 * The conversation while there is nobody to ask: what the pair read has brought,
 * and the messages the task's shared feed already holds, brought for the graph.
 * Those are only shown. The pair read brings its own once it can.
 */
function WaitingConversationBody(props: LoggedConversationProps): ReactNode {
  const { read, dispatch, ...view } = props;
  const { node, sides } = view;
  const log = useHeldCommGraphLog(node.epicId);
  const left = useReadWithLog({ read, dispatch }, log, false);
  const held = useMemo(
    () =>
      mergedEvents(messagesInLog(left, log, sides), shownPairMessages(left)),
    [left, log, sides],
  );
  return <HeldConversationBody {...view} held={held} history="unavailable" />;
}

/**
 * The conversation once the cloud has refused the task to this person. Their own
 * messages go. Those of a team are its to give: they stay while the person has a
 * computer of it, and its environment's own are read another way.
 */
function DeniedConversationBody(
  props: LoggedConversationProps & { readonly directory: CommGraphDirectory },
): ReactNode {
  const { read, directory, dispatch, ...view } = props;
  const log = useHeldCommGraphLog(view.node.epicId);
  const left = useReadWithLog({ read, dispatch }, log, false);
  const held = useMemo(
    () => heldTeamMessages(left, directory),
    [directory, left],
  );
  return <HeldConversationBody {...view} held={held} history="unavailable" />;
}

/** The conversation from `held` and the arms. */
function HeldConversationBody(
  props: ConversationBodyProps & {
    readonly held: ReadonlyArray<CommGraphEvent>;
    readonly history: CommGraphHistoryState;
  },
): ReactNode {
  const { held, ...view } = props;
  const { node, sides } = view;
  const arm = useArmMessages(node.epicId, sides);
  const events = useMemo(
    () => mergedEvents(held, arm.messages),
    [arm.messages, held],
  );
  return <ReadConversation {...view} events={events} />;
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
