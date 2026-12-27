import { describe, expect, it } from "vitest";
import {
  CONNECTOR_LIST_COPY,
  CONNECTOR_LIST_SERVICES,
  peopleToAsk,
  connectorAddress,
  connectorComputersOff,
  connectorFailureLine,
  connectorTileParts,
  gitlabAccountsStay,
  connectRequestMessage,
  jiraSiteName,
  sentryAdminMessage,
  shownCommandLine,
  type ConnectorFailure,
  type ConnectorFailureLine,
} from "../connector-list";
import {
  HEX_ID,
  KEY,
  PASSWORD,
  TOKEN,
  UUID,
} from "./custom-connector-fixtures";

type Connector = Parameters<typeof connectorFailureLine>[1];

const SLACK: Connector = {
  catalogueId: "slack",
  name: "Slack",
  environment: "Acme",
  connectorsUrl: "https://traycer.example/team/acme/connectors",
};
const LINEAR: Connector = { ...SLACK, catalogueId: "linear", name: "Linear" };
const JIRA: Connector = {
  ...SLACK,
  catalogueId: "atlassian",
  name: "Atlassian (Jira, Confluence)",
};
const SENTRY: Connector = { ...SLACK, catalogueId: "sentry", name: "Sentry" };
const TEAMS: Connector = {
  ...SLACK,
  catalogueId: "teams",
  name: "Teams",
};
const DISCORD: Connector = {
  ...SLACK,
  catalogueId: "discord",
  name: "Discord",
};
const GITHUB: Connector = { ...SLACK, catalogueId: "github", name: "GitHub" };
/** A server somebody added, in an environment whose name isn't known. */
const CUSTOM: Connector = {
  catalogueId: null,
  name: "wiki",
  environment: null,
  connectorsUrl: null,
};

const SENTRY_URL = "https://sentry.io/settings/acme/approve/";

const retriable = (line: string): ConnectorFailureLine => ({
  line,
  waitsForSomeone: false,
  retry: true,
  message: null,
  note: null,
  site: null,
});
const final = (line: string): ConnectorFailureLine => ({
  ...retriable(line),
  retry: false,
});

function failure(
  code: string,
  extra: Partial<ConnectorFailure>,
): ConnectorFailure {
  return { code, reason: null, approvalUrl: null, ...extra };
}

const APPROVAL_URL = "https://login.microsoftonline.com/common/adminconsent";
const adminNeeded = (message: string): ConnectorFailureLine => ({
  ...retriable("A Microsoft 365 admin has to approve it"),
  waitsForSomeone: true,
  message,
});
const UNKNOWN = "Something went wrong in Traycer";

const CASES: ReadonlyArray<
  readonly [ConnectorFailure, Connector, ConnectorFailureLine]
