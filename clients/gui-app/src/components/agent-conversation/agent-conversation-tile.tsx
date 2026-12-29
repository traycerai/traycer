import type { SavedChatTabScrollState } from "@/stores/chats/chat-tab-state-cache";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type Dispatch,
  type ReactNode,
} from "react";
import { Bot } from "lucide-react";
import {
  ChatMessages,
  type ChatMessageScrollRequest,
} from "@/components/chat/chat-messages";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { CourierRowAuthorsContext } from "@/components/courier/courier-thread-context";
import {
  UNDELIVERABLE_STATUSES,
  useHeldCommGraphEvents,
  type CommGraphHistoryState,
  type CommGraphRelays,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { CommGraphCloudRelay } from "@/lib/comm-graph/comm-graph-cloud-relay";
import { createCommGraphCloudSubscriptionOpener } from "@/lib/comm-graph/comm-graph-cloud-stream-opener";
import type {
  CommGraphEvent,
  CommGraphHostStatus,
} from "@/lib/comm-graph/comm-graph-events";
import {
  environmentFeedReads,
  personFeedReads,
} from "@/lib/comm-graph/comm-graph-feed-reads";
import { getCommGraphCloudSubscriptionOpenerOverride } from "@/lib/comm-graph/comm-graph-opener-override";
import { useDurableStreamTransportFactory } from "@/lib/host/use-durable-stream-transport";
import {
  accountUserId,
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type { ConversationList } from "@/components/agent-conversation/conversation-feeds";
import type {
  ConversationAction,
  PagedConversationSource,
  PairConversation,
  PairState,
  PairStep,
} from "@/components/agent-conversation/conversation-source";
import {
  isAnchoredAt,
  savedReadingAnchor,
  savedConversationPosition,
  useConversationFeeds,
  useConversationList,
  useTeamFeeds,
  type PersonRead,
  type TeamFeeds,
} from "@/components/agent-conversation/use-conversation-feeds";
import {
  useConversationWindow,
  type WindowReader,
  type ConversationWindowView,
} from "./conversation-window";
import { conversationPlace } from "@/components/agent-conversation/conversation-feeds";
import { ConversationTeamReaders } from "@/components/agent-conversation/conversation-team-readers";
import {
  usePairConversation,
  type ConversationTurn,
  type PairReaders,
  type PairRelay,
} from "@/components/agent-conversation/use-pair-conversation";
import { chatRow, threadParentId } from "@/components/task-bots/chat-rows";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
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
import {
  nextConversationRequestId,
  useAgentConversationFocus,
} from "@/components/agent-conversation/agent-conversation-focus";

const NO_IDS: ReadonlySet<string> = new Set();
const NO_EVENTS: ReadonlyArray<CommGraphEvent> = [];
const NO_SUPPLIERS: ReadonlyMap<string, string> = new Map();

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
 * day line between days, oldest first. Read in pages from the task's
 * communication log and from each of its team environments', by the pair read
 * where available and otherwise filtered from feed pages. Opened at the message
 * its line stands for, once that message has arrived, unless the reader has
 * moved by then.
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
  const conversation = useConversationFeeds({ node, sides, sidesKey });
  const { feeds, computers, dispatch, changeSource, onRead } = conversation;
  const source = feeds.person;
  const teams = useTeamFeeds({
    teams: feeds.teams,
    chats: useMemo(() => ({ sides, sidesKey }), [sides, sidesKey]),
    visible: shown,
    dispatch,
  });
  const view = {
    node,
    sides,
    active,
    visible: shown,
    teams,
    onListed: conversation.onListed,
  };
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
            changeSource={changeSource}
            onRead={onRead}
          />
        ) : null}
        {source.kind === "denied" ? (
          <UndeliveredConversationBody {...view} held={NO_EVENTS} />
        ) : null}
      </div>
      <ConversationTeamReaders
        epicId={node.epicId}
        teams={feeds.teams}
        pool={teams.pool}
        visible={shown}
        dispatch={dispatch}
        onRead={onRead}
      />
    </div>
  );
}

/** What every way of reading the conversation is given to draw it. */
interface ConversationBodyProps {
  readonly node: AgentConversationTileRef;
  readonly active: boolean;
  readonly visible: boolean;
  readonly onListed: (events: ReadonlyArray<CommGraphEvent>) => void;
}

