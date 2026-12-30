import { describe, expect, it } from "vitest";
import {
  TEAMS_OWN_APPS_USAGE_KEY,
  type TeamsRequest,
} from "@traycer/protocol/environment/connector-teams-app";
import {
  connectorUsageResponseSchema,
  type ConnectorUsageResponse,
} from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type { ConnectorListing } from "../connector-list-model";
import type { ConnectorTone } from "../connector-list-row";
import {
  onlySharedTeams,
  ownAppsListings,
  sharedTeamsBots,
  teamsBots,
  teamsDisconnectReach,
  teamsStanding,
  type TeamsBots,
  type TeamsRowConnection,
} from "../teams-connection-model";

type Connected = Extract<TeamsRowConnection, { state: "connected" }>;
type SignIn = NonNullable<Connected["signIn"]>;
interface Standing {
  readonly tone: ConnectorTone;
  readonly line: string;
  readonly request: {
    readonly request: TeamsRequest;
    readonly approved: boolean;
  } | null;
  readonly signIn: string | null;
}

function request(ask: TeamsRequest["ask"]): TeamsRequest {
  return { ask, link: "https://app.example.test/approve" };
}

function bot(id: string): ConnectorUsageBot {
  return {
    taskId: `task-${id}`,
    botOwnerKey: "owner",
    botChatId: `chat-${id}`,
    title: id,
  };
}

function connected(over: Partial<Connected>): Connected {
  return {
    state: "connected",
    access: "full",
    organization: "Acme",
    fullAsked: null,
    signIn: null,
    ...over,
  };
}

function signIn(
  reason: SignIn["reason"],
  name: string | null,
  asks: boolean,
): SignIn {
  return { reason, name, request: asks ? request("sign_in") : null };
}

function standing(
  tone: Standing["tone"],
  line: string,
  asked: Standing["request"],
  button: string | null,
): Standing {
  return { tone, line, request: asked, signIn: button };
}

function read(bots: TeamsBots["bots"], more: number | null): TeamsBots {
  return { bots, more };
}

const toSend = (
  ask: TeamsRequest["ask"],
  approved: boolean,
): Standing["request"] => ({ request: request(ask), approved });

describe("teamsStanding", () => {
  it.each<
    readonly [
      label: string,
      connection: TeamsRowConnection,
      bots: TeamsBots | null,
      expected: Standing,
    ]
  >([
    [
      "asked for full access",
      { state: "asked", answer: "waiting", request: request("full") },
      null,
      standing(
        "asked",
        "Waiting for a Global admin",
        toSend("full", false),
        null,
      ),
    ],
    [
      "asked to send bots in",
      { state: "asked", answer: "waiting", request: request("submit") },
      null,
      standing("asked", "Waiting for approval", toSend("submit", false), null),
    ],
    [
      "asked, for someone who can't copy the request",
      { state: "asked", answer: "waiting", request: null },
      null,
      standing("asked", "Waiting for approval", null, null),
    ],
    [
      "turned down, for someone who can't copy the request",
      { state: "asked", answer: "refused", request: null },
      null,
      standing("asked", "Request turned down", null, null),
    ],
    [
      "turned down",
      { state: "asked", answer: "refused", request: request("full") },
      null,
      standing("asked", "Request turned down", toSend("full", false), null),
    ],
    [
      "the viewer's sign-in ended",
      { state: "sign_in", ...signIn("ended", null, false) },
      null,
      standing("attention", "Sign-in ended", null, "Sign in again"),
    ],
    [
      "somebody else's sign-in ended",
      { state: "sign_in", ...signIn("ended", "Priya", true) },
      null,
      standing(
        "attention",
        "Priya's sign-in ended",
        toSend("sign_in", false),
        null,
      ),
    ],
    [
      "approved, and the viewer has to sign in",
      { state: "sign_in", ...signIn("approved", null, false) },
      null,
      standing("asked", "Approved", null, "Sign in"),
    ],
    [
      "approved, and somebody else has to sign in",
      { state: "sign_in", ...signIn("approved", "Priya", true) },
      null,
      standing(
        "asked",
        "Approved · Priya still has to sign in",
        toSend("sign_in", true),
        null,
      ),
    ],
    [
      "approved, and somebody else has to sign in without a request to copy",
      { state: "sign_in", ...signIn("approved", "Priya", false) },
      null,
      standing(
        "asked",
        "Approved · Priya still has to sign in",
        null,
        "Sign in",
      ),
    ],
    [
      "approved, and an unnamed admin has to sign in",
      { state: "sign_in", ...signIn("approved", null, true) },
      null,
      standing(
        "asked",
        "Approved · An admin still has to sign in",
        toSend("sign_in", true),
        null,
      ),
    ],
    [
      "connected with bots",
      connected({}),
      read([bot("a")], 0),
      standing("done", "Connected · Acme", null, null),
    ],
    [
      "connected without bots",
      connected({}),
      read([], 0),
      standing("done", "Connected · Acme · No bots yet", null, null),
    ],
    [
      "connected with bots the viewer can't see",
      connected({}),
      read([], 1),
      standing("done", "Connected · Acme", null, null),
    ],
    [
      "connected, and the server doesn't count every bot",
      connected({}),
      read([], null),
      standing("done", "Connected · Acme", null, null),
    ],
    [
      "connected with unread bots",
      connected({}),
      read("unread", null),
      standing("done", "Connected · Acme", null, null),
    ],
    [
      "connected with no organization name",
      connected({ organization: null }),
      null,
      standing("done", "Connected", null, null),
    ],
    [
      "full access asked for",
      connected({
        access: "each",
        fullAsked: { answer: "waiting", request: request("full") },
      }),
      read([], 0),
      standing(
        "done",
        "Connected · Acme · Full access asked for",
        toSend("full", false),
        null,
      ),
    ],
    [
      "full access asked for, without a request to copy",
      connected({
        access: "each",
        fullAsked: { answer: "waiting", request: null },
      }),
      read([], 0),
      standing("done", "Connected · Acme · Full access asked for", null, null),
    ],
    [
      "full access turned down",
      connected({
        access: "each",
        fullAsked: { answer: "refused", request: request("full") },
      }),
      read([], 0),
      standing(
        "done",
        "Connected · Acme · Full access turned down",
        toSend("full", false),
        null,
      ),
    ],
    [
      "full access approved and the viewer's sign-in missing",
      connected({ signIn: signIn("approved", null, false) }),
      read([], 0),
      standing(
        "asked",
        "Connected · Acme · Full access approved",
        null,
        "Sign in",
      ),
    ],
    [
      "full access approved and somebody else's sign-in missing",
      connected({ signIn: signIn("approved", "Priya", true) }),
      read([], 0),
      standing(
        "asked",
        "Connected · Acme · Full access approved · Priya still has to sign in",
        toSend("sign_in", true),
        null,
      ),
    ],
    [
      "connected with an ended sign-in",
      connected({ signIn: signIn("ended", "Priya", true) }),
      read([bot("a")], 0),
      standing(
        "attention",
        "Connected · Acme · Priya's sign-in ended",
        toSend("sign_in", false),
        null,
      ),
    ],
  ])("says how it stands: %s", (_label, connection, bots, expected) => {
    expect(teamsStanding(connection, bots)).toEqual(expected);
  });
});

