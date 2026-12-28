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
  pairReachHolding,
} from "@/lib/comm-graph/comm-graph-pair-reach";

/** The chats that stand for the two sides, and what tells them from others. */
export interface ConversationChats {
  readonly sidesKey: string;
  readonly sides: AgentConversationSides;
}

/**
 * How the read of a team goes: `interrupted` while its stream is out and comes
 * back by itself, `failed` where nothing comes of it until it is asked again.
 */
export type TeamReadStatus = "running" | "interrupted" | "failed";

export interface ReadTeam extends PagedConversation {
  readonly status: TeamReadStatus;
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
  | {
      readonly type: "status";
      readonly readId: number;
      readonly status: TeamReadStatus;
    }
  /** The feed there is now is another one, and what was read is not of it. */
  | { readonly type: "replaced"; readonly readId: number }
  | { readonly type: "denied" }
  /** The task was attached to the environment: nothing read before counts. */
  | { readonly type: "attached" };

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
  return { ...openedPages(read, onScreen, "pair"), status: "running" };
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
    case "retry":
      return withTeams(feeds, (team) =>
        team.kind !== "denied" && team.status === "failed"
          ? { ...team, status: "running" }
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
  if (action.type === "attached") {
    const { readId } = team.kind === "denied" ? team : team.read;
    return openedTeam(environmentId, readId + 1, chats, null);
  }
  if (team.kind === "denied") return team;
  const { read, status } = team;
  if ("readId" in action && action.readId !== read.readId) return team;
  switch (action.type) {
    case "read": {
      const { keptFrom, step } = action;
      const next = withStep(read, step, keptFrom ?? null);
      return next === read ? team : { ...team, read: next };
    }
    case "leave": {
      const { feed, sides, sidesKey } = read;
      return {
        ...openedPages(
          { readId: read.readId + 1, sidesKey, sides, feed },
          drawnMessages(read),
          "feed",
        ),
        status: "running",
      };
    }
    case "status":
      // One that has failed is heard of again only once it is asked again.
      return status === "failed" || action.status === status
        ? team
        : { ...team, status: action.status };
    case "replaced":
      return openedTeam(environmentId, read.readId + 1, chats, null);
    case "denied":
      return { kind: "denied", readId: read.readId };
  }
}

/** The messages of every feed, as one list. */
export interface ConversationList extends PairConversation {
  /** A feed is missing for as long as it is not asked again. */
  readonly hasFailed: boolean;
}

/** Where a message is in the list. */
export function conversationPlace(event: CommGraphEvent): PairPosition {
  return { capturedAt: event.timestamp, eventId: event.eventId ?? "" };
}

/** Who is asked for the teams' messages. */
export interface TeamsAsked {
  /** `null` while nobody can be. Another object once it is somebody else. */
  readonly pool: object | null;
  /** `null` while no older ones are to be asked for. */
  readonly askOlder: ((environmentId: string, readId: number) => void) | null;
}

/** The list of `person`, whoever reads it, with the teams' messages in it. */
export function conversationList(
  person: PairConversation,
  teams: ConversationTeams,
  asked: TeamsAsked,
): ConversationList {
  const feeds = [
    { ...person, hasFailed: false },
    ...[...teams].flatMap(([environmentId, team]) =>
      team.kind === "denied" ? [] : [listedTeam(environmentId, team, asked)],
    ),
  ];
  const listed = feeds.filter((feed) => feed.opened);
  const lists = listed.map(({ drawn }) => drawn);
  const holding = pairReachHolding(
    listed.map((feed) => ({ ...feed.drawn.reach, feed })),
  );
  const before = holding?.before ?? null;
  // While a feed starts again nothing older is asked of it: what is drawn of it
  // is the read before.
  const held = holding?.feed.hasJoined === true ? holding.feed : null;
  return {
    drawn: {
      ...person.drawn,
      sides: sidesOf([person.drawn, ...lists]),
      events: mergedMessages(lists, before),
      reach: { before },
    },
    hasJoined: person.hasJoined,
    opened: feeds.every((feed) => feed.opened),
    replaying: feeds.some((feed) => feed.replaying),
    complete: feeds.every((feed) => feed.complete),
    before,
    loadingOlder: feeds.some((feed) => feed.hasJoined && feed.loadingOlder),
    loadOlder: held?.loadOlder ?? null,
    hasFailed: feeds.some((feed) => feed.hasFailed),
  };
}

function listedTeam(
  environmentId: string,
  { read, status }: ReadTeam,
  { askOlder, pool }: TeamsAsked,
): PairConversation & { readonly hasFailed: boolean } {
  const { olderAsked, readId } = read;
  const canAsk = pool !== null && status !== "failed";
  const isOlderOut = canAsk && olderAsked === pool;
  const conversation = conversationOf(read, {
    loadingOlder: isOlderOut,
    loadOlder:
      canAsk && !isOlderOut && askOlder !== null
        ? () => askOlder(environmentId, readId)
        : null,
  });
  return {
    ...conversation,
    // Nobody waits for what no stream is bringing.
    replaying: conversation.replaying && pool !== null && status === "running",
    hasFailed: status === "failed",
  };
}

/**
 * Every chat that one of `lists` is of. While the chats change, a feed that is
 * read for the new ones is drawn beside one that still has those before.
 */
function sidesOf(lists: ReadonlyArray<DrawnMessages>): AgentConversationSides {
  const sides = [...new Set(lists.map((list) => list.sides))];
  return sides.length === 1
    ? sides[0]
    : {
        a: new Set(sides.flatMap(({ a }) => [...a])),
        b: new Set(sides.flatMap(({ b }) => [...b])),
      };
}

/** Each message once, back to `before`, in display order. */
function mergedMessages(
  lists: ReadonlyArray<DrawnMessages>,
  before: PairPosition | null,
): ReadonlyArray<CommGraphEvent> {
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