/** What the conversation is made of, for what puts its list together. */
type TeamsConversationProps = ConversationBodyProps & {
  readonly sides: AgentConversationSides;
  readonly teams: TeamFeeds;
};

/**
 * The conversation from its own pages (`usePairConversation`), or, while it has
 * read none and has nobody to ask, what the task's shared feed holds.
 */
function PairConversationBody(
  props: TeamsConversationProps & {
    readonly source: PagedConversationSource;
    /** The computers that read its feed. */
    readonly computers: CommGraphRelays;
    readonly changeSource: Dispatch<ConversationAction>;
    readonly onRead: (environmentId: string | null, read: PersonRead) => void;
  },
): ReactNode {
  const { source, computers, changeSource, onRead, sides, teams, ...view } =
    props;
  const { node, visible } = view;
  const { read, refused } = source;
  const { readId } = read;
  const leave = useCallback(() => {
    changeSource({ type: "leave", readId });
  }, [changeSource, readId]);
  const readers = useMemo(
    (): PairReaders => ({
      onStep: (step, supplier) => {
        onRead(null, { type: "read", readId, step, supplier });
      },
      onUnserved: leave,
      onDenied: (feed) => {
        changeSource({ type: "denied", feed });
      },
    }),
    [changeSource, leave, onRead, readId],
  );
  const delivery = useConversationRelay({
    epicId: node.epicId,
    wanted: visible || read.opening === null,
    read,
    computers,
    onExhausted: source.kind === "pair" ? leave : null,
  });
  const { relay, undeliverable, nobodyToAsk, retry, exhausted } = delivery;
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
    askedOf: relay,
    opener,
    visible,
    readers,
  });
  const waits =
    nobodyToAsk &&
    (source.kind === "pair" || !exhausted) &&
    !pair.opened &&
    read.opening === null &&
    refused.size === 0;
  useLayoutEffect(() => {
    if (source.waits !== waits) changeSource({ type: "wait", waits });
  }, [changeSource, source.waits, waits]);
  const list = useConversationList(pair, teams);
  const window = useTileWindow({
    node,
    read,
    delivery,
    teams,
    onRead,
    list,
    awaitsList: computers.awaitsList,
    onDenied: (reader) => {
      if (reader.id === null && relay?.turn.isCurrent())
        readers.onDenied(relay.turn.feed);
    },
  });
  const handoff = useWindowHandoff(window, list);
  if (source.waits && !window.showing && !window.exit) {
    return (
      <WaitingConversationBody
        {...view}
        sides={sides}
        teams={teams}
        window={window}
      />
    );
  }
  return (
    <PairConversationView
      // Another read's messages are another list.
      key={list.drawn.readId}
      {...view}
      list={list}
      window={window}
      handoff={handoff}
      undeliverable={undeliverable || nobodyToAsk}
      retry={bothRetries(source.kind === "feed" ? retry : null, teams.retry)}
    />
  );
}

function useTileWindow(args: {
  readonly node: AgentConversationTileRef;
  readonly read: PairState;
  readonly delivery: ConversationRelay;
  readonly teams: TeamFeeds;
  readonly onRead: (feed: string | null, read: PersonRead) => void;
  readonly list: ConversationList;
  readonly awaitsList: boolean;
  readonly onDenied: (reader: WindowReader) => void;
}): ConversationWindowView {
  const { node, read, delivery, teams, onRead, list, awaitsList } = args;
  const { relay, undeliverable, nobodyToAsk } = delivery;
  const unavailable =
    undeliverable ||
    list.hasFailed ||
    (read.feed !== null && nobodyToAsk && !awaitsList);
  const ask = useWindowAsk(node);
  const pool = teams.pool?.client ?? null;
  const teamClients = useMemo(
    () =>
      new Map(
        teams.environmentIds.map((environmentId) => [
          environmentId,
          pool === null
            ? null
            : environmentFeedReads(pool, {
                epicId: node.epicId,
                environmentId,
              }),
        ]),
      ),
    [node.epicId, pool, teams.environmentIds],
  );
  const windowReaders: WindowReader[] = [
    {
      id: null,
      read,
      client: relay?.reads ?? null,
      ...(relay === null ? {} : { ended: relay.turn.ended }),
    },
  ];
  for (const [id, team] of teams.teams) {
    if (team.kind !== "denied")
      windowReaders.push({
        id,
        read: team.read,
        client: teamClients.get(id) ?? null,
        turn: pool,
      });
  }
  const join = useCallback(
    (reader: WindowReader, step: Extract<PairStep, { type: "stretch" }>) => {
      onRead(reader.id, {
        type: "read",
        readId: reader.read.readId,
        step,
        supplier: undefined,
      });
    },
    [onRead],
  );
  return useConversationWindow({
    ask,
    readers: windowReaders,
    pending:
      teams.pending === true ||
      teams.teams.size !== teams.environmentIds.length,
    unavailable: unavailable || teams.pending === "failed",
    failed:
      read.reads.some(({ sides }) => sides === null) ||
      [...teams.teams.values()].some(({ kind }) => kind === "denied"),
    join,
    onDenied: args.onDenied,
  });
}

