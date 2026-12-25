import type {
  ConnectorServiceActionSnapshot,
  EnvironmentConnectorSummary,
  GithubConnectorAccount,
} from "@traycer/protocol/environment/connector-installs";
import type { ConnectorReturnResult } from "@traycer/protocol/environment/connector-returns";
import { fakeService } from "../../../../auth/__tests__/fake-service";

export const ENVIRONMENT_ID = "env-example";
export const INSTALL_KEY = "11111111-1111-4111-8111-111111111111";
const GENERATION = "22222222-2222-4222-8222-222222222222";
const PHASE_ID = "33333333-3333-4333-8333-333333333333";

const NO_ACTIONS: ConnectorServiceActionSnapshot = {
  tools: null,
  install: null,
};

const DISCORD_ACTIONS: ConnectorServiceActionSnapshot = {
  tools: null,
  install: {
    installKey: INSTALL_KEY,
    ownershipGeneration: GENERATION,
    credentialRevision: 1,
  },
};

const DISCORD_DISCONNECTED: EnvironmentConnectorSummary = {
  catalogueId: "discord",
  tools: null,
  events: { status: "disconnected", installs: [] },
  actionSnapshot: NO_ACTIONS,
};

const DISCORD_CONNECTED: EnvironmentConnectorSummary = {
  catalogueId: "discord",
  tools: null,
  events: {
    status: "connected",
    installs: [
      {
        id: INSTALL_KEY,
        provider: "discord",
        environmentId: ENVIRONMENT_ID,
        vendorAccountId: "guild-example",
        vendorAccountLabel: "Example Guild",
        botAddress: null,
        status: "connected",
        statusReason: null,
      },
    ],
  },
  actionSnapshot: DISCORD_ACTIONS,
};

/** Connected from the start; a new approval raises the credential revision. */
function slack(credentialRevision: number): EnvironmentConnectorSummary {
  return {
    catalogueId: "slack",
    tools: null,
    events: {
      status: "connected",
      installs: [
        {
          id: INSTALL_KEY,
          provider: "slack",
          environmentId: ENVIRONMENT_ID,
          vendorAccountId: "workspace-example",
          vendorAccountLabel: "Example Workspace",
          botAddress: null,
          status: "connected",
          statusReason: null,
        },
      ],
    },
    actionSnapshot: {
      tools: null,
      install: {
        installKey: INSTALL_KEY,
        ownershipGeneration: GENERATION,
        credentialRevision,
      },
    },
  };
}

const AUTHORIZE_URLS: Record<string, string> = {
  discord: "https://discord.com/oauth2/authorize?client_id=example",
  github: "https://github.com/login/oauth/authorize?client_id=example",
  slack: "https://slack.com/oauth/v2/authorize?client_id=example",
};

export const GITHUB_ACCOUNT: GithubConnectorAccount = {
  linkId: "44444444-4444-4444-8444-444444444444",
  ownershipGeneration: GENERATION,
  revision: 1,
  installKey: `github:${"1".repeat(64)}`,
  accountLogin: "example-org",
  accountType: "Organization",
  status: "connected",
  statusReason: null,
  repositorySelection: "selected",
  repositoryCount: 3,
  manageUrl: "https://github.com/settings/installations/1",
  toolsServerId: "55555555-5555-4555-8555-555555555555",
};

function github(
  accounts: GithubConnectorAccount[],
): EnvironmentConnectorSummary {
  return {
    catalogueId: "github",
    tools: null,
    events: {
      kind: "github_accounts",
      status: accounts.length === 0 ? "disconnected" : "connected",
      installs: [],
    },
    actionSnapshot: NO_ACTIONS,
    github: {
      selectionVersion: "5".repeat(64),
      personLinked: true,
      accounts,
    },
  };
}

type Operation =
  | "prepare"
  | "start"
  | "status"
  | "redeem"
  | "choose"
  | "cancel";

interface Request {
  readonly operation: Operation;
  /** The path's own name for it: an attempt, or a provider. */
  readonly key: string;
  readonly body: object;
}

function reply(status: number, body: object): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * The sign-in service plus one environment's connectors. A test sets what the
 * service answers for an attempt by replacing `status`, `redeem` or `choose`.
 */