> = [
  [
    failure("connector_access_denied", {}),
    JIRA,
    retriable("You cancelled in Jira"),
  ],
  [
    failure("connector_access_denied", {}),
    GITHUB,
    retriable("Cancelled on GitHub"),
  ],
  [
    failure("connector_state_expired", {}),
    SLACK,
    retriable("Slack request expired"),
  ],
  [
    failure("connector_provider_refused", {}),
    SLACK,
    retriable("Slack refused the connection"),
  ],
  [
    failure("connector_provider_refused", { reason: "service_permission" }),
    LINEAR,
    {
      ...retriable("Your Linear role can't add apps"),
      message:
        "Can you let me add the Traycer app in our Linear workspace, or connect it from Traycer yourself?",
    },
  ],
  [
    failure("connector_provider_refused", { reason: "service_permission" }),
    CUSTOM,
    {
      ...retriable("Your wiki role can't add apps"),
      message:
        "Can you let me add the Traycer app in our wiki account, or connect it from Traycer yourself?",
    },
  ],
  [
    failure("connector_scope_conflict", {}),
    SENTRY,
    retriable("Sentry didn't give every permission Traycer asked for"),
  ],
  [
    failure("connector_account_taken", {}),
    SLACK,
    retriable("This Slack workspace is connected in another environment"),
  ],
  [
    failure("connector_account_taken", {}),
    SENTRY,
    retriable("This Sentry organization is connected in another environment"),
  ],
  [
    failure("connector_account_taken", {}),
    TEAMS,
    retriable("This Teams organization is connected in another environment"),
  ],
  [
    failure("connector_account_taken", {}),
    JIRA,
    retriable("This Jira site is connected in another environment"),
  ],
  [
    failure("connector_account_taken", {}),
    DISCORD,
    retriable("This Discord server is connected in another environment"),
  ],
  [
    failure("connector_identity_taken", {}),
    SLACK,
    retriable("This Slack account is linked to another Traycer account"),
  ],
  [
    failure("connector_account_mismatch", {}),
    SLACK,
    retriable("Choose the workspace that is already connected"),
  ],
  [
    failure("connector_account_mismatch", {}),
    TEAMS,
    retriable("Sign in with the organization that's connected"),
  ],
  [
    failure("connector_link_unavailable", {}),
    SLACK,
    retriable("Couldn't connect Slack."),
  ],
  [
    failure("jira_no_site", {}),
    JIRA,
    retriable("Your Jira account has no site you can connect"),
  ],
  [
    failure("jira_site_unavailable", {}),
    JIRA,
    retriable("Couldn't connect Jira."),
  ],
  [
    failure("connector_install_changed", {}),
    SLACK,
    retriable("Couldn't connect Slack."),
  ],
  [
    failure("connector_install_changed", {}),
    SENTRY,
    retriable("Couldn't connect Sentry."),
  ],
  [
    failure("revision_conflict", {}),
    CUSTOM,
    retriable("Couldn't connect wiki."),
  ],
  [
    failure("teams_admin_consent_required", { approvalUrl: APPROVAL_URL }),
    TEAMS,
    adminNeeded(`Can you approve Traycer for Microsoft Teams? ${APPROVAL_URL}`),
  ],
  [
    failure("teams_admin_consent_required", {}),
    TEAMS,
    adminNeeded("Can you approve Traycer for Microsoft Teams?"),
  ],
  [
    failure("teams_admin_consent_invalid", {}),
    TEAMS,
    retriable("Sign in with the organization that owns the team"),
  ],
  [
    failure("connector_consent_changed", { reason: "team_tenant" }),
    TEAMS,
    retriable("Sign in with the organization that owns the team"),
  ],
  ...["delegated_grant", "client_not_in_directory", "graph_access"].map(
    (reason) =>
      [
        failure("connector_consent_changed", { reason }),
        TEAMS,
        adminNeeded("Can you approve Traycer for Microsoft Teams?"),
      ] as const,
  ),
  [failure("connector_consent_changed", {}), TEAMS, retriable(UNKNOWN)],
  [
    failure("connector_consent_changed", { reason: "something_new" }),
    TEAMS,
    retriable(UNKNOWN),
  ],
  [
    failure("github_identity_mismatch", { linkedLogin: "octocat" }),
    GITHUB,
    retriable("Sign in to GitHub as octocat"),
  ],
  [
    failure("github_identity_mismatch", {}),
    GITHUB,
    retriable("Different GitHub user"),
  ],
  [
    failure("github_owner_required", { accountLogin: "acme" }),
    GITHUB,
    {
      ...retriable("Only an owner of acme can connect it"),
      message: "Can you connect acme on GitHub from Traycer?",
    },
  ],
  [
    failure("github_owner_required", {}),
    GITHUB,
    {
      ...retriable("Only an owner can connect it"),
      message:
        "Can you let me add the Traycer app in our GitHub account, or connect it from Traycer yourself?",
    },
  ],
  [
    failure("github_linked_not_owner", {
      accountLogin: "acme",
      linkedLogin: "octocat",
    }),
    GITHUB,
    retriable(
      "Your linked GitHub account, @octocat, doesn't own acme. An owner can reconnect it, or you can change your linked account in Account settings.",
    ),
  ],
  [
    failure("github_linked_other_account", { accountLogin: "acme" }),
    GITHUB,
    retriable(
      "Your linked GitHub account isn't @acme. @acme can reconnect it, or you can change your linked account in Account settings.",
    ),
  ],
  [
    failure("github_linked_no_access", { accountLogin: "acme" }),
    GITHUB,
    retriable(
      "Your linked GitHub account has no access to acme. Get access on GitHub, or change your linked account in Account settings.",
    ),
  ],
  [
    failure("github_no_access", { accountLogin: "acme" }),
    GITHUB,
    retriable(
      "This GitHub account has no access to acme. Get access on GitHub, then press Reconnect again.",
    ),
  ],
  [
    failure("github_no_access", {
      accountLogin: "acme",
      signedInLogin: "octocat",
    }),
    GITHUB,
    retriable(
      "@octocat has no access to acme. Get access on GitHub, then press Reconnect again.",
    ),
  ],
  // Without the account's login there is no sentence about it to give.
  [failure("github_no_access", {}), GITHUB, retriable(UNKNOWN)],
  [
    failure("connector_callback_forbidden", {}),
    SLACK,
    retriable("Different Traycer account"),
  ],
  [failure("unauthorized", {}), SLACK, final("Sign in to Traycer")],
  ...[
    "connector_authority_changed",
    "environment_action_forbidden",
    "environment_not_found",
    "forbidden",
  ].flatMap((code) => [
    [
      failure(code, {}),
      SLACK,
      {
        ...final("You can't change connectors in Acme"),
        message: "Can you connect Slack to Acme in Traycer?",
      },
    ] as const,
    [
      failure(code, {}),
      CUSTOM,
      {
        ...final("You can't change connectors here"),
        message: "Can you connect wiki in Traycer?",
      },
    ] as const,
  ]),
  [
    failure("connector_install_exists", {}),
    SLACK,
    final("Slack is already connected"),
  ],
  [failure("name_taken", {}), CUSTOM, final("wiki is already connected")],
  [
    failure("mcp_server_not_found", {}),
    CUSTOM,
    final("The connector was removed"),
  ],
  [
    failure("oauth_client_unconfigured", {}),
    CUSTOM,
    final("wiki has no browser login. Use an API key"),
  ],
  [
    failure("oauth_not_enabled", {}),
    CUSTOM,
    final("This connector doesn’t offer a browser login"),
  ],
  [
    failure("connector_credential_conflict", {}),
    CUSTOM,
    final("Remove the existing credential before connecting."),
  ],
  [
    failure("github_connect_required", {}),
    GITHUB,
    final("Connect GitHub in Connectors."),
  ],
  [
    failure("connector_app_update_required", {}),
    JIRA,
    final("Update Traycer to connect Jira"),
  ],
  [
    failure("broker_unavailable", { reason: "service_down" }),
    SLACK,
    retriable("Slack isn't responding"),
  ],
  [
    failure("github_unavailable", {}),
    GITHUB,
    retriable("GitHub isn't responding"),
  ],
  [
    {
      ...failure("sentry_admin_required", {}),
      workspaceLabel: "Acme Labs",
      approvalUrl: SENTRY_URL,
    },
    SENTRY,
    {
      ...retriable("Your Sentry role can't add apps"),
      message: `Can you approve Traycer for Acme Labs in Sentry? It takes an owner or manager there.\n${SENTRY_URL}`,
    },
  ],
  [
    failure("sentry_admin_required", {}),
    SENTRY,
    {
      ...retriable("Your Sentry role can't add apps"),
      message:
        "Can you approve Traycer for our organization in Sentry? It takes an owner or manager there.",
    },
  ],
  [
    { ...failure("sentry_not_member", {}), workspaceLabel: "Acme Labs" },
    SENTRY,
    retriable("This Sentry account isn't in Acme Labs"),
  ],
  [
    failure("sentry_not_member", {}),
    SENTRY,
    retriable("This Sentry account isn't in that organization"),
  ],
  // A code or reason this build doesn't know blames nobody else.
  [failure("broker_unavailable", {}), SLACK, retriable(UNKNOWN)],
  [failure("a_code_added_later", {}), SLACK, retriable(UNKNOWN)],
];

