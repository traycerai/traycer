import { describe, expect, it } from "vitest";
import {
  INSTALL_KEY,
  TEAMS_PAGE_CHOICES,
  TEAMS_PAGE_STATES,
  type TeamsPageState,
} from "@/__tests__/browser/bot-teams-app-states";
import {
  teamsAppInTeams,
  teamsRow,
  type OwnTeamsAppState,
  type TeamsRow,
  type TeamsRowInput,
  type TeamsRowStep,
} from "@/components/task-bots/bot-channels/teams-row";

const BOT = { name: "Reviewer", description: null };

/** The row of a page state, for an owner who pressed Teams on this bot. */
function rowOf(
  { app, input }: TeamsPageState,
  over: Partial<TeamsRowInput>,
): TeamsRow | null {
  return teamsRow({
    app,
    bot: BOT,
    environment: "Acme",
    canEdit: true,
    removalsOnly: false,
    adding: true,
    answered: false,
    pending: [],
    failed: null,
    refusalSeen: false,
    noTeams: null,
    everythingIn: [],
    ...input,
    ...over,
  });
}

interface Drawn {
  readonly line: string;
  readonly tone: TeamsRow["tone"];
  readonly button: readonly [string, "primary" | "other", TeamsRowStep] | null;
  readonly wayOut: readonly ["Cancel" | "Dismiss", TeamsRowStep] | null;
  readonly request: boolean;
}

function drawn(row: TeamsRow | null): Drawn {
  if (row === null) throw new Error("no row");
  const { action, end } = row;
  return {
    line: `${row.line}${row.detail ?? ""}`,
    tone: row.tone,
    button:
      action === null
        ? null
        : [action.label, action.primary ? "primary" : "other", action.step],
    wayOut: end === null ? null : [end.label, end.step],
    request: row.request !== null,
  };
}

const LEAVE: TeamsRowStep = { kind: "leave" };
const CANCEL_REQUEST: TeamsRowStep = { kind: "cancel-connection" };
const DISCONNECT: TeamsRowStep = {
  kind: "write",
  write: { op: "disconnect", installKey: INSTALL_KEY, cancelSetup: false },
};
const CANCEL_SETUP: TeamsRowStep = {
  kind: "write",
  write: { op: "disconnect", installKey: INSTALL_KEY, cancelSetup: true },
};
const SIGN_IN: TeamsRowStep = { kind: "trip", approval: "sign_in" };
const PICK: TeamsRowStep = { kind: "pick" };

const QUIET: Pick<Drawn, "button" | "wayOut" | "request"> = {
  button: null,
  wayOut: null,
  request: false,
};