export function fakeConnectors() {
  const account = fakeService(false);
  let discord = DISCORD_DISCONNECTED;
  let accounts: GithubConnectorAccount[] = [];
  let slackRow = slack(1);
  let attemptId = "";
  const requests: Request[] = [];
  const waiting = new Set<() => void>();

  const service = {
    requests,
    /** The attempts prepared, in order. */
    attempts: [] as string[],
    status: (_attemptId: string): ConnectorReturnResult => ({
      kind: "waiting",
    }),
    redeem: (): ConnectorReturnResult => service.connectDiscord(),
    choose: (): ConnectorReturnResult => service.connectGithub(),
    connectDiscord(): ConnectorReturnResult {
      discord = DISCORD_CONNECTED;
      return {
        kind: "connected",
        actionSnapshot: DISCORD_ACTIONS,
        githubLink: null,
      };
    },
    reconnectSlack(): ConnectorReturnResult {
      slackRow = slack(2);
      return {
        kind: "connected",
        actionSnapshot: slackRow.actionSnapshot,
        githubLink: null,
      };
    },
    connectGithub(): ConnectorReturnResult {
      accounts = [GITHUB_ACCOUNT];
      return {
        kind: "connected",
        actionSnapshot: NO_ACTIONS,
        githubLink: {
          linkId: GITHUB_ACCOUNT.linkId,
          ownershipGeneration: GENERATION,
          revision: 1,
          installKey: `github:${"1".repeat(64)}`,
        },
      };
    },
    /** Resolves once the service has been asked for `operation`. */
    received(operation: Operation): Promise<Request> {
      return new Promise((resolve) => {
        const check = () => {
          const found = requests.find((item) => item.operation === operation);
          if (found === undefined) return;
          waiting.delete(check);
          resolve(found);
        };
        waiting.add(check);
        check();
      });
    },
    async fetch(
      input: string | URL | globalThis.Request,
      init: RequestInit | undefined,
    ): Promise<Response> {
      const { pathname } = new URL(
        input instanceof globalThis.Request ? input.url : String(input),
      );
      const base = `/api/v3/environments/${ENVIRONMENT_ID}/`;
      if (!pathname.startsWith(base)) return account(input);
      const path = pathname.slice(base.length);
      if (path === "connector-services")
        return reply(200, {
          connectors: [discord, github(accounts), slackRow],
        });
      if (path === "connector-returns/capabilities")
        return reply(200, {
          version: 1,
          providers: ["discord", "github", "slack"],
          fixedMcpCatalogueIds: [],
        });
      const [, key, operation] = path.split("/");
      if (!isOperation(operation)) return reply(404, {});
      const body: { readonly attemptId?: string } = JSON.parse(
        String(init?.body),
      );
      requests.push({ operation, key, body });
      for (const check of waiting) check();
      const expiresAtMs = Date.now() + 600_000;
      if (operation === "prepare") {
        attemptId = String(body.attemptId);
        service.attempts.push(attemptId);
        return reply(200, { attemptId, expiresAtMs });
      }
      // `start` is addressed by its provider, everything else by the attempt.
      const asked = operation === "start" ? attemptId : key;
      return reply(200, {
        attemptId: asked,
        phaseId: PHASE_ID,
        expiresAtMs,
        result: answer(operation, key, asked),
      });
    },
  };

  function answer(
    operation: Exclude<Operation, "prepare">,
    key: string,
    asked: string,
  ): ConnectorReturnResult {
    switch (operation) {
      case "start":
        return {
          kind: "authorize",
          url: AUTHORIZE_URLS[key],
          launchNonce: "A".repeat(43),
        };
      case "status":
        return service.status(asked);
      case "redeem":
        return service.redeem();
      case "choose":
        return service.choose();
      case "cancel":
        return { kind: "cancelled" };
    }
  }

  return service;
}

function isOperation(value: string | undefined): value is Operation {
  return (
    value === "prepare" ||
    value === "start" ||
    value === "status" ||
    value === "redeem" ||
    value === "choose" ||
    value === "cancel"
  );
}