describe("CONNECTOR_LIST_SERVICES", () => {
  it("lists Telegram right after Discord", () => {
    const ids = CONNECTOR_LIST_SERVICES.map(({ id }) => id);

    expect(ids[ids.indexOf("discord") + 1]).toBe("telegram");
  });

  it("offers Webhook under Development", () => {
    expect(
      CONNECTOR_LIST_SERVICES.find(({ id }) => id === "webhook")?.category,
    ).toBe("Development");
  });

  it("does not offer Traycer", () => {
    expect(CONNECTOR_LIST_SERVICES.map(({ id }) => id)).not.toContain(
      "traycer",
    );
  });
});

describe("the line of a connector whose access ended", () => {
  it.each([
    ["acme", "GitLab ended the access · acme"],
    [null, "GitLab ended the access"],
  ])("names the service, with the place %s", (place, line) => {
    expect(CONNECTOR_LIST_COPY.accessEnded("GitLab", place)).toBe(line);
  });
});

describe("the message for someone who can connect", () => {
  it("names the environment when it is known", () => {
    expect(connectRequestMessage("Slack", "Acme")).toBe(
      "Can you connect Slack to Acme in Traycer?",
    );
    expect(connectRequestMessage("Slack", null)).toBe(
      "Can you connect Slack in Traycer?",
    );
  });

  it.each([
    [
      "Acme Labs",
      SENTRY_URL,
      `Can you approve Traycer for Acme Labs in Sentry? It takes an owner or manager there.\n${SENTRY_URL}`,
    ],
    [
      null,
      null,
      "Can you approve Traycer for our organization in Sentry? It takes an owner or manager there.",
    ],
  ])("asks a Sentry admin, for %j with %j", (organization, url, message) => {
    expect(sentryAdminMessage(organization, url)).toBe(message);
  });
});

