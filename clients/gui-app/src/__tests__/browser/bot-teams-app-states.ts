import type { ConnectorServiceAudience } from "@traycer/protocol/environment/connector-bot-audience";
import type { ConnectorBotPeopleResponse } from "@traycer/protocol/environment/connector-bot-people";
import type {
  ConnectorPlaceRow,
  ConnectorPlacesResponse,
} from "@traycer/protocol/environment/connector-places";
import type {
  TeamsAppChoices,
  TeamsAppState,
} from "@traycer/protocol/environment/connector-teams-app";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";
import type {
  OwnTeamsAppState,
  TeamsRowInput,
} from "@/components/task-bots/bot-channels/teams-row";
import type { TeamsPanelKind } from "@/components/task-bots/bot-channels/use-teams-row";

export const INSTALL_KEY = "55555555-5555-4555-8555-555555555555";
const LINK = "https://traycer.example/connect/teams/7k4mq2xd";
const TEAMS = ["Engineering", "Marketing", "Sales", "Support"].map(
  (name, index) => ({
    teamId: `66666666-6666-4666-8666-66666666666${String(index)}`,
    name,
  }),
);
type ConnectedTeamsApp = Extract<TeamsAppState, { state: "connected" }>;
type TeamState = ConnectedTeamsApp["teams"][number]["state"];

function team(
  name: string,
  state: TeamState,
  hearsAll: boolean,
): ConnectedTeamsApp["teams"][0] {
  const found = TEAMS.find((item) => item.name === name);
  if (found === undefined) throw new Error(`no team ${name}`);
  return { ...found, state, hearsAll };
}

const CONNECTED: ConnectedTeamsApp = {
  state: "connected",
  installKey: INSTALL_KEY,
  access: "full",
  name: "Reviewer",
  teams: [team("Engineering", "added", true), team("Marketing", "added", true)],
  removedInTeams: false,
  reached: true,
  change: null,
  openUrl: "https://teams.microsoft.com/l/channel/a",
  addUrl: "https://teams.microsoft.com/l/app/a",
  request: null,
};
const EACH: ConnectedTeamsApp = {
  ...CONNECTED,
  access: "each",
  request: { ask: "add", link: LINK },
};
const NONE: OwnTeamsAppState = {
  state: "none",
  access: "full",
  refusal: null,
  refusalName: null,
  request: null,
};

const TRIP: ReturnView = {
  github: false,
  askers: [],
  key: "teams",
  name: "Teams",
  discord: null,
  discordInstall: null,
  catalogueId: "teams",
  phase: 1,
  state: { kind: "waiting", copied: false },
  busy: false,
  doing: null,
  failure: null,
  browserFailed: false,
  second: false,
  cancelling: false,
  exhausted: false,
  copyLimit: false,
  line: null,
  workspace: null,
  approvedPlace: null,
  bots: [],
  teamsApproval: "full",
};

const LISTENING_STAMP = "2026-12-25T09:00:00.000Z";
const TEAMS_LEVELS: ConnectorPlacesResponse["levels"] = {
  place: ["everything", "mentions"],
  thread: ["everything", "replies", "mentions"],
};

function place(
  fields: Partial<ConnectorPlaceRow> &
    Pick<ConnectorPlaceRow, "place" | "name">,
): ConnectorPlaceRow {
  return {
    thread: null,
    kind: "public",
    inPlace: null,
    level: "mentions",
    receiverChatId: null,
    posts: null,
    setBy: null,
    updatedAt: LISTENING_STAMP,
    ...fields,
  };
}

const ALERTS_EVERYTHING = place({
  place: "T1:alerts",
  group: "Engineering",
  name: "Alerts",
  level: "everything",
  posts: { count: 214, more: false },
  setBy: { how: "set", name: "Priya Shah" },
});
const ALL_CHANNELS: readonly ConnectorPlaceRow[] = [
  place({ place: "T1:alerts", group: "Engineering", name: "Alerts" }),
  place({ place: "T1:review", group: "Engineering", name: "Code review" }),
  place({ place: "T1:general", group: "Engineering", name: "General" }),
  place({ place: "T1:releases", group: "Engineering", name: "Releases" }),
  place({ place: "T2:general", group: "Marketing", name: "General" }),
  place({ place: "T2:launches", group: "Marketing", name: "Launches" }),
];

