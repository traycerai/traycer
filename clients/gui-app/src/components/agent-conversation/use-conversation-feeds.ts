import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  type Dispatch,
} from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  conversationRowId,
  type AgentConversationSides,
} from "@/components/agent-conversation/agent-conversation-rows";
import {
  conversationFeeds,
  conversationList,
  conversationPlace,
  openedFeeds,
  type ConversationChats,
  type ConversationFeeds,
  type ConversationFeedsAction,
  type ConversationList,
  type ConversationTeams,
  type TeamsAsked,
} from "@/components/agent-conversation/conversation-feeds";
import {
  feedToRead,
  type ConversationAction,
  type PairConversation,
  type PairPosition,
  type ReadStep,
} from "@/components/agent-conversation/conversation-source";
import { useCommGraphAgents } from "@/components/epic-canvas/comm-graph/use-comm-graph-agents";
import {
  sharedGraphRelays,
  useCommGraphRelays,
  type CommGraphRelays,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-snapshot";
import {
  useEnvironmentGraphFeeds,
  type EnvironmentGraphScope,
  type GraphArmsPending,
} from "@/hooks/environment/use-environment-arms";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { hasReclassifiedCommGraphSupplier } from "@/lib/comm-graph/comm-graph-feed";
import type { HostRpcRegistry } from "@/lib/host";
import { chatViewPersistenceIdentity } from "@/stores/chats/chat-tab-persistence-key";
import { peekSavedChatTabState } from "@/stores/chats/chat-tab-state-cache";
import { flushChatTabViewportHandoff } from "@/stores/chats/chat-tab-viewport-handoff";
import type { AgentConversationTileRef } from "@/stores/epics/canvas/types";

const NO_EVENTS: ReadonlyArray<CommGraphEvent> = [];

/**
 * What the tab reads the conversation from, the person's feed by the rules
 * `ConversationSource` holds, and the computers that read the feed it is in.
 */
export function useConversationFeeds(args: {
  readonly node: AgentConversationTileRef;
  readonly sides: AgentConversationSides;
  readonly sidesKey: string;
}): {
  readonly feeds: ConversationFeeds;
  readonly computers: CommGraphRelays;
  readonly dispatch: Dispatch<ConversationFeedsAction>;
  /** For what draws another list, with the reader's place kept. */
  readonly changeSource: Dispatch<ConversationAction>;
  /** What was read of a team environment's feed, or of the person's (`null`). */
  readonly onRead: (environmentId: string | null, read: PersonRead) => void;
  /** Hears of the messages in the list. */
  readonly onListed: (events: ReadonlyArray<CommGraphEvent>) => void;
} {
  const { node, sides, sidesKey } = args;
  const { instanceId } = node;
  const { hostIds } = useCommGraphAgents();
  const {
    relays: listed,
    awaitsList,
    noneDialable,
  } = useCommGraphRelays(hostIds, useEpicSessionHostId());
  const [feeds, dispatch] = useReducer(
    conversationFeeds,
    { sides, sidesKey },
    openedFeeds,
  );
  const source = feeds.person;
  const relays = useMemo(
    () => sharedGraphRelays(listed, awaitsList),
    [awaitsList, listed],
  );
  // Each way of reading the conversation draws a list of its own, which looks
  // up the reader's saved place as it is made, before the list that goes would
  // save it on its way out. So the list there is saves it first.
  const changeSource = useCallback(
    (action: ConversationAction) => {
      flushChatTabViewportHandoff([instanceId]);
      dispatch({ type: "person", action });
    },
    [instanceId],
  );
  const listedRef = useRef(NO_EVENTS);
  const onListed = useCallback((events: ReadonlyArray<CommGraphEvent>) => {
    listedRef.current = events;
  }, []);
  const feedsRef = useRef(feeds);
  useLayoutEffect(() => {
    feedsRef.current = feeds;
  }, [feeds]);
  const onRead = useCallback(
    (environmentId: string | null, read: PersonRead) => {
      const { type } = read.step;
      const action =
        (type === "newest" || type === "older") &&
        !hasJoinedList(feedsRef.current, environmentId)
          ? { ...read, keptFrom: placeKept(node, listedRef.current) }
          : read;
      dispatch(
        environmentId === null
          ? { type: "person", action }
          : { type: "team", environmentId, action },
      );
    },
    [node],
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
  return { feeds, computers, dispatch, changeSource, onRead, onListed };
}

export type PersonRead = Extract<ConversationAction, ReadStep>;

function hasJoinedList(
  { person, teams }: ConversationFeeds,
  environmentId: string | null,
): boolean {
  const feed = environmentId === null ? person : teams.get(environmentId);
  return feed !== undefined && feed.kind !== "denied" && feed.read.hasJoined;
}

/**
 * Where the list of `events` starts, if its reader has a place in it. One who
 * follows the newest messages has none, nor has one whose place is not in yet.
 */
function placeKept(
  node: AgentConversationTileRef,
  events: ReadonlyArray<CommGraphEvent>,
): PairPosition | null {
  flushChatTabViewportHandoff([node.instanceId]);
  const anchor = savedReadingAnchor(node);
  const [first] = events;
  return anchor !== null &&
    events.some((event) => isAnchoredAt(anchor, conversationRowId(event)))
    ? conversationPlace(first)
    : null;
}

/** Who the teams' feeds are read from. */
export interface TeamsPool {
  readonly scope: EnvironmentGraphScope;
  /** `null` while no request can be made. */
  readonly client: HostClient<HostRpcRegistry> | null;
}

/** What the task's team environments add to a conversation. */
export interface TeamFeeds extends TeamsAsked {
  readonly environmentIds: ReadonlyArray<string>;
  readonly teams: ConversationTeams;
  readonly pool: TeamsPool | null;
  /** Which teams there are is not known. */
  readonly pending: GraphArmsPending;
  /** Asks the teams that failed again, `null` with none. */
  readonly retry: (() => void) | null;
}

/** Keeps `teams` those of the task, and asks them again when that can help. */
export function useTeamFeeds(args: {
  readonly teams: ConversationTeams;
  readonly chats: ConversationChats;
  readonly visible: boolean;
  readonly dispatch: Dispatch<ConversationFeedsAction>;
}): TeamFeeds {
  const { teams, chats, visible, dispatch } = args;
  const { environmentIds, pending, scope } = useEnvironmentGraphFeeds();
  const client = useHostClientForHostId(POOL_HOST_ID);
  const pool = useMemo(
    () => (scope === null ? null : { scope, client }),
    [client, scope],
  );
  useLayoutEffect(() => {
    dispatch({ type: "teams", environmentIds, chats });
  }, [chats, dispatch, environmentIds]);
  useEffect(() => {
    if (pending === false) dispatch({ type: "connected" });
  }, [dispatch, pending]);
  useEffect(() => {
    if (visible) dispatch({ type: "retry" });
  }, [dispatch, visible]);
  const hasFailed = [...teams.values()].some(
    (team) => team.kind !== "denied" && team.status === "failed",
  );
  return useMemo(
    () => ({
      teams,
      environmentIds,
      pool,
      pending: pool === null ? pending : false,
      askOlder:
        visible && pool !== null
          ? (environmentId, readId) => {
              const step = { type: "askOlder" as const, of: pool };
              dispatch({
                type: "team",
                environmentId,
                action: { type: "read", readId, step },
              });
            }
          : null,
      retry: hasFailed
        ? () => {
            dispatch({ type: "retry" });
          }
        : null,
    }),
    [dispatch, environmentIds, hasFailed, pending, pool, teams, visible],
  );
}

/** The one list of what `person` has and what the teams add. */
export function useConversationList(
  person: PairConversation,
  { teams, pending, askOlder, pool }: TeamFeeds,
): ConversationList {
  return useMemo(() => {
    const list = conversationList(person, teams, { askOlder, pool });
    return {
      ...list,
      opened: list.opened && pending !== true,
      complete: list.complete && pending === false,
      hasFailed: list.hasFailed || pending === "failed",
    };
  }, [askOlder, pending, person, pool, teams]);
}

/**
 * The row a reader who scrolled away from the newest messages left this tab
 * at, as the list saved it (`peekSavedChatTabState`, under the identity the
 * list's courier view keys it by), or `null` when they left it at the end.
 */
export function savedReadingAnchor(
  node: AgentConversationTileRef,
): string | null {
  const saved = savedConversationViewport(node);
  if (saved === null || saved.mode !== "free-scrolling") return null;
  return saved.anchorRowKey ?? saved.anchorMessageId;
}

export function savedConversationPosition(
  node: AgentConversationTileRef,
): PairPosition | null {
  const saved = savedConversationViewport(node);
  return saved?.mode === "free-scrolling"
    ? (saved.conversationPosition ?? null)
    : null;
}

function savedConversationViewport(node: AgentConversationTileRef) {
  return peekSavedChatTabState(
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
}

/** Whether the list saved `anchor` for the row `rowId`, or for a part of it. */
export function isAnchoredAt(anchor: string, rowId: string): boolean {
  return anchor === rowId || anchor.startsWith(`${rowId}#`);
}
