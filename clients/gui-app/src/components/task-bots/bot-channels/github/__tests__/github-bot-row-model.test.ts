import { describe, expect, it } from "vitest";
import type {
  GithubConnectorAccount,
  GithubSignIn,
} from "@traycer/protocol/environment/connector-installs";
import { githubAccount } from "@/components/settings/environment/__tests__/environment-connectors-support";
import {
  githubBotRowView,
  githubStoppedAccounts,
  type GithubBotReach,
  type GithubBotRepository,
  type GithubBotRowView,
  type GithubBotStanding,
} from "@/components/task-bots/bot-channels/github/github-bot-row-model";

const REVIEWER = {
  installKey: "github:acme",
  account: "acme",
  name: "Reviewer",
} as const;

function account(
  overrides: Partial<GithubConnectorAccount>,
): GithubConnectorAccount {
  return githubAccount(1, { accountLogin: "acme", ...overrides });
}

function repository(label: string, connected: boolean): GithubBotRepository {
  return {
    installKey: account({}).installKey ?? "",
    scopeKey: `repo:${label}`,
    label,
    connected,
  };
}

function picked(...repositories: GithubBotRepository[]): GithubBotReach {
  return { kind: "picked", repositories };
}

const SIGN_IN_ENDED: GithubSignIn = {
  status: "ended",
  login: "dana",
  version: "5".repeat(64),
  severalUsers: false,
};

function standing(overrides: Partial<GithubBotStanding>): GithubBotStanding {
  return {
    github: { accounts: [account({})] },
    listed: true,
    environment: "Acme Team",
    botName: "Reviewer",
    names: [REVIEWER],
    reach: { kind: "everywhere" },
    triggers: { on: 0, paused: 0 },
    ...overrides,
  };
}

function plain(text: string) {
  return { kind: "on", status: { tone: "plain", text } } as const;
}

describe("a row of a bot that is on GitHub", () => {
  it.each<{ name: string; over: Partial<GithubBotStanding>; text: string }>([
    { name: "its address", over: {}, text: "@traycerai Reviewer" },
    {
      name: "one name shared by two accounts",
      over: {
        names: [REVIEWER, { ...REVIEWER, installKey: "github:labs" }],
      },
      text: "@traycerai Reviewer",
    },
    {
      name: "a name of its own in each account",
      over: {
        names: [
          REVIEWER,
          { installKey: "github:labs", account: "labs", name: "Reviewer 2" },
        ],
      },
      text: "2 names",
    },
    {
      name: "one ticked repository",
      over: { reach: picked(repository("acme/web", true)) },
      text: "@traycerai Reviewer · only in acme/web",
    },
    {
      name: "two ticked repositories",
      over: {
        reach: picked(
          repository("acme/web", true),
          repository("acme/docs", true),
        ),
      },
      text: "@traycerai Reviewer · only in 2 repositories",
    },
    {
      name: "a choice naming no repository",
      over: { reach: picked() },
      text: "@traycerai Reviewer · only in 0 repositories",
    },
    {
      name: "only some ticked repositories off GitHub",
      over: {
        reach: picked(
          repository("acme/web", true),
          repository("acme/docs", false),
        ),
      },
      text: "@traycerai Reviewer · only in 2 repositories",
    },
    {
      name: "one trigger",
      over: { triggers: { on: 1, paused: 0 } },
      text: "@traycerai Reviewer · 1 trigger",
    },
    {
      name: "triggers",
      over: { triggers: { on: 2, paused: 0 } },
      text: "@traycerai Reviewer · 2 triggers",
    },
    {
      name: "a paused trigger beside a running one",
      over: { triggers: { on: 1, paused: 1 } },
      text: "@traycerai Reviewer · 1 trigger, 1 paused",
    },
    {
      name: "only paused triggers",
      over: { triggers: { on: 0, paused: 2 } },
      text: "@traycerai Reviewer · 2 paused",
    },
    {
      name: "the bot's own name while no account knows one",
      over: {
        names: [],
        reach: picked(repository("acme/web", true)),
        triggers: { on: 2, paused: 0 },
      },
      text: "@traycerai Reviewer · only in acme/web · 2 triggers",
    },
    {
      name: "no triggers while they aren't read",
      over: { triggers: null },
      text: "@traycerai Reviewer",
    },
  ])("says $name", ({ over, text }) => {
    expect(githubBotRowView(standing(over))).toEqual(plain(text));
  });
});