function placesResponse(
  rows: readonly ConnectorPlaceRow[],
): ConnectorPlacesResponse {
  return {
    places: [...rows],
    threads: [],
    counts: { places: ALL_CHANNELS.length, threads: 0 },
    levels: TEAMS_LEVELS,
    nextCursor: null,
  };
}

export interface TeamsPageListening {
  readonly open: boolean;
  readonly set: ConnectorPlacesResponse;
  readonly all: ConnectorPlacesResponse;
  readonly audience: ConnectorServiceAudience;
  readonly people: ConnectorBotPeopleResponse["people"];
}

const DEFAULT_LISTENING: TeamsPageListening = {
  open: false,
  set: placesResponse([]),
  all: placesResponse(ALL_CHANNELS),
  audience: "anyone",
  people: [],
};
const SET_LISTENING: TeamsPageListening = {
  ...DEFAULT_LISTENING,
  open: true,
  set: placesResponse([ALERTS_EVERYTHING]),
  all: placesResponse([ALERTS_EVERYTHING, ...ALL_CHANNELS.slice(1)]),
};
const LONG_TEAM =
  "Customer support and incident response for every region we sell in";
/** Two channels of one team whose name is too long for the panel. */
const LONG_TEAM_LISTENING: TeamsPageListening = {
  ...DEFAULT_LISTENING,
  open: true,
  set: placesResponse([
    place({
      place: "T3:alerts",
      group: LONG_TEAM,
      name: "Alerts",
      level: "everything",
    }),
    place({
      place: "T3:releases",
      group: LONG_TEAM,
      name: "Releases",
      level: "replies",
    }),
  ]),
};
const WHO_LISTENING: TeamsPageListening = {
  ...DEFAULT_LISTENING,
  open: true,
  audience: "approved",
  people: [
    {
      person: "P1",
      displayName: "Sam Lee",
      username: "sam.lee",
      answer: "yes",
      answeredAt: "2026-12-25T08:00:00.000Z",
      version: "1",
    },
    {
      person: "P2",
      displayName: "Tom Baker",
      username: "tom.baker",
      answer: "yes",
      answeredAt: "2026-12-22T08:00:00.000Z",
      version: "1",
    },
  ],
};

const MENTIONS_ONLY_ALL: ConnectedTeamsApp = {
  ...CONNECTED,
  teams: [
    team("Engineering", "added", false),
    team("Marketing", "added", false),
  ],
};
const MENTIONS_ONLY_ONE: ConnectedTeamsApp = {
  ...CONNECTED,
  teams: [
    team("Engineering", "added", true),
    team("Marketing", "added", false),
  ],
};

export interface TeamsPageState {
  readonly app: OwnTeamsAppState;
  readonly input: Partial<Omit<TeamsRowInput, "app">>;
  readonly trip: ReturnView | null;
  readonly panel: TeamsPanelKind | null;
  readonly listening: TeamsPageListening | null;
}

function shows(
  app: OwnTeamsAppState,
  input: TeamsPageState["input"],
): TeamsPageState {
  return { app, input, trip: null, panel: null, listening: null };
}