const ROWS: ReadonlyArray<readonly [string, Drawn]> = [
  [
    "admin",
    {
      line: "Waiting for a Global admin",
      tone: "asked",
      button: [
        "Ask for less access",
        "other",
        { kind: "trip", approval: "submit" },
      ],
      wayOut: ["Cancel", CANCEL_REQUEST],
      request: true,
    },
  ],
  [
    "declined",
    {
      line: "Request turned down",
      tone: "failed",
      button: [
        "Ask for less access",
        "primary",
        { kind: "trip", approval: "submit" },
      ],
      wayOut: ["Dismiss", CANCEL_REQUEST],
      request: true,
    },
  ],
  [
    "asked-submit",
    {
      ...QUIET,
      line: "Waiting for approval",
      tone: "asked",
      wayOut: ["Cancel", CANCEL_REQUEST],
      request: true,
    },
  ],
  [
    "approved-other",
    {
      ...QUIET,
      line: "Approved · Sam Lee still has to sign in",
      tone: "asked",
      wayOut: ["Cancel", CANCEL_REQUEST],
      request: true,
    },
  ],
  [
    "approved",
    {
      line: "Approved",
      tone: "done",
      button: ["Sign in to choose teams", "primary", SIGN_IN],
      wayOut: ["Cancel", CANCEL_REQUEST],
      request: false,
    },
  ],
  [
    "ended-other",
    {
      ...QUIET,
      line: "Sam Lee's sign-in ended.",
      tone: "failed",
      wayOut: ["Dismiss", LEAVE],
      request: true,
    },
  ],
  [
    "ended",
    {
      line: "Priya Shah's sign-in ended.",
      tone: "failed",
      button: ["Sign in again", "primary", SIGN_IN],
      wayOut: ["Dismiss", LEAVE],
      request: false,
    },
  ],
  [
    "no-teams",
    {
      line: "priya@acme.com isn't in any team.",
      tone: "failed",
      button: ["Use another account", "primary", SIGN_IN],
      wayOut: ["Dismiss", LEAVE],
      request: false,
    },
  ],
  [
    "custom-apps-off",
    {
      ...QUIET,
      line: "Acme blocks custom apps in Teams.",
      tone: "failed",
      wayOut: ["Dismiss", LEAVE],
      request: true,
    },
  ],
  [
    "cannot-add",
    {
      ...QUIET,
      line: "Sam Lee can't add apps to Teams.",
      tone: "failed",
      wayOut: ["Dismiss", LEAVE],
      request: true,
    },
  ],
  [
    "long-name",
    {
      line: "Teams allows 30 letters.",
      tone: "failed",
      button: ["Rename", "primary", { kind: "rename" }],
      wayOut: ["Dismiss", LEAVE],
      request: false,
    },
  ],
  [
    "write-failed",
    {
      line: "Couldn't connect.",
      tone: "failed",
      button: [
        "Try again",
        "primary",
        {
          kind: "write",
          write: { op: "teams", installKey: null, add: [], remove: [] },
        },
      ],
      wayOut: ["Dismiss", LEAVE],
      request: false,
    },
  ],
  [
    "teammate",
    {
      ...QUIET,
      line: "Priya Shah can connect Teams",
      tone: "plain",
      wayOut: ["Dismiss", LEAVE],
      request: true,
    },
  ],
  [
    "pick",
    {
      line: "Not in a team yet",
      tone: "asked",
      button: ["Choose teams", "other", PICK],
      wayOut: ["Cancel", LEAVE],
      request: false,
    },
  ],
  [
    "adding",
    {
      ...QUIET,
      line: "Adding @Reviewer",
      tone: "waiting",
      wayOut: ["Cancel", CANCEL_SETUP],
    },
  ],
  [
    "submitted",
    {
      ...QUIET,
      line: "Waiting for a Teams admin",
      tone: "asked",
      wayOut: ["Cancel", CANCEL_SETUP],
      request: true,
    },
  ],
  [
    "submitted-refused",
    {
      line: "A Teams admin turned this down.",
      tone: "failed",
      button: [
        "Send again",
        "primary",
        { kind: "write", write: { op: "submit" } },
      ],
      wayOut: ["Dismiss", DISCONNECT],
      request: false,
    },
  ],
  [
    "each-approved",
    {
      line: "Approved · Teams can take hours to show it",
      tone: "asked",
      button: [
        "Add to a team",
        "other",
        { kind: "open", url: "https://teams.microsoft.com/l/app/a" },
      ],
      wayOut: null,
      request: true,
    },
  ],
  ["on", { ...QUIET, line: "@Reviewer", tone: "plain" }],
  ["on-each", { ...QUIET, line: "@Reviewer", tone: "plain" }],
  [
    "soon",
    {
      ...QUIET,
      line: "@Reviewer · Teams can take hours to show it",
      tone: "plain",
    },
  ],
  [
    "not-in",
    {
      line: "@Reviewer can't answer in Support yet",
      tone: "attention",
      button: [
        "Try again",
        "primary",
        {
          kind: "write",
          write: {
            op: "teams",
            installKey: INSTALL_KEY,
            add: [TEAMS_PAGE_CHOICES.choices[3].teamId],
            remove: [],
          },
        },
      ],
      wayOut: null,
      request: false,
    },
  ],
  [
    "removed",
    {
      line: "Removed in Teams · comes back with no teams",
      tone: "plain",
      button: ["Add again", "primary", PICK],
      wayOut: ["Dismiss", DISCONNECT],
      request: false,
    },
  ],
  [
    "name-asked",
    {
      ...QUIET,
      line: "@Reviewer · new name waits for a Teams admin",
      tone: "plain",
      request: true,
    },
  ],
  [
    "name-differs",
    { ...QUIET, line: "Teams still shows @Code reviewer", tone: "plain" },
  ],
];