describe("a row whose every ticked repository is off GitHub", () => {
  it.each([
    {
      name: "one",
      repositories: [repository("acme/docs", false)],
      text: "acme/docs isn’t connected",
    },
    {
      name: "several",
      repositories: [
        repository("acme/docs", false),
        repository("acme/api", false),
      ],
      text: "2 repositories aren’t connected",
    },
  ])("says so for $name", ({ repositories, text }) => {
    expect(
      githubBotRowView(standing({ reach: picked(...repositories) })),
    ).toEqual({
      kind: "gone",
      status: { tone: "attention", text },
      manage: {
        linkId: account({}).linkId,
        url: account({}).manageUrl,
      },
    });
  });

  it("has no page to open when the repository's account isn't listed", () => {
    const elsewhere = {
      ...repository("labs/kiosk", false),
      installKey: "github:labs",
    };
    expect(
      githubBotRowView(standing({ reach: picked(elsewhere) })),
    ).toMatchObject({
      kind: "gone",
      manage: null,
    });
  });
});

describe("the only account, stopped", () => {
  it.each<{
    name: string;
    over: Partial<GithubConnectorAccount>;
    signIn?: GithubSignIn;
    text: string;
    button: string | null;
    message: boolean;
  }>([
    {
      name: "suspended on GitHub",
      over: { status: "disconnected", reason: "suspended" },
      text: "acme · Suspended on GitHub",
      button: "Unsuspend on GitHub",
      message: false,
    },
    {
      name: "suspended, as an older server says it",
      over: {
        status: "disconnected",
        statusReason: "github_installation_suspended",
      },
      text: "acme · Suspended on GitHub",
      button: "Unsuspend on GitHub",
      message: false,
    },
    {
      name: "suspended by Traycer",
      over: { status: "disconnected", reason: "suspended_by_traycer" },
      text: "acme · Suspended on GitHub",
      button: null,
      message: false,
    },
    {
      name: "removed on GitHub",
      over: { status: "disconnected", reason: "removed" },
      text: "acme · Removed on GitHub",
      button: "Reconnect",
      message: false,
    },
    {
      name: "a request GitHub turned down",
      over: { status: "disconnected", reason: "declined" },
      text: "acme · Not approved on GitHub",
      button: "Ask again",
      message: false,
    },
    {
      name: "left by the person who connected it",
      over: {
        status: "disconnected",
        reason: "person_left",
        personName: "Sam Lee",
      },
      text: "acme · Sam Lee left Acme Team",
      button: "Reconnect",
      message: false,
    },
    {
      name: "the viewer's own sign-in ended",
      over: { status: "disconnected", reason: "sign_in_ended" },
      signIn: SIGN_IN_ENDED,
      text: "Your GitHub sign-in ended",
      button: "Sign in",
      message: false,
    },
    {
      name: "unlinked by the person who connected it",
      over: { status: "disconnected", reason: "unlinked" },
      text: "acme · Not connected",
      button: "Sign in",
      message: false,
    },
    {
      name: "waiting for an owner",
      over: {
        status: "awaiting_approval",
        statusReason: "github_install_requested",
      },
      text: "Waiting for a GitHub owner",
      button: null,
      message: true,
    },
    {
      name: "approved on GitHub, ready to finish",
      over: {
        status: "awaiting_approval",
        statusReason: "github_install_approved",
      },
      text: "acme · Approved on GitHub",
      button: "Connect",
      message: false,
    },
    {
      name: "approved by an owner, installed and not connected",
      over: {
        status: "awaiting_approval",
        statusReason: "github_install_approved",
        reason: "installed_not_connected",
        viewerCanFinish: true,
      },
      text: "acme · Installed on GitHub, not connected",
      button: "Connect",
      message: false,
    },
    {
      name: "approved on GitHub, waiting for an owner",
      over: {
        status: "awaiting_approval",
        statusReason: "github_install_approved",
        viewerCanFinish: false,
      },
      text: "An owner of acme can finish connecting",
      button: null,
      message: true,
    },
    {
      name: "new permissions to approve",
      over: { status: "connected", reason: "new_permissions" },
      text: "acme · New permissions to approve",
      button: "Review on GitHub",
      message: false,
    },
  ])("says $name", ({ over, signIn, text, button, message }) => {
    const only = account(over);
    const view = githubBotRowView(
      standing({ github: { signIn, accounts: [only] } }),
    );
    expect(view).toMatchObject({
      kind: "stopped",
      status: { tone: "attention", text },
      answers: only.status === "connected",
    });
    if (view.kind !== "stopped") return;
    expect(view.stopped.action?.label ?? null).toBe(button);
    expect(view.stopped.message !== null).toBe(message);
  });
});