describe("connectorFailureLine", () => {
  it.each(CASES)("%o for %o", (refused, connector, expected) => {
    expect(connectorFailureLine(refused, connector)).toEqual(expected);
  });
});

const PAGERDUTY: Connector = {
  catalogueId: "pagerduty",
  name: "PagerDuty",
  environment: "Acme",
  connectorsUrl: "https://traycer.example/team/acme/connectors",
};
const PAGERDUTY_PERSONAL: Connector = {
  ...PAGERDUTY,
  environment: "Personal",
  connectorsUrl: null,
};
const INSTALL_URL = "https://app.pagerduty.com/install/traycer";
const NAMED = { signedIn: "acme-ops", connected: "acme-main" };
const refusedFor = (
  reason: string,
  extra: Partial<ConnectorFailure>,
): ConnectorFailure =>
  failure("connector_provider_refused", { reason, ...extra });
const asked = (
  line: string,
  message: string,
  note: string,
): ConnectorFailureLine => ({ ...retriable(line), message, note });
const full = (line: string): ConnectorFailureLine => ({
  ...retriable(line),
  site: { label: "Open PagerDuty", url: "https://identity.pagerduty.com/" },
});

const ADMIN_LINE = "A PagerDuty admin has to connect this";
const INSTALL_LINE = "A PagerDuty admin has to install Traycer first";

