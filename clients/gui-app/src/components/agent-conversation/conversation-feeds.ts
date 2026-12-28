/**
 * The feeds one conversation is read from: the person's own, and that of each of
 * the task's team environments.
 *
 * Each is read by itself, from its newest messages on, and the tab draws one
 * list of them all. That goes back only as far as every feed in it does
 * (`comm-graph-pair-reach.ts`). A feed that comes later, or that starts again
 * under a reader, joins once it goes back as far as the list, so that it takes
 * no message away from under them.
 */
import {
  conversationRowId,
  type AgentConversationSides,
} from "@/components/agent-conversation/agent-conversation-rows";
import {
  conversationOf,
  conversationSource,
  drawnMessages,
  openedConversation,
  openedPages,
  withStep,
  type ConversationAction,
  type ConversationSource,
  type DrawnMessages,
  type PagedConversation,
  type PairConversation,
  type PairPosition,
  type ReadStep,
} from "@/components/agent-conversation/conversation-source";
import {
  compareCommGraphEvents,
  type CommGraphEvent,
} from "@/lib/comm-graph/comm-graph-events";
import {
  isReadBackTo,
  pairReachFrom,
  pairReachHolding,
} from "@/lib/comm-graph/comm-graph-pair-reach";

/** The chats that stand for the two sides, and what tells them from others. */
export interface ConversationChats {
  readonly sidesKey: string;
  readonly sides: AgentConversationSides;
}

export interface ReadTeam extends PagedConversation {
  /** Nothing comes of it until it is asked again. */
  readonly hasFailed: boolean;
  /** The reader wants its next older page. */
  readonly isOlderWanted: boolean;
}

type ConversationTeam =
  | ReadTeam
  /** The person may not read it. It is not asked again until that can change. */
  | { readonly kind: "denied"; readonly readId: number };

/** By environment. */
export type ConversationTeams = ReadonlyMap<string, ConversationTeam>;

export interface ConversationFeeds {
  readonly person: ConversationSource;
  readonly teams: ConversationTeams;
  /** What the teams are read for. */
  readonly chats: ConversationChats;
}

export type ConversationTeamAction =
  | ReadStep
  /** The pair's pages of one read cannot be had. */
  | { readonly type: "leave"; readonly readId: number }
  | { readonly type: "failed"; readonly readId: number }
  /** The feed there is now is another one, and what was read is not of it. */
  | { readonly type: "replaced"; readonly readId: number }
  | { readonly type: "denied" }
  /** The task was attached to the environment. */
  | { readonly type: "attached" }
  | { readonly type: "wantOlder" };

export type ConversationFeedsAction =
  | { readonly type: "person"; readonly action: ConversationAction }
  | {
      readonly type: "team";
      readonly environmentId: string;
      readonly action: ConversationTeamAction;
    }
  /** The environments there are, and the chats, which can both be others now. */
  | {
      readonly type: "teams";
      readonly environmentIds: ReadonlyArray<string>;
      readonly chats: ConversationChats;
    }
  /** The reader wants to go on past pages that had nothing to show. */
  | { readonly type: "goOn" }
  /** The teams that failed are asked again. */
  | { readonly type: "retry" }
  /** So are those that refused: the pool was connected to anew. */
  | { readonly type: "connected" };

export function openedFeeds(chats: ConversationChats): ConversationFeeds {
  return {
    person: openedConversation({
      read: { readId: 0, ...chats, feed: null },
      onScreen: null,
      waits: false,
      refused: new Set(),
    }),
    teams: new Map(),
    chats,
  };
}

function openedTeam(
  environmentId: string,
  readId: number,
  chats: ConversationChats,
  onScreen: DrawnMessages | null,
): ReadTeam {
  const read = { readId, ...chats, feed: environmentId };
  return {
    ...openedPages(read, onScreen, "pair"),
    hasFailed: false,
    isOlderWanted: false,
  };
}