describe("accounts beside one that works", () => {
  const working = githubAccount(2, { accountLogin: "acme-labs" });
  const suspended = account({ status: "disconnected", reason: "suspended" });
  const newPermissions = githubAccount(3, {
    accountLogin: "acme-docs",
    reason: "new_permissions",
  });
  const waiting = githubAccount(4, {
    status: "awaiting_approval",
    statusReason: "github_install_requested",
  });
  const approved = githubAccount(5, {
    accountLogin: "acme-approved",
    status: "awaiting_approval",
    statusReason: "github_install_approved",
  });
  const declined = githubAccount(6, {
    accountLogin: "acme-declined",
    status: "disconnected",
    reason: "declined",
  });
  const installed = githubAccount(7, {
    accountLogin: "acme-installed",
    status: "disconnected",
    reason: "installed_not_connected",
  });

  const approvedInstalled = githubAccount(8, {
    accountLogin: "acme-yes",
    status: "awaiting_approval",
    statusReason: "github_install_approved",
    reason: "installed_not_connected",
    viewerCanFinish: true,
  });

  it("keeps the row openable and tells the stopped one first", () => {
    const github = { accounts: [working, newPermissions, suspended] };
    expect(githubBotRowView(standing({ github }))).toMatchObject({
      kind: "stopped",
      status: { text: "acme · Suspended on GitHub" },
      answers: true,
    });
    expect(
      githubStoppedAccounts({ github, environment: "Acme Team" }).map(
        ({ name, line }) => `${name}: ${line}`,
      ),
    ).toEqual([
      "acme: Suspended on GitHub",
      "acme-docs: New permissions to approve",
    ]);
  });

  it.each([
    {
      what: "ready to finish",
      request: approved,
      text: "acme-approved · Approved on GitHub",
    },
    {
      what: "whose app is installed already",
      request: approvedInstalled,
      text: "acme-yes · Installed on GitHub, not connected",
    },
  ])(
    "tells an approved request $what beside a working account",
    ({ request, text }) => {
      expect(
        githubBotRowView(
          standing({ github: { accounts: [working, request] } }),
        ),
      ).toMatchObject({
        kind: "stopped",
        status: { text },
        stopped: { action: { label: "Connect" } },
        answers: true,
      });
    },
  );

  it("tells an approved, installed request before one that waits", () => {
    const github = { accounts: [waiting, approvedInstalled] };
    expect(githubBotRowView(standing({ github }))).toMatchObject({
      status: { text: "acme-yes · Installed on GitHub, not connected" },
    });
  });

  it("says nothing of a request that waits or was declined, or of an account only installed", () => {
    const github = { accounts: [installed, working, waiting, declined] };
    expect(githubBotRowView(standing({ github }))).toEqual(
      plain("@traycerai Reviewer"),
    );
    expect(githubStoppedAccounts({ github, environment: "Acme Team" })).toEqual(
      [],
    );
  });

  it.each([
    {
      name: "a suspended account, sent after",
      accounts: [installed, suspended],
      text: "acme · Suspended on GitHub",
      told: ["acme: Suspended on GitHub"],
    },
    {
      name: "a suspended account, sent before",
      accounts: [suspended, installed],
      text: "acme · Suspended on GitHub",
      told: ["acme: Suspended on GitHub"],
    },
    {
      name: "a request that waits, sent after",
      accounts: [installed, waiting],
      text: "Waiting for a GitHub owner",
      told: [`${waiting.accountLogin}: Waiting for a GitHub owner`],
    },
    {
      name: "a request that waits, sent before",
      accounts: [waiting, installed],
      text: "Waiting for a GitHub owner",
      told: [`${waiting.accountLogin}: Waiting for a GitHub owner`],
    },
  ])(
    "keeps the line for $name, beside an account only installed",
    ({ accounts, text, told }) => {
      const github = { accounts };
      expect(githubBotRowView(standing({ github }))).toMatchObject({
        kind: "stopped",
        status: { text },
        answers: false,
      });
      expect(
        githubStoppedAccounts({ github, environment: "Acme Team" }).map(
          ({ name, line }) => `${name}: ${line}`,
        ),
      ).toEqual(told);
    },
  );
});