describe("connectorFailureLine for PagerDuty", () => {
  it.each<readonly [string, ConnectorFailure, Connector, ConnectorFailureLine]>(
    [
      [
        "a role that can't connect, in a team",
        refusedFor("service_permission", {
          accounts: { signedIn: "acme-ops" },
        }),
        PAGERDUTY,
        asked(
          ADMIN_LINE,
          "Can you connect PagerDuty (acme-ops) to Acme in Traycer? You need to be an admin in PagerDuty and able to change connectors in Traycer: https://traycer.example/team/acme/connectors",
          "Can you connect PagerDuty (acme-ops) to Acme in Traycer? You need to be an admin in PagerDuty and able to change connectors in Traycer: traycer.example/team/acme/connectors",
        ),
      ],
      [
        "a role that can't connect, in a team, with no account name",
        refusedFor("service_permission", {}),
        PAGERDUTY,
        asked(
          ADMIN_LINE,
          "Can you connect PagerDuty to Acme in Traycer? You need to be an admin in PagerDuty and able to change connectors in Traycer: https://traycer.example/team/acme/connectors",
          "Can you connect PagerDuty to Acme in Traycer? You need to be an admin in PagerDuty and able to change connectors in Traycer: traycer.example/team/acme/connectors",
        ),
      ],
      [
        "a role that can't connect, in Personal",
        refusedFor("service_permission", {
          accounts: { signedIn: "acme-ops" },
        }),
        PAGERDUTY_PERSONAL,
        asked(
          ADMIN_LINE,
          "Can you give me an admin role in PagerDuty (acme-ops)? I need it to connect PagerDuty to Traycer.",
          "Can you give me an admin role in PagerDuty (acme-ops)? I need it to connect PagerDuty to Traycer.",
        ),
      ],
      [
        "a role that can't connect, in Personal, with no account name",
        refusedFor("service_permission", {}),
        PAGERDUTY_PERSONAL,
        asked(
          ADMIN_LINE,
          "Can you give me an admin role in PagerDuty? I need it to connect PagerDuty to Traycer.",
          "Can you give me an admin role in PagerDuty? I need it to connect PagerDuty to Traycer.",
        ),
      ],
      [
        "an account without Traycer, in a team",
        refusedFor("app_not_installed", {
          approvalUrl: INSTALL_URL,
          accounts: { signedIn: "acme-ops" },
        }),
        PAGERDUTY,
        asked(
          INSTALL_LINE,
          "Can you install Traycer in our PagerDuty account (acme-ops)? Then I can connect it: https://app.pagerduty.com/install/traycer",
          "Can you install Traycer in our PagerDuty account (acme-ops)? Then I can connect it: app.pagerduty.com/install/traycer",
        ),
      ],
      [
        "an account without Traycer, in Personal, with no name or address",
        refusedFor("app_not_installed", {}),
        PAGERDUTY_PERSONAL,
        asked(
          INSTALL_LINE,
          "Can you install Traycer in our PagerDuty account? Then I can connect it.",
          "Can you install Traycer in our PagerDuty account? Then I can connect it.",
        ),
      ],
      [
        "a full account, in a team",
        refusedFor("webhook_limit", { accounts: { signedIn: "acme-ops" } }),
        PAGERDUTY,
        full("acme-ops already has 10 webhooks, PagerDuty's limit"),
      ],
      [
        "a full account, in Personal, with no name",
        refusedFor("webhook_limit", {}),
        PAGERDUTY_PERSONAL,
        full(
          "This PagerDuty account already has 10 webhooks, PagerDuty's limit",
        ),
      ],
      [
        "another account, in a team",
        failure("connector_account_mismatch", { accounts: NAMED }),
        PAGERDUTY,
        retriable("You signed in to acme-ops. Your bots use acme-main."),
      ],
      [
        "another account, in Personal",
        failure("connector_account_mismatch", { accounts: NAMED }),
        PAGERDUTY_PERSONAL,
        retriable("You signed in to acme-ops. Your bots use acme-main."),
      ],
      [
        "another account that has no names",
        failure("connector_account_mismatch", {}),
        PAGERDUTY,
        retriable("You signed in to another PagerDuty account"),
      ],
    ],
  )("says what to do about %s", (_label, refused, connector, expected) => {
    expect(connectorFailureLine(refused, connector)).toEqual(expected);
  });

  const roleRefused: ConnectorFailureLine = {
    ...retriable("Your Linear role can't add apps"),
    message:
      "Can you let me add the Traycer app in our Linear workspace, or connect it from Traycer yourself?",
  };

  it.each<readonly [string, ConnectorFailure, ConnectorFailureLine]>([
    [
      "service_permission",
      refusedFor("service_permission", { accounts: NAMED }),
      roleRefused,
    ],
    [
      "app_not_installed",
      refusedFor("app_not_installed", { accounts: NAMED }),
      retriable("Linear refused the connection"),
    ],
    [
      "webhook_limit",
      refusedFor("webhook_limit", { accounts: NAMED }),
      retriable("Linear refused the connection"),
    ],
    [
      "connector_account_mismatch",
      failure("connector_account_mismatch", { accounts: NAMED }),
      retriable("Choose the workspace that is already connected"),
    ],
  ])("leaves another service's %s as it was", (_reason, refused, expected) => {
    expect(connectorFailureLine(refused, LINEAR)).toEqual(expected);
  });
});