export function conversationFeeds(
  feeds: ConversationFeeds,
  action: ConversationFeedsAction,
): ConversationFeeds {
  switch (action.type) {
    case "person": {
      const person = conversationSource(feeds.person, action.action);
      return person === feeds.person ? feeds : { ...feeds, person };
    }
    case "team": {
      const { environmentId } = action;
      return withTeams(feeds, (team, id) =>
        id === environmentId
          ? conversationTeam(team, id, action.action, feeds.chats)
          : team,
      );
    }
    case "teams":
      return withEnvironments(feeds, action.environmentIds, action.chats);
    case "goOn": {
      const { person } = feeds;
      const next = withTeams(feeds, (team) =>
        team.kind === "denied" ? team : withGoOn(team),
      );
      return person.kind === "denied"
        ? next
        : { ...next, person: withGoOn(person) };
    }
    case "retry":
      return withTeams(feeds, (team) =>
        team.kind !== "denied" && team.hasFailed
          ? { ...team, hasFailed: false }
          : team,
      );
    case "connected":
      return withTeams(
        conversationFeeds(feeds, { type: "retry" }),
        (team, id) =>
          team.kind === "denied"
            ? openedTeam(id, team.readId + 1, feeds.chats, null)
            : team,
      );
  }
}

function withGoOn<Paged extends PagedConversation>(paged: Paged): Paged {
  return { ...paged, read: withStep(paged.read, { type: "goOn" }, null) };
}

/** `feeds` as it is where `next` gives every team back. */
function withTeams(
  feeds: ConversationFeeds,
  next: (team: ConversationTeam, environmentId: string) => ConversationTeam,
): ConversationFeeds {
  const teams = new Map(
    [...feeds.teams].map(([id, team]) => [id, next(team, id)]),
  );
  const isSame = [...feeds.teams].every(([id, team]) => teams.get(id) === team);
  return isSame ? feeds : { ...feeds, teams };
}

function withEnvironments(
  feeds: ConversationFeeds,
  environmentIds: ReadonlyArray<string>,
  chats: ConversationChats,
): ConversationFeeds {
  const { teams } = feeds;
  const isSamePair = feeds.chats.sidesKey === chats.sidesKey;
  if (
    isSamePair &&
    teams.size === environmentIds.length &&
    environmentIds.every((id) => teams.has(id))
  ) {
    return feeds;
  }
  const next = environmentIds.map((id): [string, ConversationTeam] => {
    const team = teams.get(id);
    if (team === undefined) return [id, openedTeam(id, 0, chats, null)];
    return [
      id,
      isSamePair || team.kind === "denied"
        ? team
        : openedTeam(id, team.read.readId + 1, chats, drawnMessages(team.read)),
    ];
  });
  return { ...feeds, teams: new Map(next), chats };
}

function conversationTeam(
  team: ConversationTeam,
  environmentId: string,
  action: ConversationTeamAction,
  chats: ConversationChats,
): ConversationTeam {
  if (team.kind === "denied") {
    return action.type === "attached"
      ? openedTeam(environmentId, team.readId + 1, chats, null)
      : team;
  }
  const { read } = team;
  if ("readId" in action && action.readId !== read.readId) return team;
  switch (action.type) {
    case "read": {
      const { keptFrom, step } = action;
      const next = withStep(read, step, keptFrom ?? null);
      if (next === read) return team;
      const isOlderWanted = team.isOlderWanted && step.type !== "older";
      return { ...team, read: next, isOlderWanted };
    }
    case "leave": {
      const { feed, sides, sidesKey } = read;
      return {
        ...openedPages(
          { readId: read.readId + 1, sidesKey, sides, feed },
          drawnMessages(read),
          "feed",
        ),
        hasFailed: false,
        isOlderWanted: false,
      };
    }
    case "failed":
      return { ...team, hasFailed: true };
    case "replaced":
      return openedTeam(environmentId, read.readId + 1, chats, null);
    case "denied":
      return { kind: "denied", readId: read.readId };
    case "attached":
      return openedTeam(
        environmentId,
        read.readId + 1,
        chats,
        drawnMessages(read),
      );
    case "wantOlder":
      return { ...team, isOlderWanted: true };
  }
}