function useWindowAsk(node: AgentConversationTileRef) {
  const target = useAgentConversationFocus((focus) =>
    Object.hasOwn(focus.targets, node.id) ? focus.targets[node.id] : null,
  );
  const [saved] = useState(() =>
    target === null ? savedConversationPosition(node) : null,
  );
  const [explicit, setExplicit] = useState(target !== null);
  if (target !== null && !explicit) setExplicit(true);
  const savedAsk = useMemo(
    () =>
      saved === null
        ? null
        : {
            id: 0,
            anchor: { kind: "position" as const, ...saved },
          },
    [saved],
  );
  return useMemo(() => {
    if (target?.kind === "receipt")
      return { id: target.requestId, anchor: target };
    if (target !== null)
      return {
        id: target.requestId,
        anchor: null,
        messageId: target.messageId,
      };
    return explicit ? null : savedAsk;
  }, [explicit, savedAsk, target]);
}

function bothRetries(
  person: (() => void) | null,
  teams: (() => void) | null,
): (() => void) | null {
  if (person === null || teams === null) return person ?? teams;
  return () => {
    person();
    teams();
  };
}

/**
 * The pair's messages: the newest at once, older ones as the reader scrolls to
 * the top or the tab lands on an older message, new ones live while the tab is
 * shown.
 */
export function PairConversationView(
  props: ConversationBodyProps & {
    readonly list: ConversationList;
    readonly window?: ConversationWindowView;
    readonly handoff?: WindowHandoff;
    /** Nothing can be delivered for now, whatever is in already. */
    readonly undeliverable: boolean;
    readonly retry: (() => void) | null;
  },
): ReactNode {
  const { node, active, visible, list, undeliverable, onListed, window } =
    props;
  const { sides } = list.drawn;
  const { pause = false, rows = null } = window ?? {};
  const handoff = props.handoff ?? NO_WINDOW_HANDOFF;
  const events = rows?.events ?? handoff.kept ?? list.drawn.events;
  const conversation = useDrawnConversation(events, sides, onListed);
  const { landing, restorePending, requestNewest } = useWindowLanding({
    node,
    conversation,
    window,
    events,
    handoff,
  });
  const scroll = useWindowViewport({
    window,
    conversation,
    events,
    visible,
    handoff,
    requestNewest,
  });
  // A message that is not in yet: the one the tab was opened at, or the place the
  // reader left it. It is looked for as far back as there are messages.
  const isSearching = landing.pending || restorePending || handoff.seeking;
  const firstRowId = conversation.rows.at(0)?.id ?? null;
  const older = useOlderPages({
    list,
    firstRowId,
    // The live feed can be about to bring it, so that comes first.
    canMiss: undeliverable || !list.replaying,
    isSearching,
    visible,
    paused: pause,
  });
  const history = listHistory(list, undeliverable, firstRowId);
  const missing = landing.pending && list.complete && !pause;
  return (
    <AgentConversationView
      node={node}
      tileId={node.instanceId}
      active={active}
      visible={visible}
      conversation={conversation}
      history={history}
      landing={landing}
      older={scroll.older ?? older}
      viewport={scroll.viewport}
      missing={missing}
      retry={props.retry}
    />
  );
}

function useDrawnConversation(
  events: ReadonlyArray<CommGraphEvent>,
  sides: AgentConversationSides,
  onListed: (events: ReadonlyArray<CommGraphEvent>) => void,
): AgentConversation {
  useLayoutEffect(() => {
    onListed(events);
  }, [events, onListed]);
  const [previous, setPrevious] = useState<AgentConversation | null>(null);
  const conversation = useMemo(
    () => agentConversation(events, sides, previous),
    [events, previous, sides],
  );
  if (conversation !== previous) setPrevious(conversation);
  return conversation;
}

