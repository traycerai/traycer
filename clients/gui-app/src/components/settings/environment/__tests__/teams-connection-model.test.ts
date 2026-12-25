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
  ownAppsListings,
  teamsBots,
  teamsDisconnectReach,
  teamsStanding,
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
type Bots = readonly ConnectorUsageBot[] | "unread" | null;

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

const toSend = (
  ask: TeamsRequest["ask"],
  approved: boolean,
): Standing["request"] => ({ request: request(ask), approved });

describe("teamsStanding", () => {
  it.each<
    readonly [
      label: string,
      connection: TeamsRowConnection,
      bots: Bots,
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
      [bot("a")],
      standing("done", "Connected · Acme", null, null),
    ],
    [
      "connected without bots",
      connected({}),
      [],
      standing("done", "Connected · Acme · No bots yet", null, null),
    ],
    [
      "connected with unread bots",
      connected({}),
      "unread",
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
      [],
      standing(
        "done",
        "Connected · Acme · Full access asked for",
        toSend("full", false),
        null,
      ),
    ],
    [
      "full access turned down",
      connected({
        access: "each",
        fullAsked: { answer: "refused", request: request("full") },
      }),
      [],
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
      [],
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
      [],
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
      [bot("a")],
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
  const ONE_STOPS =
    "Reviewer stops answering in Teams. Its app stays there until an admin deletes it.";

  it.each<
    readonly [
      label: string,
      connection: Connected,
      bots: Bots,
      expected: string | null,
    ]
  >([
    [
      "one bot, full access",
      full,
      named.slice(0, 1),
      "Reviewer leaves Teams. Added again, it starts with no teams.",
    ],
    [
      "two bots",
      full,
      named.slice(0, 2),
      "Reviewer and Support leave Teams. Added again, they start with no teams.",
    ],
    [
      "three bots",
      full,
      named.slice(0, 3),
      "Reviewer, Support and Release notes leave Teams. Added again, they start with no teams.",
    ],
    [
      "four bots",
      full,
      named.slice(0, 4),
      "Reviewer, Support, Release notes and 1 more bot leave Teams. Added again, they start with no teams.",
    ],
    [
      "five bots",
      full,
      named,
      "Reviewer, Support, Release notes and 2 more bots leave Teams. Added again, they start with no teams.",
    ],
    ["one bot, less access", less, named.slice(0, 1), ONE_STOPS],
    [
      "two bots, less access",
      less,
      named.slice(0, 2),
      "Reviewer and Support stop answering in Teams. Their apps stay there until an admin deletes them.",
    ],
    ["one bot, sign-in ended", ended, named.slice(0, 1), ONE_STOPS],
    [
      "unread bots",
      full,
      "unread",
      "Its bots leave Teams. Added again, they start with no teams.",
    ],
    ["no bots", full, [], null],
  ])("says what it costs: %s", (_label, connection, bots, expected) => {
    expect(teamsDisconnectReach(connection, bots)).toBe(expected);
  });
});

type Install = ConnectorUsageResponse["installs"][number];

function counted(installKey: string, bots: ConnectorUsageBot[]): Install {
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
    const read = usage([
      counted("shared", [bot("a"), bot("b")]),
      counted(TEAMS_OWN_APPS_USAGE_KEY, [bot("b"), bot("c")]),
      { ...counted("slack-install", [bot("d")]), provider: "slack" },
    ]);

    expect(teamsBots(read)).toEqual([bot("a"), bot("b"), bot("c")]);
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
  ])("is unread where %s", (_label, read) => {
    expect(teamsBots(read)).toBe("unread");
  });

  it("is null while they load", () => {
    expect(teamsBots("loading")).toBeNull();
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
    managed: true,
    blocked: false,
    words: [key],
  };
}

describe("ownAppsListings", () => {
  const slack = listing("slack", "connected");
  const shared = [slack, listing("teams", "connected")];
  const absent = [slack, listing("teams", "absent")];
  const notConnected = { state: "not_connected", askName: null } as const;

  it("leaves Teams out while the connection is unread", () => {
    expect(ownAppsListings(shared, "unread")).toEqual([slack]);
  });

  it("changes nothing on a server without own apps", () => {
    expect(ownAppsListings(shared, null)).toBe(shared);
  });

  it("calls the shared app unfinished where the new connection is missing", () => {
    expect(ownAppsListings(shared, notConnected)).toEqual([
      slack,
      { ...listing("teams", "connected"), standing: "unfinished" },
    ]);
  });

  it.each([
    ["the shared app is not connected either", absent, notConnected],
    ["the new connection is there", shared, connected({})],
  ])("leaves the row as it is where %s", (_label, listings, connection) => {
    expect(ownAppsListings(listings, connection)).toEqual(listings);
  });
});
