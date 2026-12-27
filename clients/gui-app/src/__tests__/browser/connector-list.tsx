import "./task-notices";
import { Toaster } from "@/components/ui/sonner";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { toast } from "sonner";
import { CONNECTOR_LIST_SERVICES } from "@traycer/protocol/environment/connector-list";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { SentryWaitingReason } from "@traycer/protocol/environment/connector-installs";
import {
  connectorAttemptRecordSchema,
  type ConnectorAttemptRecord,
  type ConnectorReturnDelivery,
} from "@traycer-clients/shared/platform/connector-return";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type {
  GithubConnectorAccount,
  GithubSignIn,
} from "@traycer/protocol/environment/connector-installs";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import { ConnectorProposalLive } from "@/components/chat/segments/connector-proposal-live";
import type { ProposalEnvironmentResolver } from "@/components/chat/segments/connector-proposal-policy";
import {
  ProposalDismissConnectContext,
  ProposalEditContext,
} from "@/components/chat/segments/trigger-proposal-context";
import type { TeamsConnection } from "@traycer/protocol/environment/connector-teams-app";
import type { ConfigurationSource } from "@/components/settings/environment/configuration-source";
import { providerState } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { UnifiedConnectorConnectMount } from "@/components/settings/environment/unified-connector-connect-mount";
import type { HostRpcRegistry, MessengerFactory } from "@/lib/host";
import { ORDERED_PROVIDERS } from "@/lib/provider-ordering";
import "@/lib/theme-applier";
import "@/index.css";
import {
  ConnectorListWorld,
  ENVIRONMENT_ID,
  EVERY_INCIDENT,
  HOST_ID,
  TEAMS_REQUEST,
  githubAccount,
  type AttemptAnswer,
} from "./connector-list-world";
import {
  answerPlaces,
  isPlacesRequest,
  NO_PLACES,
  placesPage,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import { ConnectorListDiscord } from "./connector-list-discord";
import {
  ConnectorPageHarness,
  ConnectorSettingsSearchFixture,
  ConnectorSettingsDialogFixture,
} from "./connector-page-harness";
import { gitlabScenes } from "./gitlab-scenes";
import { ConnectorPageRunner } from "./connector-page-runner";
import { JiraAppWorld } from "./jira-app-world";
import { connectorReturnRunner } from "./connector-return-runner";
import { createPageQueryClient } from "./page-query-client";

/**
 * The real Connectors page and the real connect flow over fake server
 * answers. `?scene=` picks what is connected, `?role=viewer` who looks,
 * `?asked=teammate` that somebody else asked Sentry's admin, `?back=` how the
 * attempts begun before this opening of the page ended, `?environment=` its
 * name, "Personal" for the person's own, `?agents=all` a computer with every
 * agent, `?visit` a bot's settings that sent the person to connect GitHub, and
 * `?card=asked` or `?card=added` a chat's card for a repository that no bot
 * reaches.
 * `?jira=<state>` lets bots be in Jira under their own names, with the first
 * bot in that state and the second in `?jira-second=<state>`;
 * `?jira-connect=<state>` is what a Connect there answers. With
 * `?jira-shared=waits` the connection bots share waits for an approval.
 */
interface ConnectorListProbe {
  readonly answer: (operation: string, answer: AttemptAnswer) => void;
  readonly requests: () => readonly string[];
  readonly prepares: () => readonly { provider: string; selection: unknown }[];
  readonly toastCount: () => number;
  /** The addresses given to the browser, in order. */
  readonly opened: () => readonly string[];
  readonly breakBrowser: () => void;
  /** Ends the latest attempt as the browser's trip would. */
  readonly finish: (id: string, account: string, bots: number) => void;
  /** Connects a service with no attempt of this page's, as another would. */
  readonly connect: (id: string) => void;
  /** Ends it with the service's tools alone connected. */
  readonly finishTools: (id: string) => void;
  /** Moves GitHub as the server would. A reread shows it. */
  readonly github: (
    accounts: readonly GithubConnectorAccount[],
    signIn: GithubSignIn | null,
    bots: number,
  ) => void;
  /** What was asked of Discord's servers, without the reads. */
  readonly placesReads: () => number;
  readonly discordCalls: () => readonly string[];
  /** Fails every later call of this kind, until told otherwise. */
  readonly failDiscord: (op: string | null) => void;
  readonly attempts: () => readonly string[];
  readonly deliver: (delivery: ConnectorReturnDelivery) => void;
  readonly rereadPage: () => Promise<void>;
  readonly hold: (request: string) => void;
  readonly release: () => void;
  readonly heldCount: () => number;
  readonly createdTrigger: () => unknown;
  readonly failBindingCreate: () => void;
  readonly loseBindingCreateAnswer: () => void;
  readonly pagerDutyServices: (
    first: readonly { readonly key: string; readonly label: string }[],
    later: readonly { readonly key: string; readonly label: string }[],
  ) => void;
}

declare global {
  interface Window {
    __connectorList?: ConnectorListProbe;
  }
}

const query = new URLSearchParams(window.location.search);
const viewer = query.get("role") === "viewer";
const environmentName = query.get("environment");
const personal = environmentName === "Personal";
const world = new ConnectorListWorld();
const discord = new ConnectorListDiscord();
let placesReads = 0;
const discordPlaces = { ...NO_PLACES, places: placesPage({ paused: null }) };

/** Linear and GitLab, which every Discord scene stands above. */
function besideDiscord(): void {
  world.connect("linear", "Acme", 3);
  world.connect("gitlab", "acme", 3);
}

const ACME_OAUTH = {
  name: "Acme",
  url: "https://mcp.acme.example/mcp",
  command: null,
  args: [],
  authType: "OAUTH",
} as const;
const ACME_TOOLS = {
  name: "Acme tools",
  url: "https://tools.acme.example/mcp",
  command: null,
  args: [],
  authType: "PAT",
} as const;
const ACME_FILES = {
  name: "Acme files",
  url: null,
  command: "npx",
  args: ["-y", "@acme/files-mcp"],
  authType: "NO_AUTH",
} as const;

const REPOSITORIES = Array.from(
  { length: 300 },
  (_, index) => `service-${String(index + 1)}`,
);

function signedIn(status: GithubSignIn["status"]): GithubSignIn {
  return {
    status,
    login: "samlee",
    version: "5".repeat(64),
    severalUsers: false,
  };
}

/** What the viewer's own GitHub user can connect. */
function listAccounts(logins: readonly string[]): void {
  world.answer("accounts", {
    kind: "result",
    result: {
      login: "samlee",
      version: "5".repeat(64),
      accounts: logins.map((accountLogin, index) => ({
        installationId: String(index + 1),
        accountLogin,
        accountType: "Organization",
        repositorySelection: "selected",
        repositoryCount: 12,
        state: "available",
        linkId: null,
        manageUrl: "https://github.com/settings/installations/1",
        alsoIn: [],
      })),
    },
  });
}

/** Bots with apps of their own in Teams, beside two other connectors. */
function teams(connection: TeamsConnection): void {
  world.connect("linear", "Acme", 3);
  world.connect("slack", "Acme", 1);
  world.teams = connection;
}

const TEAMS_CONNECTED = {
  state: "connected",
  access: "full",
  organization: "acme.com",
  fullAsked: null,
  signIn: null,
} as const;

/** Sentry waits for Acme's admin. The link ends `hours` from now. */
function askAdmin(reason: SentryWaitingReason, hours: number): void {
  world.connect("slack", "Acme", 1);
  world.askSentryAdmin(reason, "Acme", {
    yours: query.get("asked") !== "teammate",
    endsInMs: hours * 3_600_000,
  });
}

/** Three services with bots that say what they listen to. */
function listening(lastEvent: ConnectorUsageBot["lastEvent"]): void {
  world.connect("sentry", "Acme", 1);
  world.connect("slack", "Acme", 2);
  world.accounts = [githubAccount(1, "acme", {})];
  world.setBots("github", 1);
  world.firstBotName = "Incident triage";
  world.connectedBy = "Sam Rivera";
  world.editable = [["Incident triage", "On-call"]];
  world.botDetails = {
    canEdit: !viewer,
    lastEvent,
    triggers: [
      {
        bindingId: "binding-1",
        line: "All projects · Issue created · All levels",
      },
    ],
  };
}

/** What is connected, by the name the page's address gives. */
const SCENES: Readonly<Record<string, () => void>> = {
  ...gitlabScenes(world),
  teamsAsked: () =>
    teams({ state: "asked", answer: "waiting", request: TEAMS_REQUEST }),
  teamsFullAsked: () =>
    teams({
      ...TEAMS_CONNECTED,
      access: "each",
      fullAsked: { answer: "waiting", request: TEAMS_REQUEST },
    }),
  teamsSignInEnded: () =>
    teams({
      ...TEAMS_CONNECTED,
      signIn: { reason: "ended", name: "Sam Lee", request: TEAMS_REQUEST },
    }),
  empty: () => undefined,
  linearTools: () => world.change("linear", { events: null }),
  one: () => {
    world.connect("notion", null, 0);
  },
  twelve: () => {
    world.connect("sentry", "Acme", 1);
    world.change("sentry", { events: "disconnected" });
    world.accounts = [githubAccount(1, "acme", {})];
    world.setBots("github", 2);
    world.connect("linear", "Acme", 2);
    world.connect("slack", "Acme", 3);
    world.connect("context7", null, 0);
    world.change("context7", { on: false });
    world.connect("notion", null, 0);
    world.connect("figma", null, 0);
    world.connect("vercel", null, 0);
    world.connect("datadog", null, 0);
    world.addCustom({ ...ACME_OAUTH, signedIn: true, on: true });
    world.addCustom({ ...ACME_TOOLS, signedIn: true, on: false });
    world.addCustom({ ...ACME_FILES, signedIn: true, on: true });
  },
  slackOnly: () => {
    world.connect("slack", "Acme", 3);
  },
  customOnly: () => {
    world.addCustom({ ...ACME_FILES, signedIn: true, on: true });
  },
  unreadServices: () => {
    world.readsServices = false;
    world.addCustom({ ...ACME_FILES, signedIn: true, on: true });
  },
  /** Nothing is left to add. */
  all: () => {
    world.accounts = [githubAccount(1, "acme", {})];
    world.setBots("webhook", 1);
    for (const { id } of CONNECTOR_LIST_SERVICES)
      if (id !== "github" && id !== "webhook" && id !== "telegram")
        world.connect(id, null, 0);
  },
  settled: () => {
    world.addCustom({ ...ACME_OAUTH, signedIn: false, on: true });
    world.connect("slack", query.get("slackAccount") ?? "Acme", 3);
    world.accounts = [githubAccount(1, "acme", {})];
    world.setBots("github", 2);
    world.connect("sentry", "Acme", 1);
    world.connect("notion", null, 0);
    world.addCustom({ ...ACME_FILES, signedIn: true, on: true });
  },
  pair: () => {
    world.connect("slack", "Acme", 3);
    world.connect("sentry", "Acme", 1);
  },
  services: () => {
    world.connect("gitlab", "Acme", 2);
    world.connect("teams", "Acme", 0);
    world.change("teams", { events: "awaiting_approval" });
    world.connect("sentry", "Acme", 0);
    world.change("sentry", { events: "disconnected" });
    world.connect("atlassian", null, 0);
    world.change("atlassian", { on: false });
    world.connect("notion", null, 0);
    world.differs = "notion";
  },
  customs: () => {
    world.addCustom({ ...ACME_OAUTH, signedIn: true, on: true });
    world.addCustom({
      ...ACME_OAUTH,
      name: "Acme beta",
      url: "https://beta.acme.example/mcp",
      signedIn: false,
      on: true,
    });
    world.addCustom({ ...ACME_TOOLS, signedIn: true, on: true });
    world.addCustom({ ...ACME_FILES, signedIn: true, on: false });
  },
  github: () => {
    world.accounts = [
      githubAccount(1, "acme", {
        status: "awaiting_approval",
        statusReason: "github_install_requested",
      }),
      githubAccount(2, "acme-labs", {
        status: "awaiting_approval",
        statusReason: "github_install_approved",
        viewerCanFinish: true,
      }),
      githubAccount(3, "acme-docs", {
        status: "awaiting_approval",
        statusReason: "github_install_approved",
        viewerCanFinish: false,
      }),
      githubAccount(4, "acme-web", {
        status: "disconnected",
        statusReason: "github_installation_suspended",
      }),
      githubAccount(5, "acme-infra", { repositorySelection: "all" }),
    ];
    world.signIn = signedIn("linked");
  },
  githubLinked: () => {
    world.accounts = [
      githubAccount(1, "acme", {
        installationId: "1",
        repositoryCount: 412,
        toolsServerId: "66666666-0000-4000-8000-000000000001",
      }),
    ];
    world.signIn = signedIn("linked");
    world.answer("accounts/1/repositories", {
      kind: "result",
      result: {
        names: REPOSITORIES,
        more: true,
        manageUrl: "https://github.com/settings/installations/1",
        alsoIn: ["Acme Team", "Launch", "Docs"],
      },
    });
  },
  githubKnown: () => {
    world.signIn = signedIn("known");
    listAccounts([
      "acme",
      ...Array.from({ length: 30 }, (_, index) => `acme-${String(index + 1)}`),
    ]);
  },
  githubEnded: () => {
    world.accounts = [githubAccount(1, "acme", {})];
    world.signIn = signedIn("ended");
  },
  githubLinkedEmpty: () => {
    world.accounts = [githubAccount(1, "acme", {})];
    world.signIn = signedIn("linked");
    listAccounts([]);
  },
  githubTripBeside: () => {
    world.connect("linear", "Acme", 0);
    world.accounts = [githubAccount(1, "acme", {})];
    listAccounts(["acme"]);
  },
  githubKnownBeside: () => {
    world.connect("linear", "Acme", 0);
    world.signIn = signedIn("known");
    listAccounts(["acme"]);
  },
  noBots: () => {
    world.connect("sentry", "Acme", 0);
    world.connect("slack", "Acme", 0);
    world.accounts = [githubAccount(1, "acme", {})];
    world.setBots("github", 0);
    world.editable = [
      ["Incident triage", "On-call"],
      ["Code review", "Checkout"],
      ["Release notes", "Releases"],
    ];
  },
  openNow: () => listening(null),
  lastEvent: () =>
    listening({
      at: new Date(new Date().setHours(14, 20, 0, 0)).toISOString(),
      chatId: "chat-0",
      deliveryId: "delivery-1",
    }),
  manyBots: () => {
    world.connect("discord", "Acme", 30);
    world.firstBotName =
      "acme_production_deployment_and_incident_response_bot_for_every_region";
  },
  webhooks: () => {
    world.setBots("webhook", 1);
  },
  twoTrips: () => {
    world.oneTrip = false;
  },
  discordNew: () => {
    besideDiscord();
    discord.served = true;
  },
  discordUnread: () => {
    besideDiscord();
    discord.fail("discord.servers");
  },
  discordBotsUnread: () => {
    besideDiscord();
    discord.served = true;
    discord.fail("bots.list");
  },
  discordNoBots: () => {
    besideDiscord();
    discord.served = true;
    discord.bots = [];
  },
  discordPause: () => {
    besideDiscord();
    discord.join("Acme HQ", 1, {});
  },
  discordOne: () => {
    besideDiscord();
    discord.join("Acme HQ", 1, {});
  },
  discordThree: () => {
    besideDiscord();
    discord.join("Acme HQ", 3, {});
    discord.account = { linked: true, name: "Sam Rivera" };
  },
  discordNoAccountName: () => {
    besideDiscord();
    discord.join("Acme HQ", 3, {});
    discord.account = { linked: true, name: null };
  },
  discordLongAccountName: () => {
    besideDiscord();
    discord.join("Acme HQ", 3, {});
    // Discord allows 32 letters.
    discord.account = { linked: true, name: "W".repeat(32) };
  },
  discordTwoServers: () => {
    besideDiscord();
    discord.join("Acme HQ", 2, {});
    discord.join("Pixel Club", 1, {});
  },
  discordRemoved: () => {
    besideDiscord();
    discord.join("Acme HQ", 3, {});
    discord.lose("Acme HQ");
  },
  discordLeaving: () => {
    besideDiscord();
    discord.join("Acme HQ", 3, {});
    discord.slow = true;
  },
  discordReconnecting: () => {
    besideDiscord();
    discord.join("Acme HQ", 3, {
      reconnectingSince: "2026-12-25T11:02:00.000Z",
    });
  },
  discordNameless: () => {
    besideDiscord();
    discord.join("Acme HQ", 3, { answersAsTraycer: true });
  },
  discordNameTaken: () => {
    besideDiscord();
    discord.join("Acme HQ", 1, {});
    discord.refusal = "name_taken";
  },
  discordAdmin: () => {
    besideDiscord();
    discord.waitForAdmin();
  },
  sentryAsked: () => askAdmin("sentry_admin_requested", 24),
  sentryLinkEnded: () => askAdmin("sentry_admin_link_ended", -1),
  sentryApproved: () => askAdmin("sentry_admin_approved", 0),
  sentryLost: () => {
    world.connect("slack", "Acme", 1);
    world.loseSentry("Acme", 1);
  },
  sentryApprovalEnded: () => {
    world.connect("slack", "Acme", 1);
    world.endSentryApproval("Acme", 1);
  },
  pagerDutyWebhookOff: () => {
    world.connect("slack", "Acme", 2);
    world.connect("pagerduty", "acme", 1);
    world.change("pagerduty", { reason: "webhook_off" });
  },
  pagerDutyWebhookLimit: () => {
    world.connect("pagerduty", "acme", 1);
    world.change("pagerduty", { reason: "webhook_off" });
    world.webhookRefusal = "webhook_limit";
  },
  pagerDutyBots: () => {
    world.connect("pagerduty", "acme", 1);
    world.firstBotName = "Incident triage";
    world.editable = [
      ["Incident triage", "On-call"],
      ["Code review", "Checkout"],
      ["Release notes", "Releases"],
    ];
  },
  pagerDutyPaused: () => {
    world.connect("pagerduty", "acme", 1);
    world.firstBotName = "Incident triage";
    world.connectedBy = "Sam Rivera";
    world.editable = [["Incident triage", "On-call"]];
    world.botDetails = {
      canEdit: true,
      paused: true,
      lastEvent: {
        at: new Date(new Date().setHours(14, 22, 0, 0)).toISOString(),
        chatId: "chat-0",
        deliveryId: "delivery-1",
      },
      triggers: [
        { bindingId: "binding-1", line: EVERY_INCIDENT, answers: null },
      ],
    };
  },
  pagerDutyIncident: () => {
    world.connect("pagerduty", "acme", 1);
    world.firstBotName = "Incident triage";
    world.editable = [
      ["Incident triage", "On-call"],
      ["Code review", "Checkout"],
    ];
    const at = (minute: number) =>
      new Date(new Date().setHours(14, minute, 0, 0)).toISOString();
    world.botDetails = {
      canEdit: true,
      lastEvent: { at: at(31), chatId: "chat-0", deliveryId: "delivery-2" },
      triggers: [
        { bindingId: "binding-1", line: EVERY_INCIDENT, answers: null },
      ],
    };
    // One incident, two that were missed, and an event that an older server sent.
    world.received = [
      ...["resolved", "acknowledged", "triggered"].map((happened, index) => ({
        deliveryId: `delivery-${String(2 - index)}`,
        at: at(31 - index * 4),
        title: "Checkout is answering with errors",
        kind: `incident.${happened}`,
        level: "high",
        place: "checkout-api",
        chatId: "chat-0",
      })),
      {
        deliveryId: "delivery-missed",
        at: at(12),
        title: "2 incidents",
        missed: { count: 2, open: 1 },
        level: null,
        place: null,
        chatId: "chat-0",
      },
      {
        deliveryId: "delivery-older",
        at: at(2),
        title: "Search is slow",
        level: "low",
        place: "search",
        chatId: "chat-0",
      },
    ];
  },
  narrowRows: () => {
    world.connect("slack", "one-atlas-z8n1l-production", 1);
    world.countsBots = false;
  },
  unreadBots: () => {
    world.connect("slack", "Acme", 3);
    world.countsBots = false;
  },
};
SCENES[query.get("scene") ?? "empty"]?.();
const jiraState = query.get("jira");
if (jiraState !== null) {
  world.jira = new JiraAppWorld();
  world.jira.move("Reviewer", jiraState);
  world.jira.move(
    "Triage",
    query.get("jira-second") ??
      (jiraState === "connected" ? "connected" : "none"),
  );
  if (query.get("jira-shared") === "waits") {
    world.connect("atlassian", "Acme", 1);
    world.change("atlassian", { events: "awaiting_approval" });
  }
  world.jira.connectAnswers = query.get("jira-connect") ?? "install";
}

const SOURCE: ConfigurationSource = {
  kind: "pool",
  configuration: personal ? "personal" : "team",
  environmentId: ENVIRONMENT_ID,
  roomId: "room-a",
  providerHandle: "handle-a",
  effectiveRole: viewer ? "viewer" : "editor",
};

const CARD_ENVIRONMENT: ProposalEnvironmentResolver = {
  resolve: () =>
    Promise.resolve({ kind: "environment", environmentId: ENVIRONMENT_ID }),
};

const base = new ConnectorPageRunner({
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/connector-list",
    version: "2.0.0",
    pid: 1,
    systemHostName: "fixture.local",
    displayName: "Sam's Mac",
    availability: "available",
  },
  environments: [
    {
      environmentId: ENVIRONMENT_ID,
      ownerKind: personal ? "user" : "organization",
      ownerId: personal ? "owner-a" : "team-a",
      roomId: SOURCE.roomId,
      label: environmentName ?? "Acme Team",
      effectiveRole: viewer ? "viewer" : "editor",
      kind: personal ? "personal" : "team",
      hostCount: 1,
      providerHandle: personal ? null : "handle-a",
    },
  ],
  onRequest: (request) => discord.respond(request) ?? world.respond(request),
  answerBots: (request) => {
    if (query.get("scene") === "discordPause" && isPlacesRequest(request)) {
      if (request.op === "places.list") placesReads++;
      return Promise.resolve(answerPlaces(discordPlaces, request));
    }
    if (request.op === "jira-apps.list" && query.has("failJiraList"))
      return Promise.resolve({ kind: "unavailable" });
    const jira = world.jira?.answer(request) ?? null;
    if (jira !== null) return jira;
    const answered = discord.answer(request, ENVIRONMENT_ID);
    return answered === null
      ? world.answerBots(request)
      : Promise.resolve(answered);
  },
});