function listHistory(
  list: ConversationList,
  undeliverable: boolean,
  firstRowId: string | null,
): CommGraphHistoryState {
  return pairHistoryState({
    unavailable: undeliverable || list.hasFailed,
    settled: list.opened && (firstRowId !== null || list.complete),
  });
}

interface WindowHandoff {
  readonly top: string | null;
  readonly setTop: (rowId: string | null) => void;
  readonly record: (snapshot: SavedChatTabScrollState) => void;
  readonly seeking: boolean;
  readonly request: ChatMessageScrollRequest | null;
  readonly stop: () => void;
  readonly kept: ReadonlyArray<CommGraphEvent> | null;
}

const NO_WINDOW_HANDOFF: WindowHandoff = {
  top: null,
  setTop: ignore,
  record: ignore,
  seeking: false,
  request: null,
  stop: ignore,
  kept: null,
};

function useWindowHandoff(
  window: ConversationWindowView,
  list: ConversationList,
): WindowHandoff {
  const [top, setTop] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<string | null>(null);
  const snapshot = useRef<Extract<
    ChatMessageScrollRequest,
    { kind: "boundary" }
  > | null>(null);
  const listeners = useRef(new Set<() => void>());
  const getSnapshot = useCallback(() => snapshot.current, []);
  const subscribe = useCallback((listener: () => void) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);
  const stop = useCallback(() => {
    setTop(null);
    setAnchor(null);
    snapshot.current = null;
    for (const tell of listeners.current) tell();
  }, []);
  const record = useCallback((reading: SavedChatTabScrollState) => {
    const rowId = reading.anchorRowKey ?? reading.anchorMessageId;
    if (rowId === null) return;
    const previous = snapshot.current;
    if (previous?.rowId === rowId && previous.viewOffset === reading.offset)
      return;
    snapshot.current = {
      kind: "boundary",
      rowId,
      viewOffset: reading.offset,
      requestId:
        previous?.rowId === rowId
          ? previous.requestId
          : nextConversationRequestId(),
    };
    if (previous?.rowId !== rowId) setAnchor(rowId);
    for (const tell of listeners.current) tell();
  }, []);
  const row = anchor ?? top;
  const present =
    row !== null &&
    list.drawn.events.some((event) =>
      isAnchoredAt(row, conversationRowId(event)),
    );
  const seeking = window.exit && row !== null && !list.complete && !present;
  const ready = window.exit && present;
  const request = useSyncExternalStore(
    ready ? subscribe : noViewportSubscription,
    ready ? getSnapshot : noActions,
  );
  return {
    top,
    setTop,
    seeking,
    record,
    stop,
    request,
    kept: seeking ? window.kept : null,
  };
}

function noViewportSubscription(): () => void {
  return ignore;
}

function useWindowLanding(args: {
  readonly node: AgentConversationTileRef;
  readonly conversation: AgentConversation;
  readonly window: ConversationWindowView | undefined;
  readonly events: ReadonlyArray<CommGraphEvent>;
  readonly handoff: WindowHandoff;
}): {
  readonly landing: AgentConversationLanding;
  readonly restorePending: boolean;
  readonly requestNewest: (() => void) | null;
} {
  const { node, conversation, window, events, handoff } = args;
  const openedLanding = useLandingRequest(
    node.id,
    conversation.rowByMessageId,
    events,
  );
  // Where the reader left this tab, read once as the list will restore it;
  // given up, like a landing, once the reader moves first.
  const [savedAnchor] = useState(() => savedReadingAnchor(node));
  const [readerMoved, setReaderMoved] = useState(false);
  const [endRequestId, setEndRequestId] = useState<number | null>(null);
  const endTaken = useCallback((id: number) => {
    setEndRequestId((current) => (current === id ? null : current));
  }, []);
  const ownsNewest =
    window?.asking ||
    window?.showing ||
    handoff.seeking ||
    handoff.request !== null;
  const restorePending =
    !readerMoved &&
    savedAnchor !== null &&
    !conversation.rows.some((row) => isAnchoredAt(savedAnchor, row.id));
  const landingReaderMoved = openedLanding.readerMoved;
  const landing = useMemo(
    (): AgentConversationLanding => ({
      ...openedLanding,
      request:
        endRequestId === null
          ? (handoff.request ?? openedLanding.request)
          : { kind: "end", requestId: endRequestId, animated: false },
      settled: (id) => {
        if (handoff.request?.requestId === id) {
          window?.drop();
          handoff.stop();
        } else openedLanding.settled(id);
      },
      onEndRequestTaken: endTaken,
      readerMoved: () => {
        setReaderMoved(true);
        if (handoff.kept === null) {
          if (window && !window.showing) window.drop();
          if (window?.exit === true) handoff.stop();
        }
        landingReaderMoved();
      },
    }),
    [
      landingReaderMoved,
      openedLanding,
      endRequestId,
      endTaken,
      handoff,
      window,
    ],
  );
  const requestNewest = ownsNewest
    ? () => {
        window?.drop();
        handoff.stop();
        setReaderMoved(true);
        landingReaderMoved();
        setEndRequestId(nextConversationRequestId());
      }
    : null;
  return { landing, restorePending, requestNewest };
}