/** Each named after the board that draws it, or after what the row says. */
export const TEAMS_PAGE_STATES: Readonly<Record<string, TeamsPageState>> = {
  waiting: {
    ...shows({ state: "not_connected", askName: null }, {}),
    trip: TRIP,
  },
  failed: {
    ...shows({ state: "not_connected", askName: null }, {}),
    trip: {
      ...TRIP,
      state: { kind: "failed" },
      failure: { code: "unknown", reason: null, approvalUrl: null },
    },
  },
  admin: shows(
    {
      state: "asked",
      answer: "waiting",
      request: { ask: "full", link: LINK },
    },
    {},
  ),
  declined: shows(
    {
      state: "asked",
      answer: "refused",
      request: { ask: "full", link: LINK },
    },
    {},
  ),
  "asked-submit": shows(
    {
      state: "asked",
      answer: "waiting",
      request: { ask: "submit", link: LINK },
    },
    {},
  ),
  "approved-other": shows(
    {
      state: "sign_in",
      reason: "approved",
      access: "full",
      name: "Sam Lee",
      request: { ask: "sign_in", link: LINK },
    },
    {},
  ),
  approved: shows(
    {
      state: "sign_in",
      reason: "approved",
      access: "full",
      name: null,
      request: null,
    },
    {},
  ),
  "ended-other": shows(
    {
      state: "sign_in",
      reason: "ended",
      access: "full",
      name: "Sam Lee",
      request: { ask: "sign_in", link: LINK },
    },
    {},
  ),
  ended: shows(
    {
      state: "sign_in",
      reason: "ended",
      access: "full",
      name: "Priya Shah",
      request: null,
    },
    {},
  ),
  "no-teams": shows(NONE, { noTeams: { ofName: "priya@acme.com" } }),
  "custom-apps-off": shows(
    {
      ...NONE,
      refusal: "custom_apps_off",
      refusalName: "Acme",
      request: { ask: "custom_apps", link: LINK },
    },
    {},
  ),
  "cannot-add": shows(
    {
      ...NONE,
      refusal: "account_cannot_add",
      refusalName: "Sam Lee",
      request: { ask: "full", link: LINK },
    },
    {},
  ),
  "long-name": shows(NONE, {
    bot: { name: "Pull request reviewer for the web app", description: null },
  }),
  "write-failed": shows(NONE, {
    failed: { op: "teams", installKey: null, add: [], remove: [] },
  }),
  teammate: shows({ state: "not_connected", askName: "Priya Shah" }, {}),
  pick: { ...shows(NONE, {}), panel: "add" },
  adding: shows({ state: "creating", installKey: INSTALL_KEY }, {}),
  "first-add": shows(
    {
      ...CONNECTED,
      reached: false,
      teams: [team("Engineering", "adding", true)],
    },
    {},
  ),
  "partial-add": shows(
    {
      ...CONNECTED,
      teams: [
        team("Engineering", "added", false),
        team("Marketing", "adding", true),
      ],
    },
    {},
  ),
  submitted: shows(
    {
      state: "submitted",
      installKey: INSTALL_KEY,
      answer: "waiting",
      request: { ask: "publish", link: LINK },
    },
    {},
  ),
  "submitted-refused": shows(
    {
      state: "submitted",
      installKey: INSTALL_KEY,
      answer: "refused",
      request: { ask: "publish", link: LINK },
    },
    {},
  ),
  "each-approved": shows({ ...EACH, teams: [], openUrl: null }, {}),
  on: { ...shows(CONNECTED, {}), listening: DEFAULT_LISTENING },
  "on-each": { ...shows(EACH, {}), listening: DEFAULT_LISTENING },
  "on-read-only": {
    ...shows(CONNECTED, { canEdit: false }),
    listening: DEFAULT_LISTENING,
  },
  listening: {
    ...shows(CONNECTED, {}),
    listening: { ...DEFAULT_LISTENING, open: true },
  },
  "listening-set": {
    ...shows(CONNECTED, { everythingIn: ["Engineering › Alerts"] }),
    listening: SET_LISTENING,
  },
  "listening-long-team": {
    ...shows(CONNECTED, {}),
    listening: LONG_TEAM_LISTENING,
  },
  "listening-who": {
    ...shows(CONNECTED, {}),
    listening: WHO_LISTENING,
  },
  "mentions-only": {
    ...shows(MENTIONS_ONLY_ALL, {}),
    listening: DEFAULT_LISTENING,
  },
  "mentions-only-one": {
    ...shows(MENTIONS_ONLY_ONE, {}),
    listening: DEFAULT_LISTENING,
  },
  soon: shows({ ...CONNECTED, change: "sent" }, {}),
  "long-line": shows(
    { ...CONNECTED, name: "Customer support triage helper" },
    {
      bot: { name: "Customer support triage helper", description: null },
      everythingIn: [`${LONG_TEAM} › Alerts`],
    },
  ),
  "not-in": shows(
    {
      ...CONNECTED,
      teams: [
        team("Engineering", "added", true),
        team("Support", "failed", true),
      ],
    },
    {},
  ),
  removed: shows(
    { ...CONNECTED, teams: [], openUrl: null, removedInTeams: true },
    {},
  ),
  "name-asked": shows({ ...EACH, change: "asked" }, {}),
  "name-differs": shows({ ...CONNECTED, name: "Code reviewer" }, {}),
  "change-teams": { ...shows(CONNECTED, {}), panel: "change" },
  "change-teams-mentions-only": {
    ...shows(MENTIONS_ONLY_ONE, {}),
    panel: "change",
  },
  "change-teams-adding": {
    ...shows(CONNECTED, {
      pending: [
        {
          op: "teams",
          installKey: INSTALL_KEY,
          add: [TEAMS[2].teamId],
          remove: [],
        },
      ],
    }),
    panel: "change",
  },
};

export const TEAMS_PAGE_CHOICES: TeamsAppChoices = {
  ofName: "Priya Shah",
  choices: TEAMS,
};