/** Where the attempts outlast the page, for `?back=` to find them. */
const ATTEMPTS = "connector-list-attempts";
const back = query.get("back");
const saved = new Map<string, ConnectorAttemptRecord>(
  back === null
    ? []
    : z
        .array(connectorAttemptRecordSchema)
        .parse(JSON.parse(sessionStorage.getItem(ATTEMPTS) ?? "[]"))
        .map((record) => [record.attemptId, record]),
);
for (const { attemptId, provider, selection } of saved.values()) {
  world.resume(attemptId, provider);
  if (back === "connected" && selection.catalogueId !== null)
    world.finish(selection.catalogueId, "Acme", 1);
  if (back === "refused")
    world.answer("status", {
      kind: "result",
      result: {
        kind: "refused",
        code: "connector_provider_refused",
        reason: null,
      },
    });
}
const connectorReturn = connectorReturnRunner(base, saved, (records) =>
  sessionStorage.setItem(ATTEMPTS, JSON.stringify(records)),
);

const TOOLS = [
  "search_documents",
  "create_document",
  "list_projects",
  "delete_document",
];
const unreadTools = query.get("tools") === "unread";
const agents = ORDERED_PROVIDERS.map(({ providerId }) => providerId).filter(
  (id) => id === "codex" || query.get("agents") === "all",
);
recordNegotiatedHostManifest(HOST_ID, {
  "providers.list": { major: 1, minor: 0 },
});
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => "fixture-request",
    handlers: {
      "providers.list": (request) => {
        if (request.native === null)
          return {
            providers: agents.map((id) => providerState(id, ["global"])),
            native: null,
          };
        if (unreadTools) throw new Error("The tools can't be read.");
        return {
          providers: [],
          native: {
            ok: true as const,
            kind: "mcp" as const,
            servers: ["notion", "slack"].map((name) => ({
              name,
              enabled: true,
              transport: {
                type: "http" as const,
                url: `https://${name}.invalid/mcp`,
                auth: null,
              },
              status: "connected" as const,
              statusSource: "probe" as const,
              statusDetail: null,
              tools: TOOLS.map((tool) => ({
                name: tool,
                description: null,
                inputSchema: null,
                enabled: true,
                readOnly: false,
              })),
              discoveryPending: false,
              instructions: null,
              configOnly: false,
              stdioDegraded: false,
            })),
          },
        };
      },
    },
  });
