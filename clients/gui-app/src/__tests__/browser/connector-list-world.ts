import { z } from "zod";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import { CONNECTOR_CATALOGUE } from "@traycer/protocol/environment/connector-catalogue";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import { CONNECTOR_LIST_SERVICES } from "@traycer/protocol/environment/connector-list";
import type {
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import { jsonEnvironmentAnswer } from "../../../__tests__/create-fake-runner-host";

export const ENVIRONMENT_ID = "env-a";
export const HOST_ID = "connector-list-host";
const ENVIRONMENT_PATH = `/api/v3/environments/${ENVIRONMENT_ID}/`;
const GENERATION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PHASE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb";
const HOUR = 3_600_000;
const SAVED_AT = "2026-12-12T08:30:00.000Z";

/** The services whose events the server receives, by the name their install carries. */
const EVENTS: Readonly<
  Record<string, ConnectorUsageResponse["installs"][number]["provider"]>
> = {
  slack: "slack",
  teams: "teams",
  discord: "discord",
  gitlab: "gitlab",
  linear: "linear",
  atlassian: "jira",
  sentry: "sentry",
  pagerduty: "pagerduty",
};

interface ServiceState {
  tools: "connected" | "disconnected" | null;
  events: "connected" | "awaiting_approval" | "disconnected" | null;
  account: string | null;
  /** Its tools server is saved, whether or not it is signed in. */
  saved: boolean;
  on: boolean;
}

interface CustomServer {
  readonly name: string;
  readonly url: string | null;
  readonly command: string | null;
  readonly args: readonly string[];
  readonly authType: "NO_AUTH" | "PAT" | "OAUTH";
  signedIn: boolean;
  on: boolean;
}

const newServerSchema = z.object({
  name: z.string().optional(),
  url: z.string().nullish(),
  command: z.string().nullish(),
  args: z.array(z.string()).optional(),
  authType: z.enum(["NO_AUTH", "PAT", "OAUTH"]).optional(),
  pat: z.string().nullish(),
});

/** What an attempt's request is answered with: a result, a refusal, or nothing yet. */
export type AttemptAnswer =
  | {
      readonly kind: "result";
      readonly result: Readonly<Record<string, unknown>>;
    }
  | {
      readonly kind: "refusal";
      readonly status: number;
      readonly code: string;
      readonly reason: string | null;
    }
  | { readonly kind: "none" };

function numbered(prefix: string, index: number): string {
  return `${prefix}-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

function serviceIndex(id: string): number {
  return CONNECTOR_LIST_SERVICES.findIndex((service) => service.id === id);
}

export function githubAccount(
  index: number,
  login: string,
  overrides: Partial<GithubConnectorAccount>,
): GithubConnectorAccount {
  return {
    linkId: numbered("11111111", index),
    ownershipGeneration: numbered("22222222", index),
    revision: index,
    installKey: `github:${String(index).repeat(64)}`,
    accountLogin: login,
    accountType: "Organization",
    status: "connected",
    statusReason: null,
    repositorySelection: "selected",
    repositoryCount: 12,
    manageUrl: "https://github.com/settings/installations/1",
    toolsServerId: null,
    ...overrides,
  };
}

function countedBots(count: number) {
  return {
    complete: true as const,
    total: count,
    bots: Array.from({ length: count }, (_, bot) => ({
      taskId: `task-${String(bot)}`,
      botOwnerKey: `owner-${String(bot)}`,
      botChatId: `chat-${String(bot)}`,
      title: ["Release bot", "Triage bot", "Support bot"][bot % 3],
    })),
  };
}

/** The environment as the server holds it. A scene moves it as the server would. */
export class ConnectorListWorld {
  private readonly services = new Map<string, ServiceState>();
  private readonly customs: CustomServer[] = [];
  /** Removed custom servers, by place: the others keep their ids. */
  private readonly removed = new Set<number>();
  private readonly bots = new Map<string, number>();
  private readonly answers = new Map<string, AttemptAnswer>();
  /** Each attempt's provider, and what its status read answers once it ended. */
  private readonly attempts = new Map<string, string>();
  private readonly ended = new Map<string, Readonly<Record<string, unknown>>>();
  private phase = 1;
  accounts: GithubConnectorAccount[] = [];
  countsBots = true;
  /** Whether the services can be read, so any can be offered. */
  readsServices = true;
  /** Whether one browser trip can collect a service's two approvals. */
  oneTrip = true;
  differs: string | null = null;
  readonly requests: string[] = [];

  constructor() {
    for (const { id } of CONNECTOR_LIST_SERVICES) {
      // GitHub answers by account, and Webhook is a bot's own.
      if (id === "github" || id === "webhook") continue;
      const offersTools = CONNECTOR_CATALOGUE.some((entry) => entry.id === id);
      this.services.set(id, {
        tools: offersTools ? "disconnected" : null,
        events: id in EVENTS ? "disconnected" : null,
        account: null,
        saved: false,
        on: true,
      });
    }
  }

  setBots(id: string, count: number): void {
    this.bots.set(id, count);
  }

  connect(id: string, account: string | null, bots: number): void {
    const service = this.service(id);
    if (service.tools !== null) {
      service.tools = "connected";
      service.saved = true;
    }
    if (service.events !== null) service.events = "connected";
    service.account = account;
    if (service.events !== null) this.setBots(id, bots);
  }

  change(id: string, change: Partial<ServiceState>): void {
    Object.assign(this.service(id), change);
  }

  addCustom(server: CustomServer): void {
    this.customs.push(server);
  }

  /** Answers every later request of this kind, until told otherwise. */
  answer(operation: string, answer: AttemptAnswer): void {
    this.answers.set(operation, answer);
  }

  /** Ends the latest attempt with `id` connected, as the browser's trip would. */
  finish(id: string, account: string, bots: number): void {
    this.connect(id, account, bots);
    this.end(id);
  }

  /** An attempt that an earlier opening of the page began. */
  resume(attemptId: string, provider: string): void {
    this.attempts.set(attemptId, provider);
  }

  /** Ends the latest attempt with only `id`'s tools connected. */
  finishTools(id: string): void {
    this.service(id).tools = "connected";
    this.end(id);
  }

  private end(id: string): void {
    const latest = [...this.attempts.keys()].at(-1);
    if (latest === undefined) throw new Error("no attempt was prepared");
    this.ended.set(latest, {
      kind: "connected",
      actionSnapshot: this.snapshot(id, this.service(id)),
      githubLink: null,
    });
  }

  usage(): ConnectorUsageResponse {
    return {
      environmentId: ENVIRONMENT_ID,
      installs: [...this.bots].flatMap(([id, count]) =>
        id === "webhook"
          ? []
          : [
              {
                provider: EVENTS[id] ?? "github",
                installKey: this.installKey(id),
                ...(id in EVENTS && { ownershipGeneration: GENERATION }),
                ...countedBots(count),
              },
            ],
      ),
      webhooks: countedBots(this.bots.get("webhook") ?? 0),
    };
  }

  /** Makes every `method /route` like this from now wait for `release`. */
  hold(request: string): void {
    this.holding = request;
  }

  release(): void {
    this.holding = null;
    for (const answer of this.held.splice(0)) answer();
  }

  private holding: string | null = null;
  private readonly held: Array<() => void> = [];

  respond(
    request: EnvironmentTransportRequest,
  ): EnvironmentTransportAnswer | null | Promise<EnvironmentTransportAnswer> {
    const { pathname } = new URL(request.url);
    const asked = `${request.method} ${pathname.slice(ENVIRONMENT_PATH.length)}`;
    if (asked !== this.holding) return this.answerNow(request);
    return new Promise((resolve) => {
      this.held.push(() => {
        void Promise.resolve(this.answerNow(request)).then((answer) => {
          if (answer !== null) resolve(answer);
        });
      });
    });
  }

  private answerNow(
    request: EnvironmentTransportRequest,
  ): EnvironmentTransportAnswer | null | Promise<EnvironmentTransportAnswer> {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith(ENVIRONMENT_PATH)) return null;
    const route = pathname.slice(ENVIRONMENT_PATH.length);
    if (route.startsWith("connector-returns/"))
      return this.respondToReturn(route.split("/").slice(1), request);
    if (request.method === "GET") return this.read(route);
    this.requests.push(`${request.method} ${route}`);
    if (route === "mcp-servers") return this.saveServer(request.body);
    if (route === "mcp-servers/check") return this.check(request.body);
    if (route === "connector-services/gitlab/projects")
      return jsonEnvironmentAnswer({ all: false, count: 2 });
    const removal = this.remove(request.method, route);
    if (removal !== null) return removal;
    const edited = this.edit(request.method, route, request.body);
    if (edited !== null) return edited;
    if (route === "items/mcp_server")
      return jsonEnvironmentAnswer({
        item: null,
        replayed: false,
        revision: 1,
      });
    return new Promise(() => undefined);
  }

  /** An address with "oauth" in it signs in in the browser, any other not. */
  private check(body: unknown): EnvironmentTransportAnswer {
    const sent = z
      .object({
        url: z.string(),
        key: z.string().optional(),
        secretId: z.string().optional(),
        headers: z.record(z.string(), z.string()).optional(),
      })
      .parse(body);
    const credentials =
      sent.key !== undefined ||
      sent.secretId !== undefined ||
      Object.keys(sent.headers ?? {}).length > 0;
    return jsonEnvironmentAnswer({
      signIn: sent.url.includes("oauth") ? "browser" : "none",
      name: null,
      accepted: credentials ? true : null,
      tools: 3,
    });
  }

  /** A tools service's server is saved before the browser opens, or with its key. */
  private saveServer(body: unknown): EnvironmentTransportAnswer {
    const saved = newServerSchema.parse(body);
    const id = CONNECTOR_CATALOGUE.find((entry) => entry.url === saved.url)?.id;
    if (id === undefined) return this.saveCustom(saved);
    const service = this.service(id);
    service.saved = true;
    if (saved.pat !== null && saved.pat !== undefined)
      service.tools = "connected";
    return jsonEnvironmentAnswer({ server: this.serviceServer(id, service) });
  }

  private saveCustom(
    saved: z.infer<typeof newServerSchema>,
  ): EnvironmentTransportAnswer {
    const authType = saved.authType ?? "NO_AUTH";
    const server = {
      name: saved.name ?? "Custom",
      url: saved.url ?? null,
      command: saved.command ?? null,
      args: saved.args ?? [],
      authType,
      signedIn: authType !== "OAUTH",
      on: true,
    };
    this.customs.push(server);
    return jsonEnvironmentAnswer({
      server: this.customServer(server, this.customs.length - 1),
    });
  }

  /** A custom server's Save, of its name or where it is. */
  private edit(
    method: string,
    route: string,
    body: unknown,
  ): EnvironmentTransportAnswer | null {
    const [kind, subject] = route.split("/");
    if (method !== "PATCH" || kind !== "mcp-servers") return null;
    const at = this.customs.findIndex(
      (_, each) => numbered("44444444", each + 1) === subject,
    );
    if (at === -1) return null;
    const sent = newServerSchema.parse(body);
    const custom = this.customs[at];
    this.customs[at] = {
      ...custom,
      name: sent.name ?? custom.name,
      url: sent.url ?? custom.url,
    };
    return jsonEnvironmentAnswer({
      server: this.customServer(this.customs[at], at),
    });
  }

  /** A connected service's Disconnect, or a custom server's Remove. */
  private remove(
    method: string,
    route: string,
  ): EnvironmentTransportAnswer | null {
    const [kind, subject, operation] = route.split("/");
    if (kind === "connector-services" && operation === "disconnect") {
      const service = this.service(subject);
      service.tools = service.tools === null ? null : "disconnected";
      service.events = service.events === null ? null : "disconnected";
      service.saved = false;
      this.bots.delete(subject);
      return jsonEnvironmentAnswer({ status: "disconnected" });
    }
    if (
      kind === "mcp-servers" &&
      method === "POST" &&
      operation === "disconnect"
    ) {
      const id = [...this.services.keys()].find(
        (each) => numbered("33333333", serviceIndex(each)) === subject,
      );
      if (id !== undefined) {
        const service = this.service(id);
        service.tools = "disconnected";
        service.saved = false;
        return jsonEnvironmentAnswer({
          server: this.serviceServer(id, service),
        });
      }
      const at = this.customs.findIndex(
        (_, each) => numbered("44444444", each + 1) === subject,
      );
      if (at === -1) return null;
      this.customs[at].signedIn = false;
      return jsonEnvironmentAnswer({
        server: this.customServer(this.customs[at], at),
      });
    }
    if (method !== "DELETE" || kind !== "mcp-servers") return null;
    const index = this.customs.findIndex(
      (_, at) => numbered("44444444", at + 1) === subject,
    );
    if (index === -1) return null;
    this.removed.add(index);
    return jsonEnvironmentAnswer({ deleted: true });
  }

  private service(id: string): ServiceState {
    const service = this.services.get(id);
    if (service === undefined) throw new Error(`no service ${id}`);
    return service;
  }

  private installKey(id: string): string {
    return id === "github"
      ? (this.accounts[0]?.installKey ?? "github")
      : numbered("55555555", serviceIndex(id));
  }

  private read(route: string): EnvironmentTransportAnswer | null {
    switch (route) {
      case "connector-services":
        if (!this.readsServices) return { status: 500, text: "{}" };
        return jsonEnvironmentAnswer({
          connectors: [
            this.githubAnswer(),
            ...[...this.services].map(([id, service]) =>
              this.serviceAnswer(id, service),
            ),
          ],
        });
      case "connector-services/gitlab/projects":
        return jsonEnvironmentAnswer({ all: false, count: 3 });
      case "connector-services/gitlab/projects/choices":
        return jsonEnvironmentAnswer({
          handle: "h".repeat(43),
          all: false,
          more: false,
          projects: ["acme/app", "acme/web", "acme/docs"].map((name, at) => ({
            id: String(at + 1),
            name,
            selected: true,
          })),
        });
      case "mcp-servers":
        return jsonEnvironmentAnswer({
          servers: [
            ...[...this.services].flatMap(([id, service]) =>
              service.saved ? [this.serviceServer(id, service)] : [],
            ),
            ...this.customs.flatMap((server, index) =>
              this.removed.has(index) ? [] : [this.customServer(server, index)],
            ),
          ],
        });
      case "items":
        return jsonEnvironmentAnswer({
          items: [
            ...[...this.services].flatMap(([id, service]) =>
              service.saved && service.on
                ? [this.item(id, numbered("33333333", serviceIndex(id)))]
                : [],
            ),
            ...this.customs.flatMap((server, index) =>
              server.on && !this.removed.has(index)
                ? [this.item(server.name, numbered("44444444", index + 1))]
                : [],
            ),
          ],
        });
      case "hosts":
        return jsonEnvironmentAnswer({
          latestAvailableVersion: null,
          summaries: [
            {
              hostId: HOST_ID,
              hostName: "Sam's Mac",
              hostKind: "personal",
              reportedAt: 1,
              online: true,
              hasLocalRow: false,
              enrolledByUserId: "u-1",
              boundAt: 1,
              hostPlatform: "darwin",
            },
          ],
        });
      case "host-overrides/summary":
        return jsonEnvironmentAnswer({
          hosts:
            this.differs === null
              ? []
              : [
                  {
                    hostId: HOST_ID,
                    overrideRevision: "1",
                    entries: [
                      {
                        kind: "mcp_server_toggle",
                        key: `codex:${numbered("33333333", serviceIndex(this.differs))}`,
                        effectiveEnvOs: null,
                      },
                    ],
                  },
                ],
        });
      default:
        return null;
    }
  }

  private githubAnswer() {
    const { accounts } = this;
    const status = ["connected", "awaiting_approval"].find((candidate) =>
      accounts.some((account) => account.status === candidate),
    );
    return {
      catalogueId: "github",
      tools: null,
      events: {
        kind: "github_accounts",
        status: status ?? "disconnected",
        installs: [],
      },
      actionSnapshot: { tools: null, install: null },
      github: {
        selectionVersion: "5".repeat(64),
        personLinked: false,
        accounts,
      },
    };
  }

  private snapshot(id: string, service: ServiceState) {
    return {
      tools:
        service.tools !== null && service.saved
          ? {
              serverId: numbered("33333333", serviceIndex(id)),
              updatedAt: SAVED_AT,
            }
          : null,
      install:
        service.events === null || service.events === "disconnected"
          ? null
          : {
              installKey: this.installKey(id),
              ownershipGeneration: GENERATION,
              credentialRevision: 1,
            },
    };
  }

  private serviceAnswer(id: string, service: ServiceState) {
    const actionSnapshot = this.snapshot(id, service);
    return {
      catalogueId: id,
      tools:
        service.tools === null
          ? null
          : {
              status: service.tools,
              serverId: actionSnapshot.tools?.serverId ?? null,
            },
      events:
        service.events === null
          ? null
          : {
              status: service.events,
              installs:
                actionSnapshot.install === null
                  ? []
                  : [
                      {
                        id: this.installKey(id),
                        environmentId: ENVIRONMENT_ID,
                        provider: EVENTS[id],
                        vendorAccountId: "vendor-1",
                        vendorAccountLabel: service.account,
                        botAddress: null,
                        status: service.events,
                        statusReason: null,
                      },
                    ],
            },
      actionSnapshot,
      ...(id === "teams" && {
        teamsAddUrl: "https://teams.microsoft.com/l/app/fixture",
      }),
    };
  }

  private serviceServer(id: string, service: ServiceState) {
    return {
      id: numbered("33333333", serviceIndex(id)),
      name: id,
      transport: "http",
      url: CONNECTOR_CATALOGUE.find((entry) => entry.id === id)?.url ?? null,
      command: null,
      args: [],
      env: [],
      toolToggles: {},
      status: service.tools === "connected" ? "CONNECTED" : "DISCONNECTED",
      authType: "OAUTH",
      updatedAt: Date.parse(SAVED_AT),
      credentials: {
        pat: { present: service.tools === "connected", secretId: null },
        customHeaders: { present: false, secretId: null },
        oauth: { present: service.tools === "connected" },
      },
    };
  }

  private customServer(server: CustomServer, index: number) {
    return {
      id: numbered("44444444", index + 1),
      name: server.name,
      transport: server.command === null ? "http" : "stdio",
      url: server.url,
      command: server.command,
      args: server.args,
      env: [],
      toolToggles: {},
      status: server.signedIn ? "CONNECTED" : "DISCONNECTED",
      authType: server.authType,
      updatedAt: Date.parse(SAVED_AT),
      credentials: {
        pat: { present: server.signedIn, secretId: null },
        customHeaders: { present: false, secretId: null },
        oauth: { present: server.authType === "OAUTH" && server.signedIn },
      },
    };
  }

  private item(key: string, serverId: string) {
    return {
      kind: "mcp_server",
      key,
      os: null,
      value: { mcpServerId: serverId, toolToggles: {}, offFor: [] },
      revision: 1,
      updatedAt: 1,
      writtenBy: { source: "live", hostId: null, hostName: null },
    };
  }

  private respondToReturn(
    route: readonly string[],
    request: EnvironmentTransportRequest,
  ): EnvironmentTransportAnswer | Promise<EnvironmentTransportAnswer> {
    if (route[0] === "capabilities")
      return jsonEnvironmentAnswer({
        version: 1,
        providers: ["github", "mcp", ...Object.values(EVENTS)],
        fixedMcpCatalogueIds: CONNECTOR_CATALOGUE.filter(
          (entry) => entry.signIn === "browser_fixed_client",
        ).map((entry) => entry.id),
        continuesToEvents: this.oneTrip,
      });
    const [subject, operation] = route;
    this.requests.push(operation);
    const body = Object.fromEntries(Object.entries(request.body ?? {}));
    const attemptId = String(body.attemptId ?? subject);
    if (operation === "prepare") {
      this.attempts.set(attemptId, subject);
      return jsonEnvironmentAnswer({
        attemptId,
        expiresAtMs: Date.now() + HOUR,
      });
    }
    const answer = this.answers.get(operation);
    if (answer?.kind === "none") return new Promise(() => undefined);
    if (answer?.kind === "refusal")
      return {
        status: answer.status,
        text: JSON.stringify({
          statusCode: answer.status,
          error: "refused",
          code: answer.code,
          ...(answer.reason !== null && { reason: answer.reason }),
        }),
      };
    if (operation === "relaunch") this.phase += 1;
    return jsonEnvironmentAnswer({
      attemptId,
      phaseId: `${PHASE}${String(this.phase)}`,
      expiresAtMs: Date.now() + HOUR,
      result:
        (operation === "status" ? this.ended.get(attemptId) : undefined) ??
        answer?.result ??
        this.usualResult(operation, this.attempts.get(attemptId) ?? "mcp"),
    });
  }

  private usualResult(
    operation: string,
    provider: string,
  ): Readonly<Record<string, unknown>> {
    if (operation === "cancel") return { kind: "cancelled" };
    if (operation !== "start" && operation !== "relaunch")
      return { kind: "waiting" };
    return {
      kind: "authorize",
      launchNonce: `${String(this.phase).repeat(42)}A`,
      ...AUTHORIZATIONS[provider],
    };
  }
}

const AUTHORIZATIONS: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  slack: { url: "https://slack.com/oauth/v2/authorize?client_id=1" },
  discord: { url: "https://discord.com/oauth2/authorize?client_id=1" },
  linear: { url: "https://linear.app/oauth/authorize?client_id=1" },
  gitlab: { url: "https://gitlab.com/oauth/authorize?client_id=1" },
  jira: { url: "https://auth.atlassian.com/authorize?client_id=1" },
  pagerduty: {
    url: "https://identity.pagerduty.com/oauth/authorize?client_id=1",
  },
  teams: {
    url: "https://login.microsoftonline.com/organizations/v2.0/adminconsent?client_id=1",
  },
  sentry: { url: "https://sentry.io/oauth/authorize/?client_id=1" },
  github: { url: "https://github.com/login/oauth/authorize?client_id=1" },
  mcp: {
    url: "https://mcp.example.test/authorize?client_id=1",
    authorizationEndpoint: "https://mcp.example.test/authorize",
  },
};