describe("teamsDisconnectReach", () => {
  const named = ["Reviewer", "Support", "Release notes", "Docs", "Triage"].map(
    bot,
  );
  const full = connected({});
  const less = connected({ access: "each" });
  const ended = connected({ signIn: signIn("ended", null, false) });
  const EVERY_BOT = "Bots in Acme stop working with Teams.";
  const ONE_STOPS =
    "Reviewer stops answering in Teams. Its app stays there until an admin deletes it.";

  it.each<
    readonly [
      label: string,
      connection: TeamsRowConnection | null,
      bots: TeamsBots | null,
      expected: string,
    ]
  >([
    [
      "one bot, full access",
      full,
      read(named.slice(0, 1), 0),
      "Reviewer leaves Teams. Added again, it starts with no teams.",
    ],
    [
      "two bots",
      full,
      read(named.slice(0, 2), 0),
      "Reviewer and Support leave Teams. Added again, they start with no teams.",
    ],
    [
      "three bots",
      full,
      read(named.slice(0, 3), 0),
      "Reviewer, Support and Release notes leave Teams. Added again, they start with no teams.",
    ],
    [
      "four bots",
      full,
      read(named.slice(0, 4), 0),
      "Reviewer, Support, Release notes and 1 more bot leave Teams. Added again, they start with no teams.",
    ],
    [
      "five bots",
      full,
      read(named, 0),
      "Reviewer, Support, Release notes and 2 more bots leave Teams. Added again, they start with no teams.",
    ],
    [
      "five bots, and two that aren't named",
      full,
      read(named, 2),
      "Reviewer, Support, Release notes and 4 more bots leave Teams. Added again, they start with no teams.",
    ],
    [
      "one bot, and one that isn't named",
      less,
      read(named.slice(0, 1), 1),
      "Reviewer and 1 more bot stop answering in Teams. Their apps stay there until an admin deletes them.",
    ],
    [
      "only a bot that isn't named",
      full,
      read([], 1),
      "1 bot leaves Teams. Added again, it starts with no teams.",
    ],
    [
      "bots, where the server doesn't count every one",
      full,
      read(named.slice(0, 2), null),
      `${EVERY_BOT} Among them: Reviewer and Support.`,
    ],
    ["one bot, less access", less, read(named.slice(0, 1), 0), ONE_STOPS],
    [
      "two bots, less access",
      less,
      read(named.slice(0, 2), 0),
      "Reviewer and Support stop answering in Teams. Their apps stay there until an admin deletes them.",
    ],
    ["one bot, sign-in ended", ended, read(named.slice(0, 1), 0), ONE_STOPS],
    [
      "unread bots",
      full,
      read("unread", null),
      "Its bots leave Teams. Added again, they start with no teams.",
    ],
    ["no bots", full, read([], 0), EVERY_BOT],
    [
      "the shared app's bots, while the connection is asked for",
      { state: "asked", answer: "waiting", request: request("full") },
      read(named, null),
      EVERY_BOT,
    ],
    ["another service", null, null, EVERY_BOT],
  ])("says what it costs: %s", (_label, connection, bots, expected) => {
    expect(teamsDisconnectReach(connection, bots, EVERY_BOT)).toBe(expected);
  });
});