describe("a row while Connect hasn't told the accounts", () => {
  it.each<{
    github: "reading" | "failed" | "unknown";
    listed: boolean;
    view: GithubBotRowView;
  }>([
    { github: "reading", listed: true, view: plain("@traycerai Reviewer") },
    { github: "unknown", listed: true, view: plain("@traycerai Reviewer") },
    {
      github: "failed",
      listed: true,
      view: {
        kind: "unread",
        status: { tone: "plain", text: "GitHub didn’t answer" },
      },
    },
    { github: "reading", listed: false, view: { kind: "reading" } },
    {
      github: "failed",
      listed: false,
      view: { kind: "addable", connected: false },
    },
    {
      github: "unknown",
      listed: false,
      view: { kind: "addable", connected: false },
    },
  ])(
    "goes by the bot's settings: $github, listed $listed",
    ({ github, listed, view }) => {
      expect(githubBotRowView(standing({ github, listed }))).toEqual(view);
    },
  );
});

describe("a bot without a row", () => {
  it.each<{ name: string; accounts: readonly GithubConnectorAccount[] }>([
    { name: "there is no account", accounts: [] },
    {
      name: "the only account is installed on GitHub and not connected",
      accounts: [
        account({
          status: "disconnected",
          reason: "installed_not_connected",
        }),
      ],
    },
  ])(
    "is offered GitHub with a connection to make when $name",
    ({ accounts }) => {
      expect(
        githubBotRowView(standing({ github: { accounts }, listed: false })),
      ).toEqual({
        kind: "addable",
        connected: false,
      });
    },
  );

  it.each<{ name: string; github: GithubBotStanding["github"] }>([
    { name: "a working account", github: { accounts: [account({})] } },
    { name: "Connect unread", github: "failed" },
  ])(
    "is offered it without connecting once removed, with $name",
    ({ github }) => {
      expect(
        githubBotRowView(standing({ github, reach: { kind: "removed" } })),
      ).toEqual({
        kind: "addable",
        connected: true,
      });
    },
  );

  it.each<{ name: string; accounts: readonly GithubConnectorAccount[] }>([
    { name: "no account", accounts: [] },
    {
      name: "only a stopped one",
      accounts: [account({ status: "disconnected", reason: "removed" })],
    },
  ])(
    "is offered it with a connection to make once removed, with $name",
    ({ accounts }) => {
      expect(
        githubBotRowView(
          standing({ github: { accounts }, reach: { kind: "removed" } }),
        ),
      ).toEqual({
        kind: "addable",
        connected: false,
      });
    },
  );
});
