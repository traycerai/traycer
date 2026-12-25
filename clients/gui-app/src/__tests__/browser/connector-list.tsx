import { createRoot } from "react-dom/client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { SentryWaitingReason } from "@traycer/protocol/environment/connector-installs";
import type {
  ConnectorAttemptRecord,
  ConnectorReturnDelivery,
  ConnectorReturnStore,
} from "@traycer-clients/shared/platform/connector-return";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { ConfigurationSource } from "@/components/settings/environment/configuration-source";
import { providerState } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { UnifiedConnectorConnectMount } from "@/components/settings/environment/unified-connector-connect-mount";
import type { HostRpcRegistry, MessengerFactory } from "@/lib/host";
import "@/lib/theme-applier";
import "@/index.css";
import {
  ConnectorListWorld,
  ENVIRONMENT_ID,
  HOST_ID,
  githubAccount,
  type AttemptAnswer,
} from "./connector-list-world";
import { ConnectorListDiscord } from "./connector-list-discord";
import { ConnectorPageHarness } from "./connector-page-harness";
import { ConnectorPageRunner } from "./connector-page-runner";
import { createPageQueryClient } from "./page-query-client";

/**
 * The real Connectors page and the real connect flow over fake server
 * answers. `?scene=` picks what is connected, `?role=viewer` who looks, and
 * `?asked=teammate` that somebody else asked Sentry's admin.
 */
interface ConnectorListProbe {
  readonly answer: (operation: string, answer: AttemptAnswer) => void;
  readonly requests: () => readonly string[];
  /** The addresses given to the browser, in order. */
  readonly opened: () => readonly string[];
  readonly breakBrowser: () => void;
  /** Ends the latest attempt as the browser's trip would. */
  readonly finish: (id: string, account: string, bots: number) => void;
  /** Ends it with the service's tools alone connected. */
  readonly finishTools: (id: string) => void;
  /** What was asked of Discord's servers, without the reads. */
  readonly discordCalls: () => readonly string[];
  /** Fails every later call of this kind, until told otherwise. */
  readonly failDiscord: (op: string | null) => void;
  readonly attempts: () => readonly string[];
  readonly deliver: (delivery: ConnectorReturnDelivery) => void;
  readonly rereadPage: () => Promise<void>;
}

declare global {
  interface Window {
    __connectorList?: ConnectorListProbe;
  }
}

const query = new URLSearchParams(window.location.search);
const viewer = query.get("role") === "viewer";
const world = new ConnectorListWorld();
const discord = new ConnectorListDiscord();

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
  empty: () => undefined,
  settled: () => {
    world.addCustom({ ...ACME_OAUTH, signedIn: false, on: true });
    world.connect("slack", "Acme", 3);
    world.accounts = [githubAccount(1, "acme", {})];
    world.setBots("github", 2);
    world.connect("sentry", "Acme", 1);
    world.connect("notion", null, 0);
    world.addCustom({ ...ACME_FILES, signedIn: true, on: true });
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
    world.connect("linear", "Acme", 30);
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
  unreadBots: () => {
    world.connect("slack", "Acme", 3);
    world.countsBots = false;
  },
};
SCENES[query.get("scene") ?? "empty"]?.();

const SOURCE: ConfigurationSource = {
  kind: "pool",
  configuration: "team",
  environmentId: ENVIRONMENT_ID,
  roomId: "room-a",
  providerHandle: "handle-a",
  effectiveRole: viewer ? "viewer" : "editor",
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
  onRequest: (request) => discord.respond(request) ?? world.respond(request),
  answerBots: (request) =>
    Promise.resolve(
      discord.answer(request, ENVIRONMENT_ID) ?? world.respondToBots(request),
    ),
});

const saved = new Map<string, ConnectorAttemptRecord>();
const store: ConnectorReturnStore = {
  save: (_scope, record) => {
    saved.set(record.attemptId, record);
    return Promise.resolve();
  },
  remove: (_scope, attemptId) => {
    saved.delete(attemptId);
    return Promise.resolve();
  },
  restore: () => Promise.resolve([...saved.values()]),
};
const opened: string[] = [];
let browserOpens = true;
const deliveries = new Set<(delivery: ConnectorReturnDelivery) => void>();

/** The runner with a browser and a way back, as the desktop app has them. */
const runner: IRunnerHost = new Proxy<IRunnerHost>(base, {
  get(target, property) {
    switch (property) {
      case "connectorReturnStore":
        return store;
      case "connectorReturnScheme":
        return "traycer-dev";
      case "onConnectorReturn":
        return (handler: (delivery: ConnectorReturnDelivery) => void) => {
          deliveries.add(handler);
          return { dispose: () => void deliveries.delete(handler) };
        };
      case "openExternalLink":
        return (url: string): Promise<void> => {
          if (!browserOpens)
            return Promise.reject(new Error("The browser did not open."));
          opened.push(url);
          return Promise.resolve();
        };
      default: {
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === "function"
          ? (...given: readonly unknown[]): unknown =>
              Reflect.apply(value, target, given)
          : value;
      }
    }
  },
});

const TOOLS = [
  "search_documents",
  "create_document",
  "list_projects",
  "delete_document",
];
const unreadTools = query.get("tools") === "unread";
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
            providers: [providerState("codex", ["global"])],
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
  opened: () => [...opened],
  breakBrowser: () => {
    browserOpens = false;
  },
  finish: (id, account, bots) => {
    if (id === "discord") discord.finish(account);
    world.finish(id, account, bots);
  },
  discordCalls: () => [...discord.calls],
  failDiscord: (op) => discord.fail(op),
  finishTools: (id) => world.finishTools(id),
  attempts: () => [...saved.keys()],
  deliver: (delivery) => {
    for (const handler of deliveries) handler(delivery);
  },
  rereadPage: () => queryClient.invalidateQueries(),
};

const root = document.getElementById("root");
if (root === null) throw new Error("fixture root missing");
createRoot(root).render(
  <ConnectorPageHarness
    queryClient={queryClient}
    runner={runner}
    signedIn={base.signInFixture()}
    messengerFactory={messengerFactory}
    source={SOURCE}
    beside={<UnifiedConnectorConnectMount />}
  />,
);