/** The messages of every feed, as one list. */
export interface ConversationList extends PairConversation {
  /** A feed is missing for as long as it is not asked again. */
  readonly hasFailed: boolean;
  /** Goes on past pages that had nothing to show, `null` with nothing paused. */
  readonly goOn: (() => void) | null;
}

/** Where a message is in the list. */
export function conversationPlace(event: CommGraphEvent): PairPosition {
  return { capturedAt: event.timestamp, eventId: event.eventId ?? "" };
}

/** What the list asks for. */
interface ConversationListAsks {
  /** `null` while no team is to be asked for older messages. */
  readonly teamOlder: ((environmentId: string) => void) | null;
  readonly goOn: () => void;
}

/** The list of `person`, whoever reads it, with the teams' messages in it. */
export function conversationList(
  person: PairConversation,
  teams: ConversationTeams,
  asks: ConversationListAsks,
): ConversationList {
  const feeds = [
    { ...person, hasFailed: false },
    ...[...teams].flatMap(([environmentId, team]) =>
      team.kind === "denied" ? [] : [listedTeam(environmentId, team, asks)],
    ),
  ];
  const listed = feeds.filter((feed) => feed.opened);
  const holding = pairReachHolding(
    listed.map((feed) => ({ ...feed.drawn.reach, feed })),
  );
  // While a feed starts again nothing older is asked of it: what is drawn of it
  // is the read before.
  const held = holding?.feed.hasJoined === true ? holding.feed : null;
  const isPaused = held?.isPaused ?? false;
  return {
    drawn: {
      ...person.drawn,
      events: mergedMessages(
        listed.map(({ drawn }) => drawn),
        holding?.before ?? null,
      ),
      reach: holding ?? pairReachFrom(null),
    },
    hasJoined: person.hasJoined,
    opened: feeds.every(
      (feed) => feed.opened || feed.hasFailed || feed.isPaused,
    ),
    replaying: feeds.some((feed) => feed.replaying),
    complete: feeds.every((feed) => feed.complete),
    before: holding?.before ?? null,
    isPaused,
    loadingOlder: feeds.some((feed) => feed.hasJoined && feed.loadingOlder),
    loadOlder: held?.loadOlder ?? null,
    hasFailed: feeds.some((feed) => feed.hasFailed),
    goOn:
      isPaused || feeds.some((feed) => !feed.hasJoined && feed.isPaused)
        ? asks.goOn
        : null,
  };
}

function listedTeam(
  environmentId: string,
  { hasFailed, isOlderWanted, read }: ReadTeam,
  { teamOlder }: ConversationListAsks,
): PairConversation & { readonly hasFailed: boolean } {
  const canAsk = teamOlder !== null && !hasFailed;
  return {
    ...conversationOf(read, {
      loadingOlder: canAsk && isOlderWanted,
      loadOlder:
        canAsk && !isOlderWanted ? () => teamOlder(environmentId) : null,
    }),
    hasFailed,
  };
}

/** Each message once, back to `before`, in display order. */
function mergedMessages(
  lists: ReadonlyArray<DrawnMessages>,
  before: PairPosition | null,
): ReadonlyArray<CommGraphEvent> {
  if (lists.length === 1) return lists[0].events;
  const events = new Map<string, CommGraphEvent>();
  for (const list of lists) {
    for (const event of list.events) {
      const key = event.eventId ?? conversationRowId(event);
      if (!events.has(key) && isReadBackTo(before, conversationPlace(event))) {
        events.set(key, event);
      }
    }
  }
  return [...events.values()].sort(compareCommGraphEvents);
}