interface WindowViewport {
  readonly viewport: ComponentProps<
    typeof ChatMessages
  >["conversationViewport"];
  readonly older: AgentConversationOlderPages | null;
}

function useWindowViewport(args: {
  readonly window: ConversationWindowView | undefined;
  readonly conversation: AgentConversation;
  readonly events: ReadonlyArray<CommGraphEvent>;
  readonly visible: boolean;
  readonly handoff: WindowHandoff;
  readonly requestNewest: (() => void) | null;
}): WindowViewport {
  const {
    window,
    conversation,
    events,
    visible,
    handoff: { top, setTop, record, kept },
    requestNewest,
  } = args;
  const [bottom, setBottom] = useState<string | null>(null);
  const onDirection = useWindowPaging(window, visible, conversation, {
    top,
    bottom,
  });
  const shown = window?.showing === true;
  const endOutsideRows = shown || kept !== null;
  const viewport: ComponentProps<typeof ChatMessages>["conversationViewport"] =
    {
      onBottomMessageChange: shown ? setBottom : ignore,
      onScrollDirection: shown ? onDirection : ignore,
      ...(endOutsideRows ? { onSnapshot: record } : {}),
      requestNewest,
      endOutsideRows,
      positionOf: (rowId) => {
        const row = events.find((event) => conversationRowId(event) === rowId);
        return row === undefined ? undefined : conversationPlace(row);
      },
    };
  return {
    viewport,
    older: shown
      ? { loading: window.loadingOlder, onTopMessageChange: setTop }
      : null,
  };
}

function useWindowPaging(
  window: ConversationWindowView | undefined,
  visible: boolean,
  conversation: AgentConversation,
  {
    top,
    bottom,
  }: { readonly top: string | null; readonly bottom: string | null },
): (towardNewest: boolean | null, readerGesture: boolean) => void {
  const first = conversation.rows.at(0)?.id ?? null;
  const last = conversation.rows.at(-1)?.id ?? null;
  const { before = null, newer = null } = window?.rows ?? {};
  const turn = window?.turn;
  const direction = useRef<boolean | null>(null);
  const waitingForDirection = useRef(false);
  function ask(towardNewest: boolean | null): void {
    if (!visible || !window?.showing) return;
    if (first === null) {
      if (before !== null) window.older();
      else if (newer !== null) window.newer();
    } else {
      if (towardNewest === false && top === first && before !== null)
        window.older();
      if (towardNewest === true && bottom === last && newer !== null)
        window.newer();
    }
  }
  const askAtEdge = useEffectEvent(() => ask(direction.current));
  useEffect(() => {
    askAtEdge();
  }, [before, bottom, first, last, newer, top, turn, visible]);
  return (towardNewest, readerGesture) => {
    direction.current = towardNewest;
    if (readerGesture) waitingForDirection.current = true;
    // A thumb gesture may not have a direction until the viewport moves.
    if (towardNewest !== null && waitingForDirection.current) {
      waitingForDirection.current = false;
      window?.retryOnScroll(towardNewest ? "newer" : "before");
    }
    ask(towardNewest);
  };
}

/**
 * Reads back while something older is wanted: what comes before the first
 * message, which the reader is looking at, or a message that is missing. For a
 * reader who looks at none at all, that is any: a page can be empty and still
 * lead to older messages.
 *
 * Asked again whenever the read can be (its relay back, a page landed), so a
 * reader resting there is not left waiting for a scroll.
 */
