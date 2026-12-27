import { describe, expect, it } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { armEvent } from "@/hooks/environment/__tests__/arm-pool-test-support";
import { askedOf } from "@/lib/comm-graph/__tests__/cloud-feed-test-support";
import {
  listedComputer,
  personComputer,
  teamComputer,
} from "@/lib/comm-graph/__tests__/listed-computers";
import type { CommGraphFeedRelays } from "@/lib/comm-graph/comm-graph-cloud-feeds";
import {
  normalizeCloudEvent,
  type CommGraphFeedSnapshot,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import {
  commGraphFeedsOf,
  type CommGraphDirectory,
} from "@/lib/comm-graph/comm-graph-feed";
import {
  commGraphFeedPlan,
  commGraphHistoryState,
  hasUnreadCommGraphTeam,
  isCommGraphHistoryComplete,
  isCommGraphHistoryWhole,
  type CommGraphHistoryState,
} from "@/lib/comm-graph/comm-graph-feed-plan";
import type { EnvironmentArmGraphFeeds } from "@/lib/comm-graph/compose-comm-graph-events";
import type { NewBotTaskTeam } from "@/lib/composer/new-bot-host";
import type { EnvironmentArmAnswer } from "@/lib/environment-arm/environment-arm-lanes";

const TEAM = "team:team-1";
const ROW_WIRE = armEvent("event-1", 1);
const OWN = personComputer("own");
const TEAMS = teamComputer("teams", "team-1");
/** This machine while it is not enrolled. */
const UNENROLLED = listedComputer("unenrolled", null);
const DIRECTORY = [OWN, TEAMS, UNENROLLED];

const NO_ARMS: EnvironmentArmGraphFeeds = {
  arms: [],
  pending: false,
  unread: false,
};
const ARMS_PENDING: EnvironmentArmGraphFeeds = {
  arms: [],
  pending: true,
  unread: false,
};

/** The viewer is in a team, and the list of environments could not be read. */
const ARMS_UNREAD: EnvironmentArmGraphFeeds = {
  arms: [],
  pending: false,
  unread: true,
};

function arm(answer: EnvironmentArmAnswer): EnvironmentArmGraphFeeds {
  return armHolding(answer, [], answer === "delivering");
}

function armHolding(
  answer: EnvironmentArmAnswer,
  events: ReadonlyArray<typeof ROW_WIRE>,
  historyRead: boolean,
): EnvironmentArmGraphFeeds {
  return {
    arms: [{ teamId: "team-1", events, historyRead, answer }],
    pending: false,
    unread: false,
  };
}

interface PlanCase {
  readonly name: string;
  readonly relayHostIds: ReadonlyArray<string>;
  readonly directory: CommGraphDirectory;
  /** The first read of the list of computers has failed. */
  readonly listFailed: boolean;
  readonly arms: EnvironmentArmGraphFeeds;
  readonly hasPool: boolean;
  readonly feeds: Readonly<Record<string, CommGraphFeedRelays>>;
}

const WITHOUT_POOL = {
  directory: DIRECTORY,
  listFailed: false,
  arms: NO_ARMS,
  hasPool: false,
};
const WITH_POOL = { ...WITHOUT_POOL, hasPool: true };

const PLAN_CASES: ReadonlyArray<PlanCase> = [
  {
    name: "gives each computer's feed that computer",
    ...WITHOUT_POOL,
    relayHostIds: ["own", "teams"],
    feeds: { person: askedOf(["own"]), [TEAM]: askedOf(["teams"]) },
  },
  {
    name: "reads the person's feed through a machine that is not enrolled",
    ...WITHOUT_POOL,
    relayHostIds: ["unenrolled"],
    feeds: { person: askedOf(["unenrolled"]) },
  },
  {
    name: "asks the pool for the person's feed after the person's computers",
    ...WITH_POOL,
    relayHostIds: ["own"],
    feeds: { person: askedOf(["own", POOL_HOST_ID]) },
  },
  {
    name: "asks the pool first when it is the first to relay",
    ...WITH_POOL,
    relayHostIds: [POOL_HOST_ID, "own"],
    feeds: { person: askedOf([POOL_HOST_ID, "own"]) },
  },
  {
    name: "dials no computer before the list of computers is read",
    ...WITH_POOL,
    directory: null,
    relayHostIds: ["own"],
    feeds: {},
  },
  {
    name: "asks a relaying pool before the list of computers is read",
    ...WITH_POOL,
    directory: null,
    relayHostIds: [POOL_HOST_ID],
    feeds: { person: askedOf([POOL_HOST_ID]) },
  },
  {
    name: "asks the pool for the person's feed once the list of computers has failed",
    ...WITH_POOL,
    directory: null,
    listFailed: true,
    relayHostIds: ["own"],
    feeds: { person: askedOf([POOL_HOST_ID]) },
  },
  {
    name: "asks nobody once the list of computers has failed without a pool",
    ...WITHOUT_POOL,
    directory: null,
    listFailed: true,
    relayHostIds: ["own"],
    feeds: {},
  },
  {
    name: "does not ask a computer that is not listed",
    ...WITHOUT_POOL,
    relayHostIds: ["ghost"],
    feeds: {},
  },
  {
    name: "asks the pool instead of a computer that is not listed",
    ...WITH_POOL,
    relayHostIds: ["ghost"],
    feeds: { person: askedOf([POOL_HOST_ID]) },
  },
  {
    name: "reads a team's feed by the arm that delivers it",
    ...WITHOUT_POOL,
    arms: arm("delivering"),
    relayHostIds: ["teams"],
    feeds: { [TEAM]: { hostIds: [], source: "arm" } },
  },
  {
    name: "has a team's feed from an arm with no computer to relay it",
    ...WITHOUT_POOL,
    arms: arm("delivering"),
    relayHostIds: [],
    feeds: { [TEAM]: { hostIds: [], source: "arm" } },
  },
  {
    name: "reads nothing of a team whose arm is refused",
    ...WITHOUT_POOL,
    arms: arm("refused"),
    relayHostIds: ["teams"],
    feeds: { [TEAM]: { hostIds: [], source: "none" } },
  },
  {
    name: "holds a team's computers while its arm has not answered",
    ...WITHOUT_POOL,
    arms: arm("pending"),
    relayHostIds: ["teams"],
    feeds: { [TEAM]: askedOf([]) },
  },
  {
    name: "holds a team's computers while the arms are not all known",
    ...WITHOUT_POOL,
    arms: ARMS_PENDING,
    relayHostIds: ["teams"],
    feeds: { [TEAM]: askedOf([]) },
  },
  {
    name: "reads a team's computers when its arm is down",
    ...WITHOUT_POOL,
    arms: arm("down"),
    relayHostIds: ["teams"],
    feeds: { [TEAM]: askedOf(["teams"]) },
  },
];

describe("commGraphFeedPlan", () => {
  it.each(PLAN_CASES)("$name", ({ feeds, directory, listFailed, ...input }) => {
    const plan = commGraphFeedPlan({
      ...input,
      feedByHostId: commGraphFeedsOf(directory),
      awaitsList: directory === null && !listFailed,
    });

    expect(Object.fromEntries(plan.feeds)).toEqual(feeds);
  });
});

const ROW = normalizeCloudEvent(ROW_WIRE);

const IN: CommGraphFeedSnapshot = {
  events: [ROW],
  status: "live",
  relayHostId: "relay",
  cursor: 1,
  snapshotBoundary: null,
  historyCaughtUp: true,
  historyRead: true,
  lastArrival: null,
  refused: false,
};
const ON_ITS_WAY = { ...IN, historyCaughtUp: false, historyRead: false };
/** Read to its end by a stream that is closed, with the next not there yet. */
const CLOSED = {
  ...IN,
  status: "connecting" as const,
  historyCaughtUp: false,
};
const LOST = { ...IN, status: "unreachable" as const };
const REFUSED = {
  ...ON_ITS_WAY,
  status: "unreachable" as const,
  events: [],
  refused: true,
};

const NOT_THE_TEAMS: NewBotTaskTeam = { kind: "read", teamId: null };
const THE_TEAMS: NewBotTaskTeam = { kind: "read", teamId: "team-1" };

interface HistoryCase {
  readonly name: string;
  readonly directory: CommGraphDirectory;
  /** The first read of the list of computers has failed. */
  readonly listFailed: boolean;
  readonly relayHostIds: ReadonlyArray<string>;
  readonly arms: EnvironmentArmGraphFeeds;
  readonly feeds: Readonly<Record<string, CommGraphFeedSnapshot>>;
  readonly taskTeam: NewBotTaskTeam;
  readonly state: CommGraphHistoryState;
  /** Whether a team's feed has nobody to be asked through. */
  readonly unread: boolean;
  /** Whether no row of the task is on its way that is not here. */
  readonly complete: boolean;
  /** Whether the rows run to the end of the history as last read. */
  readonly whole: boolean;
}

const NOTHING_IN = { complete: false, whole: false };
const ALL_IN = { complete: true, whole: true };
/** The rows run to the end, and a feed that nobody can be asked for is open. */
const WHOLE_ONLY = { complete: false, whole: true };

const BOTH_ONLINE = {
  directory: [OWN, TEAMS],
  listFailed: false,
  relayHostIds: ["own", "teams"],
  arms: NO_ARMS,
  taskTeam: THE_TEAMS,
  unread: false,
};
const TEAM_ONLINE = { ...BOTH_ONLINE, relayHostIds: ["teams"] };
const PERSON_ONLINE = {
  ...BOTH_ONLINE,
  relayHostIds: ["own"],
  feeds: { person: IN },
  unread: true,
};
const PERSON_ALONE = { ...PERSON_ONLINE, directory: [OWN] };
const ARM_SERVES = {
  ...BOTH_ONLINE,
  relayHostIds: ["own"],
  feeds: { person: IN },
};

/** Before the list of computers is read, only the pool can be asked. */
const POOL_ALONE = {
  ...ARM_SERVES,
  directory: null,
  relayHostIds: [POOL_HOST_ID],
};

/** The list of computers cannot be read, so the pool is still the only one. */
const POOL_WITHOUT_LIST = { ...POOL_ALONE, listFailed: true };

const HISTORY_CASES: ReadonlyArray<HistoryCase> = [
  {
    name: "both online and in",
    ...BOTH_ONLINE,
    feeds: { person: IN, [TEAM]: IN },
    state: "complete",
    ...ALL_IN,
  },
  {
    name: "both online, the team's feed on its way",
    ...BOTH_ONLINE,
    feeds: { person: IN, [TEAM]: ON_ITS_WAY },
    state: "loading",
    ...NOTHING_IN,
  },
  {
    name: "both online, the person's feed on its way",
    ...BOTH_ONLINE,
    feeds: { person: ON_ITS_WAY, [TEAM]: IN },
    state: "loading",
    ...NOTHING_IN,
  },
  {
    name: "both online, the team's feed not started",
    ...BOTH_ONLINE,
    feeds: { person: IN },
    state: "loading",
    ...NOTHING_IN,
  },
  {
    name: "a feed read to its end and closed since",
    ...BOTH_ONLINE,
    feeds: { person: CLOSED, [TEAM]: IN },
    state: "loading",
    ...WHOLE_ONLY,
  },
  {
    name: "a feed unreachable after it was caught up",
    ...BOTH_ONLINE,
    feeds: { person: LOST, [TEAM]: IN },
    state: "unavailable",
    ...ALL_IN,
  },
  {
    name: "both online, the team's feed refused with nothing held",
    ...BOTH_ONLINE,
    feeds: { person: IN, [TEAM]: REFUSED },
    state: "complete",
    ...ALL_IN,
  },
  {
    name: "both online, the team's feed refused after it brought rows",
    ...BOTH_ONLINE,
    feeds: { person: IN, [TEAM]: { ...LOST, refused: true } },
    state: "unavailable",
    ...ALL_IN,
  },
  {
    name: "only the team's online, the person having a computer",
    ...TEAM_ONLINE,
    feeds: { [TEAM]: IN },
    state: "unavailable",
    ...NOTHING_IN,
  },
  {
    name: "only the team's online, the person having no computer",
    ...TEAM_ONLINE,
    directory: [TEAMS],
    feeds: { [TEAM]: IN },
    state: "complete",
    ...ALL_IN,
  },
  {
    name: "only the team's online, rows of the person's feed held",
    ...TEAM_ONLINE,
    directory: [TEAMS],
    feeds: { person: LOST, [TEAM]: IN },
    state: "unavailable",
    ...ALL_IN,
  },
  {
    name: "only the person's online, the task being the team's",
    ...PERSON_ONLINE,
    state: "unavailable",
    ...WHOLE_ONLY,
  },
  {
    name: "only the person's online, the task not being the team's",
    ...PERSON_ONLINE,
    taskTeam: NOT_THE_TEAMS,
    state: "complete",
    ...WHOLE_ONLY,
  },
  {
    name: "only the person's online, the task's team not answered",
    ...PERSON_ONLINE,
    taskTeam: { kind: "pending" },
    state: "loading",
    ...WHOLE_ONLY,
  },
  {
    name: "only the person's online, the task's team not to be had",
    ...PERSON_ONLINE,
    taskTeam: { kind: "unknown" },
    state: "complete",
    ...WHOLE_ONLY,
  },
  {
    name: "the arms unread, the task being a team's that nothing names",
    ...PERSON_ALONE,
    arms: ARMS_UNREAD,
    state: "unavailable",
    ...WHOLE_ONLY,
  },
  {
    name: "the arms unread, the task's team not answered",
    ...PERSON_ALONE,
    arms: ARMS_UNREAD,
    taskTeam: { kind: "pending" },
    state: "loading",
    ...WHOLE_ONLY,
  },
  {
    name: "the arms unread, the task being no team's",
    ...PERSON_ALONE,
    arms: ARMS_UNREAD,
    taskTeam: NOT_THE_TEAMS,
    state: "complete",
    ...WHOLE_ONLY,
  },
  {
    name: "the arms unread, the task's team not to be had",
    ...PERSON_ALONE,
    arms: ARMS_UNREAD,
    taskTeam: { kind: "unknown" },
    state: "complete",
    ...WHOLE_ONLY,
  },
  {
    name: "the arms unread, the task's team read by its computer",
    ...BOTH_ONLINE,
    arms: ARMS_UNREAD,
    feeds: { person: IN, [TEAM]: IN },
    unread: true,
    state: "complete",
    ...WHOLE_ONLY,
  },
  {
    name: "the list of arms still loading",
    ...ARM_SERVES,
    directory: [OWN],
    arms: { arms: [], pending: true, unread: true },
    state: "loading",
    ...NOTHING_IN,
  },
  {
    name: "a team's rows held with its computers gone",
    ...PERSON_ONLINE,
    feeds: { person: IN, [TEAM]: LOST },
    taskTeam: NOT_THE_TEAMS,
    unread: false,
    state: "unavailable",
    ...ALL_IN,
  },
  {
    name: "the arm delivering",
    ...ARM_SERVES,
    arms: arm("delivering"),
    state: "complete",
    ...ALL_IN,
  },
  {
    name: "the arm down with its history read",
    ...ARM_SERVES,
    directory: [OWN],
    arms: armHolding("down", [ROW_WIRE], true),
    state: "unavailable",
    ...ALL_IN,
  },
  {
    name: "the arm down having stopped half way",
    ...ARM_SERVES,
    directory: [OWN],
    arms: armHolding("down", [ROW_WIRE], false),
    state: "unavailable",
    ...NOTHING_IN,
  },
  {
    name: "the arm refused",
    ...ARM_SERVES,
    arms: arm("refused"),
    state: "complete",
    ...ALL_IN,
  },
  {
    name: "the arm not answered",
    ...ARM_SERVES,
    arms: arm("pending"),
    state: "loading",
    ...NOTHING_IN,
  },
  {
    name: "the arms not all known",
    ...ARM_SERVES,
    directory: [OWN],
    arms: ARMS_PENDING,
    state: "loading",
    ...NOTHING_IN,
  },
  {
    name: "the list of computers not read and nobody asked",
    ...BOTH_ONLINE,
    directory: null,
    feeds: {},
    state: "loading",
    ...NOTHING_IN,
  },
  {
    name: "the pool caught up before the list of computers",
    ...POOL_ALONE,
    state: "complete",
    ...ALL_IN,
  },
  {
    name: "an arm delivering before the list of computers",
    ...POOL_ALONE,
    arms: arm("delivering"),
    state: "complete",
    ...ALL_IN,
  },
  {
    name: "an arm refused before the list of computers",
    ...POOL_ALONE,
    arms: arm("refused"),
    state: "complete",
    ...ALL_IN,
  },
  {
    name: "an arm down before the list of computers",
    ...POOL_ALONE,
    arms: arm("down"),
    taskTeam: NOT_THE_TEAMS,
    unread: true,
    state: "loading",
    ...WHOLE_ONLY,
  },
  {
    name: "an arm down with its history read before the list of computers",
    ...POOL_ALONE,
    arms: armHolding("down", [ROW_WIRE], true),
    state: "unavailable",
    ...WHOLE_ONLY,
  },
  {
    name: "the arms unread before the list of computers",
    ...POOL_ALONE,
    arms: ARMS_UNREAD,
    taskTeam: NOT_THE_TEAMS,
    unread: true,
    state: "loading",
    ...WHOLE_ONLY,
  },
  {
    name: "the list of computers failed and nobody asked",
    ...BOTH_ONLINE,
    directory: null,
    listFailed: true,
    feeds: {},
    state: "unavailable",
    ...NOTHING_IN,
  },
  {
    name: "the pool caught up and the list of computers failed",
    ...POOL_WITHOUT_LIST,
    state: "complete",
    ...ALL_IN,
  },
  {
    name: "an arm down and the list of computers failed, the task being the team's",
    ...POOL_WITHOUT_LIST,
    arms: arm("down"),
    unread: true,
    state: "unavailable",
    ...WHOLE_ONLY,
  },
  {
    name: "an arm down and the list of computers failed, the task being no team's",
    ...POOL_WITHOUT_LIST,
    arms: arm("down"),
    taskTeam: NOT_THE_TEAMS,
    unread: true,
    state: "complete",
    ...WHOLE_ONLY,
  },
  {
    name: "the arms unread and the list of computers failed",
    ...POOL_WITHOUT_LIST,
    arms: ARMS_UNREAD,
    taskTeam: NOT_THE_TEAMS,
    unread: true,
    state: "complete",
    ...WHOLE_ONLY,
  },
  {
    name: "a machine that is not enrolled on its way",
    ...BOTH_ONLINE,
    directory: [UNENROLLED],
    relayHostIds: ["unenrolled"],
    feeds: { person: ON_ITS_WAY },
    state: "loading",
    ...NOTHING_IN,
  },
  {
    name: "nobody at all to ask",
    ...BOTH_ONLINE,
    directory: [],
    relayHostIds: [],
    feeds: {},
    state: "unavailable",
    ...NOTHING_IN,
  },
];

describe("the history of a task's feeds", () => {
  it.each(HISTORY_CASES)("is $state with $name", (row) => {
    const awaitsList = row.directory === null && !row.listFailed;
    const plan = commGraphFeedPlan({
      relayHostIds: row.relayHostIds,
      feedByHostId: commGraphFeedsOf(row.directory),
      awaitsList,
      arms: row.arms,
      hasPool: false,
    });
    const input = {
      plan,
      feeds: new Map(Object.entries(row.feeds)),
      awaitsList,
      arms: row.arms,
    };

    expect(commGraphHistoryState(input, row.taskTeam)).toBe(row.state);
    expect(hasUnreadCommGraphTeam(input)).toBe(row.unread);
    expect(isCommGraphHistoryComplete(input)).toBe(row.complete);
    expect(isCommGraphHistoryWhole(input)).toBe(row.whole);
  });
});