type Install = ConnectorUsageResponse["installs"][number];

function counted(
  installKey: string,
  bots: ConnectorUsageBot[],
): Extract<Install, { complete: true }> {
  return {
    provider: "teams",
    installKey,
    complete: true,
    bots,
    total: bots.length,
  };
}

function uncounted(installKey: string): Install {
  return {
    provider: "teams",
    installKey,
    complete: false,
    bots: [],
    total: null,
  };
}

function usage(installs: Install[]): ConnectorUsageResponse {
  return connectorUsageResponseSchema.parse({
    environmentId: "env-a",
    installs,
  });
}

describe("teamsBots", () => {
  it("counts the shared app's bots and the own apps' bots, each once", () => {
    const answer = usage([
      counted("shared", [bot("a"), bot("b")]),
      { ...counted(TEAMS_OWN_APPS_USAGE_KEY, [bot("b"), bot("c")]), more: 2 },
      { ...counted("slack-install", [bot("d")]), provider: "slack" },
    ]);

    expect(teamsBots(answer)).toMatchObject(
      read([bot("a"), bot("b"), bot("c")], 2),
    );
  });

  it("doesn't know of others where the server doesn't count them", () => {
    expect(
      teamsBots(usage([counted(TEAMS_OWN_APPS_USAGE_KEY, [])])),
    ).toMatchObject(read([], null));
  });

  it.each([
    ["there was no answer", undefined],
    ["the own apps have no row", usage([counted("shared", [bot("a")])])],
    [
      "the own apps' row is incomplete",
      usage([uncounted(TEAMS_OWN_APPS_USAGE_KEY)]),
    ],
    [
      "the shared app's row is incomplete",
      usage([
        uncounted("shared"),
        counted(TEAMS_OWN_APPS_USAGE_KEY, [bot("a")]),
      ]),
    ],
  ])("is unread where %s", (_label, answer) => {
    expect(teamsBots(answer)).toEqual(read("unread", null));
  });

  it("is null while they load", () => {
    expect(teamsBots("loading")).toBeNull();
  });
});

describe("sharedTeamsBots", () => {
  it.each([
    [
      "its own bots alone",
      usage([
        counted(TEAMS_OWN_APPS_USAGE_KEY, [bot("a")]),
        counted("shared", [bot("b")]),
      ]),
      read([bot("b")], null),
    ],
    [
      "how many it only counts",
      {
        ...usage([counted("shared", [bot("b")])]),
        unnamedBots: { teams: 3 },
      },
      read([bot("b")], 3),
    ],
    [
      "that they couldn't be read",
      usage([uncounted("shared")]),
      read("unread", null),
    ],
    [
      "nothing where there is no shared app",
      usage([{ ...counted("slack-install", [bot("d")]), provider: "slack" }]),
      null,
    ],
    ["nothing while they load", "loading" as const, null],
  ])("gives %s", (_label, answer, expected) => {
    expect(sharedTeamsBots(answer)).toEqual(expected);
  });
});

function listing(
  key: string,
  standingIs: ConnectorListing["standing"],
): ConnectorListing {
  return {
    key,
    name: key,
    catalogueId: key,
    service: undefined,
    server: undefined,
    folded: undefined,
    model: null,
    standing: standingIs,
    need: null,
    jiraWait: null,
    managed: true,
    blocked: false,
    words: [key],
  };
}

describe("ownAppsListings", () => {
  const slack = listing("slack", "connected");
  const shared = [slack, listing("teams", "connected")];

  it("leaves Teams out while the connection is unread", () => {
    expect(ownAppsListings(shared, "unread")).toEqual([slack]);
  });

  it("changes nothing on a server without own apps", () => {
    expect(ownAppsListings(shared, null)).toBe(shared);
  });

  it("lists Teams once the connection is read", () => {
    expect(ownAppsListings(shared, connected({}))).toBe(shared);
  });
});

describe("onlySharedTeams", () => {
  const notConnected = { state: "not_connected", askName: null } as const;

  it.each([
    [
      "is the shared app alone",
      listing("teams", "connected"),
      notConnected,
      true,
    ],
    ["isn't connected at all", listing("teams", "absent"), notConnected, false],
    [
      "has the new connection",
      listing("teams", "connected"),
      connected({}),
      false,
    ],
    ["is another service", listing("slack", "connected"), notConnected, false],
  ] as const)("knows a row that %s", (_label, row, connection, only) => {
    expect(onlySharedTeams({ connection }, row)).toBe(only);
  });

  it("isn't so on a server without own apps", () => {
    expect(onlySharedTeams(null, listing("teams", "connected"))).toBe(false);
  });
});