describe("connectorComputersOff", () => {
  const on = (name: string) => ({ name, offSince: null });
  const off = (name: string) => ({ name, offSince: "2026-12-12T10:00:00Z" });
  const bot = (botChatId: string) => ({ botChatId });

  it.each([
    ["no bots", [], null],
    ["a bot whose computer isn't known", [bot("a")], null],
    ["a computer that is on", [{ ...bot("a"), computer: on("Mac") }], null],
    [
      "one computer off with one bot",
      [
        { ...bot("a"), computer: off("Mac") },
        { ...bot("b"), computer: on("Box") },
      ],
      "Mac is off, 1 bot can't answer",
    ],
    [
      "one computer off with two bots",
      [
        { ...bot("a"), computer: off("Mac") },
        { ...bot("b"), computer: off("Mac") },
      ],
      "Mac is off, 2 bots can't answer",
    ],
    [
      "two computers off",
      [
        { ...bot("a"), computer: off("Mac") },
        { ...bot("b"), computer: off("Box") },
      ],
      "2 computers are off, 2 bots can't answer",
    ],
    [
      "a computer that is off with a paused bot, which has nothing to answer",
      [
        { ...bot("a"), computer: off("Mac"), paused: true },
        { ...bot("b"), computer: off("Box") },
      ],
      "Box is off, 1 bot can't answer",
    ],
  ])("reads %s", (_label, bots, expected) => {
    expect(connectorComputersOff(bots)).toBe(expected);
  });
});