function useOlderPages(args: {
  readonly list: ConversationList;
  /** The first message in the list, `null` with none. */
  readonly firstRowId: string | null;
  /** Only an older page can bring a message that is missing. */
  readonly canMiss: boolean;
  readonly isSearching: boolean;
  readonly paused: boolean;
  readonly visible: boolean;
}): AgentConversationOlderPages {
  const { list, firstRowId, canMiss, isSearching, paused, visible } = args;
  const { loadOlder, loadingOlder } = list;
  // The first message in view, as the list last said.
  const [topRowId, setTopRowId] = useState<string | null>(null);
  const wantsMore =
    firstRowId === null
      ? visible && canMiss
      : list.before !== null && topRowId === firstRowId;
  const wantsOlder = !paused && (wantsMore || (isSearching && canMiss));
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
      null,
    );
    return made;
  }, [epicId, readId]);
  const { turn, status, exhausted } =
    state.readId === readId ? state : noTurn(readId);
  const client = useHostClientForHostId(turn?.hostId ?? null);
  const reads = useMemo(
    () => (client === null ? null : personFeedReads(client, epicId)),
    [client, epicId],
  );
  // With nobody known to be there to take over, the host in use goes on until
  // its own read or feed ends its turn: it can be restarting. The list is then
  // taken as it is, so a host that comes back is not one of those that failed.
  const keepsHost = noneDialable && turn !== null;
  useEffect(() => {
    if (keepsHost) relay.reconcileSuccessors(relays);
    else relay.reconcileRelays(relays);
  }, [keepsHost, relay, relays]);
  const current = useMemo(
    () => (turn === null ? null : { turn, reads }),
    [reads, turn],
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
 * The conversation from what the task's shared feed already holds, brought for
 * the graph, while there is nobody to ask. It opens nothing.
 */
function WaitingConversationBody(
  props: TeamsConversationProps & { readonly window: ConversationWindowView },
): ReactNode {
  const { node, sides } = props;
  const held = useHeldCommGraphEvents(node.epicId);
  const messages = useMemo(
    () =>
      held.filter(
        (row) => row.messageText !== null && isConversationMessage(sides, row),
      ),
    [held, sides],
  );
  return <UndeliveredConversationBody {...props} held={messages} />;
}

/**
 * The conversation from `held` and the teams, with nothing of the person's own on
 * its way.
 */
function UndeliveredConversationBody(
  props: TeamsConversationProps & {
    readonly held: ReadonlyArray<CommGraphEvent>;
    readonly window?: ConversationWindowView;
  },
): ReactNode {
  const { held, sides, teams, ...view } = props;
  const person = useMemo(
    (): PairConversation => ({
      drawn: {
        readId: 0,
        sides,
        feed: null,
        events: held,
        reach: { before: null },
        suppliers: NO_SUPPLIERS,
      },
      hasJoined: true,
      opened: true,
      replaying: false,
      complete: true,
      before: null,
      loadingOlder: false,
      loadOlder: null,
    }),
    [held, sides],
  );
  const list = useConversationList(person, teams);
  return (
    <PairConversationView
      {...view}
      list={list}
      undeliverable
      retry={teams.retry}
    />
  );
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
  readonly onEndRequestTaken?: (requestId: number) => void;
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
  readonly older: AgentConversationOlderPages;
  readonly viewport?: ComponentProps<
    typeof ChatMessages
  >["conversationViewport"];
  readonly missing?: boolean;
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
      {props.missing === true && history !== "unavailable" ? (
        <p
          role="status"
          className="text-center text-muted-foreground text-ui-xs"
        >
          That message isn't available.
        </p>
      ) : null}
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
                onTopMessageChange={older.onTopMessageChange}
                conversationViewport={props.viewport}
                onEndRequestTaken={landing.onEndRequestTaken}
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
              {older.loading ? (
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
  events: ReadonlyArray<CommGraphEvent>,
): AgentConversationLanding {
  const target = useAgentConversationFocus((state) =>
    Object.hasOwn(state.targets, tileId) ? state.targets[tileId] : null,
  );
  const finish = useAgentConversationFocus((state) => state.finish);
  let rowId: string | null = null;
  if (target?.kind === "receipt") {
    const event = events.find(
      (row) =>
        row.originRefId === target.messageId &&
        row.senderAgentId === target.senderAgentId &&
        row.receiverAgentId === target.receiverAgentId,
    );
    if (event) rowId = conversationRowId(event);
  } else if (target !== null)
    rowId = rowByMessageId.get(target.messageId) ?? null;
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
