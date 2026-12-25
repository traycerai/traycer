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

function team(name: string, state: TeamState): ConnectedTeamsApp["teams"][0] {
  const found = TEAMS.find((item) => item.name === name);
  if (found === undefined) throw new Error(`no team ${name}`);
  return { ...found, state, hearsAll: true };
}

const CONNECTED: ConnectedTeamsApp = {
  state: "connected",
  installKey: INSTALL_KEY,
  access: "full",
  name: "Reviewer",
  teams: [team("Engineering", "added"), team("Marketing", "added")],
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
  key: "teams",
  name: "Teams",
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
  asksForEvents: false,
  teamsApproval: "full",
};

export interface TeamsPageState {
  readonly app: OwnTeamsAppState;
  readonly input: Partial<Omit<TeamsRowInput, "app">>;
  readonly trip: ReturnView | null;
  readonly panel: TeamsPanelKind | null;
}

function shows(
  app: OwnTeamsAppState,
  input: TeamsPageState["input"],
): TeamsPageState {
  return { app, input, trip: null, panel: null };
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
  on: shows(CONNECTED, {}),
  "on-each": shows(EACH, {}),
  "on-read-only": shows(CONNECTED, { canEdit: false }),
  soon: shows({ ...CONNECTED, reached: false }, {}),
  "not-in": shows(
    {
      ...CONNECTED,
      teams: [team("Engineering", "added"), team("Support", "failed")],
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