// Everyone who sees the list reads this line, and the search looks in it.
describe("connectorAddress", () => {
  const run = (program: string, args: readonly string[]) =>
    connectorAddress({ transport: "stdio", url: null, command: program, args });
  const command = (args: readonly string[]) => run("npx", args);
  const http = (url: string | null) =>
    connectorAddress({ transport: "http", url, command: null, args: [] });

  it.each([
    [["srv", "--api-key", KEY], "npx srv --api-key ••••ks91"],
    [["srv", `--token=${KEY}`], "npx srv --token=••••ks91"],
    [[`API_KEY=${KEY}`, "srv"], "npx API_KEY=••••ks91 srv"],
    [
      ["srv", "--header", `Authorization: Bearer ${TOKEN}`],
      'npx srv --header "Authorization: Bearer ••••4vR8"',
    ],
    [
      ["srv", "--password", `${PASSWORD} with spaces`],
      'npx srv --password "••••aces"',
    ],
    [["srv", `API_KEY=${PASSWORD} two words`], 'npx srv "API_KEY=••••ords"'],
  ])("hides the key in the command %j", (args, shown) => {
    expect(command(args)).toBe(shown);
  });

  it.each([
    [
      "powershell.exe",
      ["-Command", "example-mcp -p hunter2"],
      'powershell.exe -Command "example-mcp -p ••••"',
    ],
    [
      "curl",
      ["--user", "sam:pw12", "https://tools.acme.example/mcp"],
      "curl --user sam:•••• https://tools.acme.example/mcp",
    ],
    [
      "docker",
      ["run", "-u", "1000:1000", "acme/mcp"],
      "docker run -u 1000:1000 acme/mcp",
    ],
  ])("shows %s %j as %s", (program, args, shown) => {
    expect(run(program, args)).toBe(shown);
  });

  it("shows a command with nothing secret as it is", () => {
    expect(command(["-y", "@acme/files-mcp", "/tmp/my files"])).toBe(
      'npx -y @acme/files-mcp "/tmp/my files"',
    );
  });

  it.each([
    ["acme-mcp", ["-p", "hunter2"], "acme-mcp -p ••••"],
    ["acme-mcp", ["-phunter2"], "acme-mcp -p••••"],
    ["acme-mcp", ["-p=hunter2"], "acme-mcp -p=••••"],
    ["acme-mcp", ["-p=-hunter2"], "acme-mcp -p=••••"],
    ["acme-mcp", ["-P", "letmein"], "acme-mcp -P ••••"],
    ["acme-mcp", ["-p", "open the door"], "acme-mcp -p ••••door"],
    ["redis-cli", ["-a", "hunter2"], "redis-cli -a ••••"],
    [
      "sh",
      ["-c", "mysql -u root -phunter2 db"],
      'sh -c "mysql -u root -p•••• db"',
    ],
    ["npx", ["-y", "acme-mcp", "-p", "hunter2"], "npx -y acme-mcp -p ••••"],
    ["bunx", ["acme-mcp", "-phunter2"], "bunx acme-mcp -p••••"],
    ["npx", ["-c", "mysql -phunter2"], 'npx -c "mysql -p••••"'],
    [
      "npx",
      ["-p", "a-pkg", "-p", "b-pkg", "tool", "-p", "hunter2"],
      "npx -p a-pkg -p b-pkg tool -p ••••",
    ],
    [
      "npx",
      ["-y", "-p", "mcp-remote", "mcp-remote", "-p", "hunter2"],
      "npx -y -p mcp-remote mcp-remote -p ••••",
    ],
    ["acme", ["-pw", "hunter2"], "acme -pw ••••"],
    ["acme", ["-p", "1234ab"], "acme -p ••••"],
    ["acme", ["-p", "xoKKK/cketd7UN4o"], "acme -p ••••UN4o"],
    ["npx.cmd", ["acme", "-p", "hunter2"], "npx.cmd acme -p ••••"],
    ["cmd", ["/c", "npx", "acme", "-p", "hunter2"], "cmd /c npx acme -p ••••"],
  ])(
    "hides the password after a short option: %s %j",
    (program, args, shown) => {
      expect(run(program, args)).toBe(shown);
    },
  );

  it.each([
    ["acme-mcp", ["-p", "8080"], "acme-mcp -p 8080"],
    ["acme-mcp", ["-p8080"], "acme-mcp -p8080"],
    ["docker", ["run", "-p", "8080:80", "img"], "docker run -p 8080:80 img"],
    ["acme-mcp", ["-y", "@acme/files-mcp"], "acme-mcp -y @acme/files-mcp"],
    ["acme-mcp", ["-port", "8080"], "acme-mcp -port 8080"],
    ["acme-mcp", ["-p", "/data/files"], "acme-mcp -p /data/files"],
    ["acme-mcp", ["-p", "${DB_PASS}"], "acme-mcp -p ${DB_PASS}"],
    ["acme-mcp", ["-s", "user", "-a", "all"], "acme-mcp -s user -a all"],
    [
      "npx",
      ["-p", "mcp-remote", "mcp-remote", "https://mcp.acme.example/mcp"],
      "npx -p mcp-remote mcp-remote https://mcp.acme.example/mcp",
    ],
    [
      "npx",
      ["--package", "mcp-remote", "mcp-remote"],
      "npx --package mcp-remote mcp-remote",
    ],
    [
      "npx",
      ["-y", "-p", "mcp-remote", "mcp-remote"],
      "npx -y -p mcp-remote mcp-remote",
    ],
    [
      "npx",
      ["--yes", "--package", "mcp-remote", "mcp-remote"],
      "npx --yes --package mcp-remote mcp-remote",
    ],
    ["acme", ["-p", "C:\\data"], "acme -p C:\\data"],
    ["acme", ["-p", "data/files"], "acme -p data/files"],
    ["acme", ["-p", "Documents/files"], "acme -p Documents/files"],
    ["acme", ["-p", "src/v2/data.json"], "acme -p src/v2/data.json"],
    ["acme", ["-s", "10s"], "acme -s 10s"],
    ["acme", ["-s", "512MB"], "acme -s 512MB"],
    [
      "bunx",
      ["--bun", "-p", "acme-mcp", "acme"],
      "bunx --bun -p acme-mcp acme",
    ],
    ["npx", ["-q", "-p", "acme-mcp", "acme"], "npx -q -p acme-mcp acme"],
    [
      "/usr/local/bin/npx",
      ["-p", "acme-mcp", "acme"],
      "/usr/local/bin/npx -p acme-mcp acme",
    ],
    [
      "cmd",
      ["/c", "npx", "-p", "acme-mcp", "acme"],
      "cmd /c npx -p acme-mcp acme",
    ],
    [
      "sh",
      ["-c", "npx -y -p acme-mcp acme"],
      'sh -c "npx -y -p acme-mcp acme"',
    ],
    ["uvx", ["-p", "3.12", "acme-mcp"], "uvx -p 3.12 acme-mcp"],
    [
      "docker",
      ["compose", "-p", "acme", "run", "mcp"],
      "docker compose -p acme run mcp",
    ],
    [
      "sh",
      ["-c", "mkdir -p data && acme-mcp"],
      'sh -c "mkdir -p data && acme-mcp"',
    ],
  ])(
    "shows what a short option holds that is no password: %s %j",
    (program, args, shown) => {
      expect(run(program, args)).toBe(shown);
    },
  );

  // `-pletmein` reads the same as an option's own name, such as `-port`.
  it("shows letters joined to -p, which may be the option's name", () => {
    expect(run("mysql", ["-pletmein"])).toBe("mysql -pletmein");
  });

  it("shows a stdio server's command as shownCommandLine does", () => {
    const args = ["-y", "acme-mcp", "--api-key", KEY, "-p", "hunter2"];
    expect(shownCommandLine("npx", args)).toBe(command(args));
  });

  it("shows only the host of a web address", () => {
    expect(
      http(
        `https://sam:${PASSWORD}@mcp.acme.example:8443/v1/${KEY}?key=${KEY}#${KEY}`,
      ),
    ).toBe("mcp.acme.example:8443");
  });

  it.each([
    [UUID, "••••f416"],
    [KEY, "••••ks91"],
    [HEX_ID, "••••a3b4"],
  ])("hides a host's first part that is %s", (part, shown) => {
    expect(http(`https://${part}.mcp.acme.example/mcp`)).toBe(
      `${shown}.mcp.acme.example`,
    );
  });

  it.each([
    [
      `mcp.acme.example/mcp?api_key=${KEY}`,
      "mcp.acme.example/mcp?api_key=••••ks91",
    ],
    [`not an address ${KEY}`, "not an address ••••ks91"],
  ])("hides the key in an address it can't read: %s", (url, shown) => {
    expect(http(url)).toBe(shown);
  });

  it("is empty for a server with no address", () => {
    expect(http(null)).toBe("");
  });
});