const queryClient = createPageQueryClient();

window.__connectorList = {
  answer: (operation, answer) => world.answer(operation, answer),
  requests: () => [...world.requests],
  prepares: () => world.prepares,
  toastCount: () => toast.getHistory().length,
  opened: connectorReturn.opened,
  breakBrowser: connectorReturn.breakBrowser,
  finish: (id, account, bots) => {
    if (id === "discord") discord.finish(account);
    world.finish(id, account, bots);
  },
  connect: (id) => world.connect(id, null, 0),
  placesReads: () => placesReads,
  discordCalls: () => [...discord.calls],
  failDiscord: (op) => discord.fail(op),
  finishTools: (id) => world.finishTools(id),
  github: (accounts, signIn, bots) => {
    world.accounts = accounts;
    world.signIn = signIn;
    world.setBots("github", bots);
  },
  attempts: connectorReturn.attempts,
  deliver: connectorReturn.deliver,
  rereadPage: () => queryClient.invalidateQueries(),
  hold: (request) => world.hold(request),
  release: () => world.release(),
  heldCount: () => world.heldCount(),
  createdTrigger: () => world.createdTrigger(),
  failBindingCreate: () => world.failNextBindingCreate(),
  loseBindingCreateAnswer: () => world.loseNextBindingCreateAnswer(),
  pagerDutyServices: (first, later) =>
    world.setPagerDutyServicePages(first, later),
};

