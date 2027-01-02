import { z } from "zod";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
  ConnectorEditableBot,
  ConnectorReceivedEvent,
} from "@traycer/protocol/environment/connector-bot-settings";
import { CONNECTOR_CATALOGUE } from "@traycer/protocol/environment/connector-catalogue";
import {
  CONNECTOR_ACCESS_ENDED,
  SENTRY_APPROVAL_ENDED,
  type ConnectorApproval,
  type GithubConnectorAccount,
  type GithubSignIn,
  type SentryWaitingReason,
} from "@traycer/protocol/environment/connector-installs";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type { GitlabBotResponse } from "@traycer/protocol/environment/gitlab-bots";
import { CONNECTOR_LIST_SERVICES } from "@traycer/protocol/environment/connector-list";
import {
  TEAMS_OWN_APPS_USAGE_KEY,
  type TeamsConnection,
} from "@traycer/protocol/environment/connector-teams-app";
import type {
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import { jsonEnvironmentAnswer } from "../../../__tests__/create-fake-runner-host";
import { GitlabConnection } from "./gitlab-connection";
import type { JiraAppWorld } from "./jira-app-world";

export const ENVIRONMENT_ID = "env-a";
export const HOST_ID = "connector-list-host";
const ENVIRONMENT_PATH = `/api/v3/environments/${ENVIRONMENT_ID}/`;
const GITHUB_ROUTE = "connector-installs/github/";
const GITLAB_ROUTE = "connector-services/gitlab/";
const GENERATION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PHASE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb";
const TEAMS_CONNECTION = "connector-installs/teams/connection";
const HOUR = 3_600_000;
/** Who connected the services. */
const CONNECTOR_USER = "u-1";
/** What is open in every scope the server is asked to count. */
const OPEN_NOW = 38;
const SAVED_AT = "2026-12-12T08:30:00.000Z";
/** What a trigger on every new PagerDuty incident listens to. */
export const EVERY_INCIDENT =
  "All services · Incident triggered · High and low urgency";

const PAGERDUTY_SERVICE_OPTIONS = [
  { key: "service:PCHECK", label: "checkout-api" },
  { key: "service:PPAY", label: "payments" },
  { key: "service:PSEARCH", label: "search" },
];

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
  /** Why its events stand as they do. A disconnected one keeps its install. */
  reason: string | null;
  approval: ConnectorApproval | undefined;
  account: string | null;
  /** The service ended the sign-in, and what is set up works on. */
  ended: boolean;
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

/** What a request is answered with: a result, a refusal, or nothing yet. */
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

function unanswered(
  answer: Exclude<AttemptAnswer, { kind: "result" }> | undefined,
): EnvironmentTransportAnswer | Promise<EnvironmentTransportAnswer> {
  if (answer?.kind !== "refusal") return new Promise(() => undefined);
  return {
    status: answer.status,
    text: JSON.stringify({
      statusCode: answer.status,
      error: "refused",
      code: answer.code,
      ...(answer.reason !== null && { reason: answer.reason }),
    }),
  };
}

function githubKey(login: string | null): string {
  return `github-${login ?? "account"}`;
}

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

export const TEAMS_REQUEST = {
  ask: "full",
  link: "https://platform.traycer.ai/connect/teams/fixture",
} as const;

/** The environment as the server holds it. A scene moves it as the server would. */
export class ConnectorListWorld {
  private readonly services = new Map<string, ServiceState>();
  private readonly customs: CustomServer[] = [];
  /** Removed custom servers, by place: the others keep their ids. */
  private readonly removed = new Set<number>();
  private readonly bots = new Map<string, number>();
  private nextBindingCreate: "fail" | "lose-answer" | null = null;
  private pagerDutyOptions: {
    readonly first: readonly { readonly key: string; readonly label: string }[];
    readonly later: readonly { readonly key: string; readonly label: string }[];
  } = { first: PAGERDUTY_SERVICE_OPTIONS, later: [] };
  private readonly answers = new Map<string, AttemptAnswer>();
  private onCode: (() => void) | null = null;
  /** Each attempt's provider, and what its status read answers once it ended. */
  private readonly attempts = new Map<string, string>();
  private readonly ended = new Map<string, Readonly<Record<string, unknown>>>();
  private phase = 1;
  private links = 1;
  accounts: readonly GithubConnectorAccount[] = [];
  /** The viewer's own GitHub user. Null for a server that doesn't tell it. */
  signIn: GithubSignIn | null = null;
  readonly gitlab = new GitlabConnection();
  countsBots = true;
  /** Whether the services can be read, so any can be offered. */
  readsServices = true;
  /** The first bot's name, where a scene gives it one of its own. */
  firstBotName: string | null = null;
  /** What the server also says of each bot, where a scene has it say more. */
  botDetails: Partial<ConnectorUsageBot> = {};
  /** How each bot stands on GitLab, in their order. */
  gitlabBots: readonly GitlabBotResponse["bot"][] = [];
  /** What a service sent the first bot, where a scene opens that list. */
  received: ConnectorReceivedEvent[] = [];
  /** The trigger the page added last, on the bot of that number. */
  private added: {
    readonly bot: number;
    readonly binding: ConnectorBindingDetails;
  } | null = null;
  /** The name of who connected every service, where a scene gives one. */
  connectedBy: string | null = null;
  /** The bots this person may change, by the names of the bot and its task. */
  editable: readonly (readonly [title: string, taskTitle: string])[] = [];
  /** What PagerDuty says no to when its webhook is switched on. */
  webhookRefusal: string | null = null;
  /** Whether one browser trip can collect a service's two approvals. */
  oneTrip = true;
  differs: string | null = null;
  /** Null on a server that can't put bots in Jira. */
  jira: JiraAppWorld | null = null;
  /** The connection of bots' own Teams apps. Null: a server without them. */
  teams: TeamsConnection | null = null;
  readonly requests: string[] = [];
  readonly prepares: { provider: string; selection: unknown }[] = [];

  constructor() {
    for (const { id } of CONNECTOR_LIST_SERVICES) {
      // GitHub answers by account, and Webhook is a bot's own.
      if (id === "github" || id === "webhook") continue;
      const offersTools = CONNECTOR_CATALOGUE.some((entry) => entry.id === id);
      const offersEvents = id in EVENTS;
      // The server sends no row for a service with neither part.
      if (!offersTools && !offersEvents) continue;
      this.services.set(id, {
        tools: offersTools ? "disconnected" : null,
        events: offersEvents ? "disconnected" : null,
        reason: null,
        approval: undefined,
        account: null,
        ended: false,
        saved: false,
        on: true,
      });
    }
  }

  setBots(id: string, count: number): void {
    this.bots.set(id, count);
  }

  createdTrigger() {
    return this.added?.binding.triggers[0];
  }

  private addedLine(): string {
    const services = this.createdTrigger()?.parameters.serviceIds;
    if (!Array.isArray(services)) return EVERY_INCIDENT;
    const { first, later } = this.pagerDutyOptions;
    const service = [...first, ...later].find(
      ({ key }) => key === `service:${String(services[0])}`,
    );
    return service === undefined
      ? EVERY_INCIDENT
      : EVERY_INCIDENT.replace("All services", service.label);
  }

  failNextBindingCreate(): void {
    this.nextBindingCreate = "fail";
  }

  loseNextBindingCreateAnswer(): void {
    this.nextBindingCreate = "lose-answer";
  }

  setPagerDutyServicePages(
    first: readonly { readonly key: string; readonly label: string }[],
    later: readonly { readonly key: string; readonly label: string }[],
  ): void {
    this.pagerDutyOptions = { first, later };
  }

  connect(id: string, account: string | null, bots: number): void {
    const service = this.service(id);
    if (service.tools !== null) {
      service.tools = "connected";
      service.saved = true;
    }
    if (service.events !== null) service.events = "connected";
    service.reason = null;
    service.approval = undefined;
    service.account = account;
    if (service.events !== null) this.setBots(id, bots);
  }

  /** Its organization's admin has to approve, as `reason` tells. */
  askSentryAdmin(
    reason: SentryWaitingReason,
    account: string,
    request: { readonly yours: boolean; readonly endsInMs: number },
  ): void {
    const asked = reason === "sentry_admin_requested";
    this.change("sentry", {
      events: "awaiting_approval",
      reason,
      account,
      approval: {
        url: asked ? adminLink(1) : null,
        endsAt:
          reason === "sentry_admin_approved"
            ? null
            : new Date(Date.now() + request.endsInMs).toISOString(),
        yours: request.yours,
      },
    });
  }

  /** Sentry ended the connection. Its bots still use it. */
  loseSentry(account: string, bots: number): void {
    this.loseAccess("sentry", account, bots);
  }

  /** The service `id` ended the connection. Its bots still use it. */
  loseAccess(id: string, account: string, bots: number): void {
    this.connect(id, account, bots);
    this.change(id, {
      events: "disconnected",
      reason: CONNECTOR_ACCESS_ENDED,
    });
  }

  /** Reads go on, but its bots no longer write under their own names. */
  endSentryApproval(account: string, bots: number): void {
    this.connect("sentry", account, bots);
    this.change("sentry", { reason: SENTRY_APPROVAL_ENDED });
  }

  receivesEvents(id: string): boolean {
    return this.service(id).events === "connected";
  }

  change(id: string, change: Partial<ServiceState>): void {
    Object.assign(this.service(id), change);
  }

  addCustom(server: CustomServer): void {
    this.customs.push(server);
  }

  /**
   * Answers every later request of this kind, until told otherwise. A step of
   * an attempt goes by its own name, GitHub's requests by what follows
   * `connector-installs/github/`.
   */
  answer(operation: string, answer: AttemptAnswer): void {
    this.answers.set(operation, answer);
  }

  /** Ends the latest attempt with `id` connected, as the browser's trip would. */
  finish(id: string, account: string, bots: number): void {
    this.connect(id, account, bots);
    this.end(id);
  }

  /** Takes any typed return code, which ends the attempt as `finish` does. */
  takeCodes(id: string, account: string, bots: number): void {
    this.answer("preview", {
      kind: "result",
      result: { kind: "preview", workspaceLabel: account },
    });
    this.onCode = () => this.finish(id, account, bots);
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

  /** Answers the reads about bots, as the server that keeps them would. */
  /** As `respondToBots`, held back while `bots <op>` is. */
  answerBots(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    if (request.op === "bindings.create")
      this.requests.push("bots bindings.create");
    if (`bots ${request.op}` !== this.holding)
      return Promise.resolve(this.respondToBots(request));
    return new Promise((resolve) => {
      this.held.push(() => resolve(this.respondToBots(request)));
    });
  }

  private changeBindingState(
    request: Extract<BotConnectorSettingsRequest, { op: "bindings.state" }>,
  ): BotConnectorSettingsResult {
    const { bindingId, paused } = request.write;
    const { paused: _paused, ...running } = this.botDetails;
    this.botDetails = paused ? { ...running, paused } : running;
    const binding = this.bindingsOf(request.write).find(
      ({ id }) => id === bindingId,
    );
    return binding === undefined
      ? { kind: "not_found" }
      : { kind: "ok", answer: { op: request.op, binding } };
  }

  private createBinding(
    request: Extract<BotConnectorSettingsRequest, { op: "bindings.create" }>,
  ): BotConnectorSettingsResult {
    const outcome = this.nextBindingCreate;
    this.nextBindingCreate = null;
    if (outcome === "fail") return { kind: "unavailable" };
    const { binding } = request;
    const bot = this.bots.get(binding.provider) ?? 0;
    this.added = {
      bot,
      binding: { ...binding, paused: false, origin: "manual" },
    };
    this.setBots(binding.provider, bot + 1);
    if (outcome === "lose-answer") return { kind: "unavailable" };
    return {
      kind: "ok",
      answer: { op: request.op, binding: this.added.binding },
    };
  }

  private serviceOptions(
    request: Extract<BotConnectorSettingsRequest, { op: "options.list" }>,
  ): BotConnectorSettingsResult {
    if (request.query.scopeKind !== "service") return { kind: "not_found" };
    const later = request.query.cursor !== undefined;
    return {
      kind: "ok",
      answer: {
        op: request.op,
        page: {
          options: [
            ...(later
              ? this.pagerDutyOptions.later
              : this.pagerDutyOptions.first),
          ],
          nextCursor:
            !later && this.pagerDutyOptions.later.length > 0 ? "next" : null,
        },
      },
    };
  }

  respondToBots(
    request: BotConnectorSettingsRequest,
  ): BotConnectorSettingsResult {
    if (!this.countsBots) return { kind: "unavailable" };
    switch (request.op) {
      case "usage.list":
        return {
          kind: "ok",
          answer: { op: request.op, usage: this.usage(request.part) },
        };
      case "bots.list":
        return {
          kind: "ok",
          answer: {
            op: request.op,
            bots: this.editable.map(([title, taskTitle], bot) => ({
              taskId: `task-${String(bot)}`,
              botOwnerKey: `owner-${String(bot)}`,
              botChatId: `chat-${String(bot)}`,
              title,
              taskTitle,
            })),
          },
        };
      case "bindings.list": {
        const { added } = this;
        const mine = added?.binding.botChatId === request.bot.botChatId;
        return {
          kind: "ok",
          answer: {
            op: request.op,
            supportsPause: true,
            bindings: mine ? [added.binding] : this.bindingsOf(request.bot),
          },
        };
      }
      case "bindings.state":
        return this.changeBindingState(request);
      case "bindings.create":
        return this.createBinding(request);
      case "bindings.remove":
        this.added = null;
        this.setBots("pagerduty", (this.bots.get("pagerduty") ?? 1) - 1);
        return { kind: "ok", answer: { op: request.op } };
      case "received.list":
        return {
          kind: "ok",
          answer: {
            op: request.op,
            page: { received: this.received, next: null },
          },
        };
      case "gitlab.get":
        return {
          kind: "ok",
          answer: {
            op: request.op,
            gitlab: {
              connection: null,
              bot:
                this.gitlabBots[Number(request.bot.taskId.split("-")[1])] ??
                null,
            },
          },
        };
      case "counts.list":
        return {
          kind: "ok",
          answer: {
            op: request.op,
            counts: request.query.scopeKeys.map((scopeKey) => ({
              scopeKey,
              week: null,
              byLevel: null,
              open: OPEN_NOW,
            })),
          },
        };
      case "options.list":
        return this.serviceOptions(request);
      default:
        return { kind: "not_found" };
    }
  }

  /** What `botDetails` says a bot listens to, as its own list has it. */
  private bindingsOf(bot: ConnectorBotKey): ConnectorBindingDetails[] {
    const { taskId, botOwnerKey, botChatId } = bot;
    const { triggers = [], paused } = this.botDetails;
    return triggers.map(({ bindingId }) => ({
      taskId,
      botOwnerKey,
      botChatId,
      id: bindingId,
      environmentId: ENVIRONMENT_ID,
      provider: "sentry",
      installKey: this.installKey("sentry"),
      scopeKey: "all",
      triggers: [{ kind: "issue.created", parameters: {} }],
      createdByUserId: "u-1",
      createdAt: SAVED_AT,
      updatedAt: SAVED_AT,
      paused: paused === true,
      origin: "manual",
    }));
  }

  private countedBots(count: number) {
    return {
      complete: true as const,
      total: count,
      bots: Array.from({ length: count }, (_, bot) => ({
        taskId: `task-${String(bot)}`,
        botOwnerKey: `owner-${String(bot)}`,
        botChatId: `chat-${String(bot)}`,
        title:
          (bot === 0 ? this.firstBotName : null) ??
          (bot === this.added?.bot ? this.editable[bot][0] : null) ??
          ["Release bot", "Triage bot", "Support bot"][bot % 3],
        ...this.botDetails,
        ...(bot === this.added?.bot && {
          lastEvent: null,
          triggers: [
            { bindingId: this.added.binding.id, line: this.addedLine() },
          ],
        }),
      })),
    };
  }

  usage(part: "github" | "others"): ConnectorUsageResponse {
    return {
      environmentId: ENVIRONMENT_ID,
      installs: [
        ...[...this.bots].flatMap(([id, count]) =>
          id === "webhook" || (id === "github") !== (part === "github")
            ? []
            : [
                {
                  provider: EVENTS[id] ?? "github",
                  installKey: this.installKey(id),
                  ...(id in EVENTS && { ownershipGeneration: GENERATION }),
                  connectedBy:
                    this.connectedBy === null ? null : CONNECTOR_USER,
                  ...this.countedBots(count),
                },
              ],
        ),
        ...(part === "github" || this.teams === null
          ? []
          : [
              {
                provider: "teams" as const,
                installKey: TEAMS_OWN_APPS_USAGE_KEY,
                ...this.countedBots(0),
              },
            ]),
      ],
      ...(part === "others" && {
        webhooks: this.countedBots(this.bots.get("webhook") ?? 0),
      }),
    };
  }

  editableBots(): readonly ConnectorEditableBot[] {
    return ["Reviewer", "Release notes", "Triage"].map((title, bot) => ({
      taskId: `task-${String(bot)}`,
      botOwnerKey: `owner-${String(bot)}`,
      botChatId: `chat-${String(bot)}`,
      title,
      taskTitle: "",
    }));
  }

  /** Makes every `method /route` like this from now wait for `release`. */
  hold(request: string): void {
    this.holding = request;
  }

  release(): void {
    this.holding = null;
    for (const answer of this.held.splice(0)) answer();
  }

  heldCount(): number {
    return this.held.length;
  }

  private botMessages: { funny: boolean; revision: number } | null = null;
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
    const { pathname, searchParams } = new URL(request.url);
    if (!pathname.startsWith(ENVIRONMENT_PATH)) return null;
    const route = pathname.slice(ENVIRONMENT_PATH.length);
    if (route.startsWith("connector-returns/"))
      return this.respondToReturn(route.split("/").slice(1), request);
    if (request.method !== "GET")
      this.requests.push(`${request.method} ${route}`);
    if (route.startsWith(GITHUB_ROUTE))
      return this.answerGithub(route.slice(GITHUB_ROUTE.length));
    if (route === TEAMS_CONNECTION) return this.respondToTeams(request);
    if (route.startsWith(GITLAB_ROUTE))
      return this.gitlab.respond(
        request.method,
        route.slice(GITLAB_ROUTE.length),
        searchParams,
        request.body,
      );
    if (route === "items" && searchParams.get("kind") === "bot_messages") {
      const item = this.botMessagesItem();
      return jsonEnvironmentAnswer({ items: item === null ? [] : [item] });
    }
    if (request.method === "GET") return this.read(route);
    return this.writeService(route, request);
  }

  private writeService(
    route: string,
    request: EnvironmentTransportRequest,
  ): EnvironmentTransportAnswer | Promise<EnvironmentTransportAnswer> {
    if (route === "mcp-servers") return this.saveServer(request.body);
    if (route === "mcp-servers/check") return this.check(request.body);
    const removal = this.remove(request.method, route);
    if (removal !== null) return removal;
    const edited = this.edit(request.method, route, request.body);
    if (edited !== null) return edited;
    if (route === "connector-installs/sentry/request/renew") {
      this.links += 1;
      const approval: ConnectorApproval = {
        url: adminLink(this.links),
        endsAt: new Date(Date.now() + 24 * HOUR).toISOString(),
        yours: true,
      };
      this.change("sentry", { reason: "sentry_admin_requested", approval });
      return jsonEnvironmentAnswer({ approval });
    }
    if (route === "connector-installs/sentry/request/cancel") {
      if (this.service("sentry").events === "awaiting_approval") {
        this.change("sentry", {
          events: "disconnected",
          reason: null,
          approval: undefined,
        });
      }
      return jsonEnvironmentAnswer({});
    }
    if (route === "connector-services/pagerduty/webhook/switch-on") {
      if (this.webhookRefusal !== null)
        return {
          status: 403,
          text: JSON.stringify({
            code: "connector_provider_refused",
            reason: this.webhookRefusal,
          }),
        };
      this.change("pagerduty", { reason: null });
      return jsonEnvironmentAnswer({});
    }
    if (route === "items/bot_messages" && request.method === "PUT") {
      const { value } = z
        .object({ value: z.object({ funny: z.boolean() }) })
        .parse(request.body);
      const revision = (this.botMessages?.revision ?? 0) + 1;
      this.botMessages = { ...value, revision };
      return jsonEnvironmentAnswer({
        item: this.botMessagesItem(),
        replayed: false,
        revision,
      });
    }
    if (route === "items/mcp_server")
      return jsonEnvironmentAnswer({
        item: null,
        replayed: false,
        revision: 1,
      });
    return new Promise(() => undefined);
  }

  private answerGithub(
    operation: string,
  ): EnvironmentTransportAnswer | Promise<EnvironmentTransportAnswer> {
    const answer = this.answers.get(operation);
    return answer?.kind === "result"
      ? jsonEnvironmentAnswer(answer.result)
      : unanswered(answer);
  }

  /** A change of the connection is always the end of its request. */
  private respondToTeams(
    request: EnvironmentTransportRequest,
  ): EnvironmentTransportAnswer {
    if (this.teams === null) return { status: 404, text: "{}" };
    if (request.method === "POST")
      this.teams = { state: "not_connected", askName: null };
    return jsonEnvironmentAnswer({ teams: this.teams });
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
      case "mcp-servers":
        return jsonEnvironmentAnswer({
          servers: [
            ...[...this.services].flatMap(([id, service]) =>
              service.saved ? [this.serviceServer(id, service)] : [],
            ),
            ...this.customs.flatMap((server, index) =>
              this.removed.has(index) ? [] : [this.customServer(server, index)],
            ),
            ...this.accounts.flatMap((account) => this.githubServer(account)),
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
            ...this.accounts.flatMap(({ accountLogin, toolsServerId }) =>
              toolsServerId === null
                ? []
                : [this.item(githubKey(accountLogin), toolsServerId)],
            ),
          ],
        });
      case "members":
        return jsonEnvironmentAnswer({
          members: [
            {
              id: "seat-1",
              email: "",
              user: {
                id: CONNECTOR_USER,
                name: this.connectedBy,
                avatarUrl: null,
              },
              effectiveRole: "editor",
              linkedPlan: false,
              inviteState: "accepted",
              invitedAddress: null,
            },
          ],
          viewer: {
            effectiveRole: "editor",
            legacyRoleNoticeSeenAt: null,
            legacyMembers: [],
          },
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
        personLinked: this.signIn?.status === "linked",
        ...(this.signIn !== null && { signIn: this.signIn }),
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
        service.events === null ||
        (service.events === "disconnected" && service.reason === null)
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
                        statusReason: service.reason,
                        ...(service.approval !== undefined && {
                          approval: service.approval,
                        }),
                        ...(service.ended && { access: "ended" }),
                      },
                    ],
            },
      actionSnapshot,
      ...(id === "teams" && {
        teamsAddUrl: "https://teams.microsoft.com/l/app/fixture",
      }),
      ...(id === "linear" &&
        service.reason !== null && {
          linear: { workspaceUrlKey: "acme", adminWait: null },
        }),
      ...(id === "atlassian" &&
        this.jira !== null && { jiraBots: this.jira.summary() }),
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

  /** The tools of an account that has them, as Connect saves them. */
  private githubServer(account: GithubConnectorAccount) {
    const { accountLogin, toolsServerId } = account;
    if (toolsServerId === null) return [];
    const server = {
      name: githubKey(accountLogin),
      url: "https://api.githubcopilot.com/mcp/",
      command: null,
      args: [],
      authType: "PAT" as const,
      signedIn: true,
      on: true,
    };
    return [
      {
        ...this.customServer(server, 0),
        id: toolsServerId,
        managedGithub: {
          linkId: account.linkId,
          ownershipGeneration: account.ownershipGeneration,
          revision: account.revision,
          nativeKey: server.name,
          accountLogin: accountLogin ?? "github",
        },
      },
    ];
  }

  private botMessagesItem() {
    if (this.botMessages === null) return null;
    return {
      kind: "bot_messages",
      key: "messages",
      os: null,
      value: { funny: this.botMessages.funny },
      revision: this.botMessages.revision,
      updatedAt: 1,
      writtenBy: { source: "live", hostId: null, hostName: null },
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
        providers: [
          "github",
          "mcp",
          ...Object.entries(EVENTS).flatMap(([id, provider]) =>
            this.service(id).events === null ? [] : [provider],
          ),
        ],
        fixedMcpCatalogueIds: CONNECTOR_CATALOGUE.filter(
          (entry) => entry.signIn === "browser_fixed_client",
        ).map((entry) => entry.id),
        continuesToEvents: this.oneTrip,
        discordBots: true,
        teamsOwnApps: this.teams !== null,
      });
    const [subject, operation] = route;
    this.requests.push(operation);
    const body = Object.fromEntries(Object.entries(request.body ?? {}));
    const attemptId = String(body.attemptId ?? subject);
    if (operation === "prepare") {
      this.prepares.push({ provider: subject, selection: body.selection });
      this.attempts.set(attemptId, subject);
      return jsonEnvironmentAnswer({
        attemptId,
        expiresAtMs: Date.now() + HOUR,
      });
    }
    const answer = this.answers.get(operation);
    if (answer !== undefined && answer.kind !== "result")
      return unanswered(answer);
    if (operation === "relaunch") this.phase += 1;
    const result =
      this.endOf(operation, attemptId) ??
      answer?.result ??
      this.usualResult(operation, this.attempts.get(attemptId) ?? "mcp");
    this.follow(result, this.attempts.get(attemptId));
    return jsonEnvironmentAnswer({
      attemptId,
      phaseId: `${PHASE}${String(this.phase)}`,
      expiresAtMs: Date.now() + HOUR,
      result,
    });
  }

  private endOf(
    operation: string,
    attemptId: string,
  ): Readonly<Record<string, unknown>> | undefined {
    if (operation === "redeem") this.onCode?.();
    else if (operation !== "status") return undefined;
    return this.ended.get(attemptId);
  }

  /** Once Sentry's admin has to approve, the list's reads say so. */
  private follow(
    result: Readonly<Record<string, unknown>>,
    provider: string | undefined,
  ): void {
    if (result.kind !== "awaiting_approval" || provider === "github") return;
    this.askSentryAdmin("sentry_admin_requested", "Acme", {
      yours: true,
      endsInMs: 24 * HOUR,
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

function adminLink(index: number): string {
  return `https://platform.example.test/sentry/approve/${String(index).repeat(43)}`;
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