describe("gitlabAccountsStay", () => {
  it.each([
    {
      title: "one bot",
      bots: 1,
      groups: ["acme"],
      line: "Its account stays in acme on GitLab, so old answers keep its name.",
    },
    {
      title: "bots in two root groups",
      bots: 3,
      groups: ["acme", "beta"],
      line: "Their accounts stay in acme and beta on GitLab, so old answers keep their names.",
    },
    {
      title: "bots in more than two root groups",
      bots: 3,
      groups: ["acme", "beta", "gamma"],
      line: "Their accounts stay on GitLab, so old answers keep their names.",
    },
    {
      title: "an unknown number of bots",
      bots: null,
      groups: ["acme"],
      line: "Their accounts stay in acme on GitLab, so old answers keep their names.",
    },
  ])("says what stays of $title", ({ bots, groups, line }) => {
    expect(gitlabAccountsStay(bots, groups)).toBe(line);
  });

  it.each([
    { title: "there is no bot", bots: 0, groups: ["acme"] },
    { title: "no group holds an account", bots: 3, groups: [] },
  ])("says nothing where $title", ({ bots, groups }) => {
    expect(gitlabAccountsStay(bots, groups)).toBeNull();
  });
});

describe("connectorTileParts", () => {
  it("says which GitLab connects", () => {
    expect(connectorTileParts("gitlab", "GitLab")).toEqual({
      name: "GitLab",
      detail: "gitlab.com",
    });
  });

  it("splits any other connector's name", () => {
    expect(
      connectorTileParts("atlassian", "Atlassian (Jira, Confluence)"),
    ).toEqual({ name: "Atlassian", detail: "Jira, Confluence" });
  });
});

describe("jiraSiteName", () => {
  it.each([
    ["https://acme.atlassian.net", "acme"],
    ["https://jira.acme.example", "jira.acme.example"],
    ["https://atlassian.net.acme.example", "atlassian.net.acme.example"],
  ])("names the site at %s as %s", (siteUrl, name) => {
    expect(jiraSiteName(siteUrl)).toBe(name);
  });
});

describe("whom a Viewer asks for a connector", () => {
  it.each([
    [["Dana Reed"], "Ask Dana Reed to add one"],
    [["Dana Reed", "Sam Rivera"], "Ask Dana Reed or Sam Rivera to add one"],
    [["Dana Reed", "Sam Rivera", "Kim Sato"], "Ask an admin to add one"],
    [
      ["sam@acme.example", "Member", " ", "Dana Reed"],
      "Ask Dana Reed to add one",
    ],
    [[], "Ask an admin to add one"],
  ])("says for %j: %s", (names, line) => {
    expect(CONNECTOR_LIST_COPY.askToAdd(peopleToAsk(names))).toBe(line);
  });
});