const card = query.get("card");

function shownPage(): ReactNode {
  if (card !== null)
    return (
      <ProposalDismissConnectContext value={query.get("role") !== "viewer"}>
        <ProposalEditContext value={query.get("role") !== "viewer"}>
          <ChatTileSessionContext
            value={{ epicId: "epic-a", address: "chat-a", hostId: HOST_ID }}
          >
            <div className="mx-auto max-w-170">
              <ConnectorProposalLive
                blockId="block-a"
                catalogueId="github"
                dismissed={false}
                repository={{
                  state: card === "added" ? "added" : "asked",
                  owner: "acme",
                  name: "billing",
                }}
                place={undefined}
                environmentResolver={CARD_ENVIRONMENT}
                connect={undefined}
                dismiss={(request) =>
                  world.requests.push(`card ${request.action}`)
                }
              />
            </div>
          </ChatTileSessionContext>
        </ProposalEditContext>
      </ProposalDismissConnectContext>
    );
  if (query.has("visit"))
    return (
      <EnvironmentMcpServersPage
        visit={{
          catalogueId: "github",
          environmentId: ENVIRONMENT_ID,
          claimStart: () => false,
          onReturn: () => undefined,
        }}
      />
    );
  return <EnvironmentMcpServersPage />;
}

const root = document.getElementById("root");
if (root === null) throw new Error("fixture root missing");