describe("a bot's Teams row", () => {
  it.each(ROWS)("draws %s", (name, expected) => {
    expect(drawn(rowOf(TEAMS_PAGE_STATES[name], {}))).toEqual(expected);
  });

  it("only shows Cancelling for Cancel that disconnects the bot", () => {
    const pending = [CANCEL_SETUP.write];
    const { app } = TEAMS_PAGE_STATES.on;
    if (app.state !== "connected") throw new Error("not connected");
    const expected = { ...QUIET, line: "Cancelling…", tone: "waiting" };
    for (const name of [
      "adding",
      "first-add",
      "submitted",
      "submitted-refused",
      "on",
    ])
      expect(drawn(rowOf(TEAMS_PAGE_STATES[name], { pending }))).toEqual(
        expected,
      );
    expect(
      drawn(
        rowOf(TEAMS_PAGE_STATES.on, {
          app: { ...app, teams: [], openUrl: null },
          pending,
        }),
      ),
    ).toEqual(expected);
    for (const name of ["submitted-refused", "removed", "on", "admin"])
      expect(
        rowOf(TEAMS_PAGE_STATES[name], { pending: [DISCONNECT.write] }),
      ).toEqual(rowOf(TEAMS_PAGE_STATES[name], {}));
  });

  it("asks for the teams of a connected bot that is in none, also while only a removal is pending", () => {
    const { app } = TEAMS_PAGE_STATES.on;
    if (app.state !== "connected") throw new Error("not connected");
    const inNone = { ...app, teams: [], openUrl: null };
    const [{ teamId }] = TEAMS_PAGE_CHOICES.choices;
    const expected = {
      line: "Not in a team yet",
      tone: "asked",
      button: ["Choose teams", "other", PICK],
      wayOut: ["Cancel", CANCEL_SETUP],
      request: false,
    };

    expect(drawn(rowOf(TEAMS_PAGE_STATES.on, { app: inNone }))).toEqual(
      expected,
    );
    expect(
      drawn(
        rowOf(TEAMS_PAGE_STATES.on, {
          app: inNone,
          pending: [
            { op: "teams", installKey: INSTALL_KEY, add: [], remove: [teamId] },
          ],
        }),
      ),
    ).toEqual(expected);
    expect(
      drawn(
        rowOf(TEAMS_PAGE_STATES.on, {
          app: inNone,
          pending: [
            { op: "teams", installKey: INSTALL_KEY, add: [teamId], remove: [] },
          ],
        }),
      ),
    ).toEqual({
      ...QUIET,
      line: "Adding @Reviewer",
      tone: "waiting",
      wayOut: ["Cancel", CANCEL_SETUP],
    });
  });

  it.each([
    { who: "an editor", canEdit: true, then: "I can add Reviewer" },
    { who: "a viewer", canEdit: false, then: "Reviewer can be added" },
  ])(
    "writes $who's request to connect Teams in their own words",
    ({ canEdit, then }) => {
      const row = rowOf(TEAMS_PAGE_STATES.teammate, { canEdit });

      expect(row?.request).toBe(
        `Please connect Teams to Acme in Traycer, so that ${then}: Settings, Connectors, Teams.`,
      );
    },
  );

  it("counts a name's UTF-16 code units, an emoji as two, against Teams' 30", () => {
    const thirty = `🤖${"a".repeat(28)}`;
    const rowFor = (name: string) =>
      rowOf(TEAMS_PAGE_STATES.pick, { bot: { name, description: null } });

    expect(rowFor(thirty)?.line).toBe("Not in a team yet");
    expect(drawn(rowFor(`${thirty}a`))).toMatchObject({
      line: "Teams allows 30 letters.",
      button: ["Rename", "primary", { kind: "rename" }],
    });
  });

  it.each([
    { name: "not-in", request: false },
    { name: "submitted", request: true },
  ])(
    "gives a person who can't edit no step and no way out on $name",
    ({ name, request }) => {
      const row = rowOf(TEAMS_PAGE_STATES[name], { canEdit: false });

      expect(drawn(row)).toMatchObject({ ...QUIET, request });
    },
  );

  it("says an approved sign-in adds the bot when each team is approved", () => {
    const { app } = TEAMS_PAGE_STATES.approved;
    if (app.state !== "sign_in") throw new Error("not a sign-in");

    const row = rowOf(TEAMS_PAGE_STATES.approved, {
      app: { ...app, access: "each" },
    });

    expect(drawn(row).button).toEqual([
      "Sign in to add @Reviewer",
      "primary",
      SIGN_IN,
    ]);
  });

  it.each([
    ["asked", "waiting", "Waiting for approval", "asked"],
    ["asked", "refused", "Request turned down", "failed"],
    ["submitted", "waiting", "Waiting for a Teams admin", "asked"],
    ["submitted", "refused", "A Teams admin turned this down.", "failed"],
  ] as const)(
    "has only the line of an %s %s request the reader can't write",
    (state, answer, line, tone) => {
      const page =
        state === "asked"
          ? TEAMS_PAGE_STATES.admin
          : TEAMS_PAGE_STATES.submitted;
      if (page.app.state !== state) throw new Error(`not ${state}`);

      const row = rowOf(page, {
        app: { ...page.app, answer, request: null },
      });

      expect(drawn(row)).toEqual({ ...QUIET, line, tone });
    },
  );

  it("leaves a bot whose computer is gone only its way out", () => {
    const row = rowOf(TEAMS_PAGE_STATES.submitted, { removalsOnly: true });

    expect(drawn(row)).toMatchObject({
      ...QUIET,
      wayOut: ["Cancel", CANCEL_SETUP],
    });
  });

  it.each(["teammate", "pick", "admin"])(
    "has no %s row while nobody is adding the bot",
    (name) => {
      expect(rowOf(TEAMS_PAGE_STATES[name], { adding: false })).toBeNull();
    },
  );

  it("offers a bot an administrator approved to add, and doesn't say it is being added", () => {
    const app: OwnTeamsAppState = {
      state: "none",
      access: "each",
      refusal: null,
      refusalName: null,
      request: null,
    };

    expect(
      drawn(
        rowOf(
          { ...TEAMS_PAGE_STATES.pick, app },
          { adding: false, answered: true },
        ),
      ),
    ).toEqual({
      line: "Approved",
      tone: "done",
      button: [
        "Add to Teams",
        "primary",
        { kind: "write", write: { op: "submit" } },
      ],
      // Nobody is adding the bot here, so ✕ would have nothing to stop.
      wayOut: null,
      request: false,
    });
  });

  it("tells whether the bot's Teams app is in Teams", () => {
    const { app } = TEAMS_PAGE_STATES.on;
    if (app.state !== "connected") throw new Error("not connected");
    const [engineering, marketing] = app.teams;
    const [{ teamId }] = TEAMS_PAGE_CHOICES.choices;
    const addingWrite = {
      op: "teams" as const,
      installKey: INSTALL_KEY,
      add: [teamId],
      remove: [],
    };
    const removingWrite = {
      op: "teams" as const,
      installKey: INSTALL_KEY,
      add: [],
      remove: [teamId],
    };

    expect(teamsAppInTeams(undefined, [])).toBeNull();
    for (const nonConnected of [
      { state: "unavailable" as const },
      { state: "not_connected" as const, askName: null },
      TEAMS_PAGE_STATES.admin.app,
      TEAMS_PAGE_STATES.approved.app,
      TEAMS_PAGE_STATES.pick.app,
      TEAMS_PAGE_STATES.adding.app,
      TEAMS_PAGE_STATES.submitted.app,
    ]) {
      expect(teamsAppInTeams(nonConnected, [])).toBe(false);
    }

    expect(teamsAppInTeams({ ...app, access: "full", teams: [] }, [])).toBe(
      false,
    );
    expect(teamsAppInTeams({ ...app, access: "each", teams: [] }, [])).toBe(
      true,
    );
    expect(
      teamsAppInTeams({ ...app, access: "each", teams: [] }, [removingWrite]),
    ).toBe(true);
    expect(
      teamsAppInTeams(
        { ...app, access: "each", teams: [], removedInTeams: true },
        [],
      ),
    ).toBe(false);
    expect(
      teamsAppInTeams({ ...app, access: "each", teams: [] }, [addingWrite]),
    ).toBe(false);

    expect(
      teamsAppInTeams(
        {
          ...app,
          teams: app.teams.map((team) => ({ ...team, state: "adding" })),
        },
        [],
      ),
    ).toBe(false);
    expect(teamsAppInTeams(TEAMS_PAGE_STATES["mentions-only"].app, [])).toBe(
      true,
    );
    expect(
      teamsAppInTeams(
        {
          ...app,
          teams: [
            { ...engineering, state: "adding" },
            { ...marketing, state: "added", hearsAll: false },
          ],
        },
        [],
      ),
    ).toBe(true);
  });

  describe("connected status line", () => {
    const on = TEAMS_PAGE_STATES.on.app;
    if (on.state !== "connected") throw new Error("not connected");
    const [engineering, marketing, sales] = TEAMS_PAGE_CHOICES.choices;

    it.each([
      { reached: false, line: "@Reviewer · Teams can take hours to show it" },
      { reached: true, line: "@Reviewer · mentions only" },
    ])(
      "keeps the pending team visible with reached=$reached",
      ({ reached, line }) => {
        const page = TEAMS_PAGE_STATES["partial-add"];
        if (page.app.state !== "connected") throw new Error("not connected");
        const row = rowOf(page, { app: { ...page.app, reached } });
        expect(drawn(row).line).toBe(line);
        expect(row?.note).toBe("Still adding @Reviewer to Marketing.");
      },
    );

    it.each<readonly [string, OwnTeamsAppState, readonly string[], string]>([
      [
        "an added team before the bot's first message",
        { ...on, reached: false },
        ["Engineering › Alerts"],
        "@Reviewer · Teams can take hours to show it",
      ],
      [
        "one channel at everything",
        on,
        ["Engineering › Alerts"],
        "@Reviewer · everything in Engineering › Alerts",
      ],
      [
        "several channels at everything",
        on,
        ["Engineering › Alerts", "Marketing › Launches"],
        "@Reviewer · everything in 2 channels",
      ],
      [
        "all active teams mentions only",
        TEAMS_PAGE_STATES["mentions-only"].app,
        [],
        "@Reviewer · mentions only",
      ],
      [
        "one of two active teams mentions only",
        TEAMS_PAGE_STATES["mentions-only-one"].app,
        [],
        "@Reviewer · mentions only in Marketing",
      ],
      [
        "two of three active teams mentions only",
        {
          ...on,
          teams: [
            { ...engineering, state: "added" as const, hearsAll: true },
            { ...marketing, state: "added" as const, hearsAll: false },
            { ...sales, state: "added" as const, hearsAll: false },
          ],
        },
        [],
        "@Reviewer · mentions only in 2 teams",
      ],
      [
        "everything in a channel and partial mentions only",
        TEAMS_PAGE_STATES["mentions-only-one"].app,
        ["Engineering › Alerts"],
        "@Reviewer · everything in Engineering › Alerts · mentions only in Marketing",
      ],
      [
        "everything in a channel while every team hears mentions only",
        TEAMS_PAGE_STATES["mentions-only"].app,
        ["Engineering › Alerts"],
        "@Reviewer · mentions only",
      ],
      [
        "an adding team with hearsAll false beside an added team that hears all",
        {
          ...on,
          teams: [
            { ...engineering, state: "added" as const, hearsAll: true },
            { ...marketing, state: "adding" as const, hearsAll: false },
          ],
        },
        [],
        "@Reviewer",
      ],
    ])("draws %s", (_case, app, everythingIn, line) => {
      const row = rowOf(TEAMS_PAGE_STATES.on, { app, everythingIn });

      expect(drawn(row)).toEqual({ ...QUIET, line, tone: "plain" });
      expect(row?.inTeams).toEqual(app);
    });
  });
});