const settingsDialog = window.location.pathname.endsWith(
  "/connector-settings-dialog.html",
);
const settingsSearch = window.location.pathname.endsWith(
  "/connector-settings-search.html",
);
if (settingsSearch && query.has("holdMcpServers"))
  world.hold("GET mcp-servers");
if (settingsSearch && query.has("localPick"))
  useSettingsEnvironmentPickStore.getState().setPick({
    kind: "local",
    hostId: HOST_ID,
    hostName: "Sam's Mac",
  });
else if (settingsDialog || settingsSearch)
  useSettingsEnvironmentPickStore
    .getState()
    .setPick({ kind: "team", environmentId: ENVIRONMENT_ID });
let settingsPage: ReactNode;
if (settingsSearch) settingsPage = <ConnectorSettingsSearchFixture />;
else if (settingsDialog) settingsPage = <ConnectorSettingsDialogFixture />;
else settingsPage = shownPage();
createRoot(root).render(
  <ConnectorPageHarness
    queryClient={queryClient}
    runner={connectorReturn.runner}
    signedIn={base.signInFixture()}
    messengerFactory={messengerFactory}
    source={SOURCE}
    beside={
      <>
        <UnifiedConnectorConnectMount />
        {query.has("notices") ? <Toaster /> : null}
      </>
    }
    page={settingsPage}
  />,
);
