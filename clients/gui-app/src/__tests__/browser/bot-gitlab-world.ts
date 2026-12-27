import { z } from "zod";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorServiceAudience } from "@traycer/protocol/environment/connector-bot-audience";
import type { ConnectorBotPeopleResponse } from "@traycer/protocol/environment/connector-bot-people";
import type {
  BotChannel,
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorMentionChoice } from "@traycer/protocol/environment/connector-mentions";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import type { GitlabBotResponse } from "@traycer/protocol/environment/gitlab-bots";

/** `?settings-gitlab=<scene>`: how the bot stands on GitLab when its page loads. */
export const gitlabSceneSchema = z.enum([
  "add",
  "off",
  "adding",
  "add-down",
  "add-limit",
  "add-role",
  "channels",
  "many",
  "one",
  "paused",
  "gone",
  "add-some",
  "ended",
  "two-env",
  "hears",
  "who-list",
  "who-only",
  "who-refused",
]);
export type GitlabScene = z.infer<typeof gitlabSceneSchema>;

type Connection = NonNullable<GitlabBotResponse["connection"]>;
type Bot = NonNullable<GitlabBotResponse["bot"]>;

const INSTALL_KEY = "33333333-3333-4333-8333-333333333333";
const GITHUB_INSTALL_KEY = "22222222-2222-4222-8222-222222222222";
const STAMP = "2026-12-12T08:30:00.000Z";
const VERSION = "55555555-5555-4555-8555-555555555555";

const PROJECTS = ["web", "api", "mobile", "docs", "infra", "design"].map(
  (name, index) => ({ id: String(index + 1), label: `acme/${name}` }),
);

function projectId(label: string): string {
  const project = PROJECTS.find((entry) => entry.label === label);
  if (project === undefined) throw new Error(`no project ${label}`);
  return project.id;
}

function name(username: string, scope: "group" | "project", label: string) {
  return {
    username,
    scope,
    scopeId: scope === "group" ? "100" : projectId(label),
    scopeLabel: label,
    url: `https://gitlab.com/${label}`,
  };
}

function botOf(overrides: Partial<Bot>): Bot {
  return {
    state: "on",
    base: "reviewer",
    ending: "-acme",
    version: VERSION,
    names: [name("reviewer-acme", "group", "acme")],
    mentions: "all",
    missing: [],
    failure: null,
    ...overrides,
  };
}

function only(label: string, connected: boolean): Bot["mentions"] {
  return [{ projectId: projectId(label), label, connected }];
}

/** A bot with no account on GitLab yet. */
function unnamed(state: Bot["state"], failure: Bot["failure"]): Bot {
  return botOf({ state, version: null, names: [], failure });
}

function failed(
  reason: NonNullable<Bot["failure"]>["reason"],
  url: string | null,
): Bot {
  return unnamed("failed", { reason, groupLabel: "acme", url });
}

/** What adding the bot leaves behind, where it isn't on GitLab yet. */
const ADDED: Partial<Readonly<Record<GitlabScene, Bot>>> = {
  adding: unnamed("adding", null),
  "add-down": failed("down", null),
  "add-limit": failed("limit", "https://gitlab.com/groups/acme"),
  "add-role": failed("role", null),
};

const BOTS: Readonly<Record<GitlabScene, Bot | null>> = {
  add: null,
  off: null,
  adding: null,
  "add-down": null,
  "add-limit": null,
  "add-role": null,
  channels: botOf({}),
  many: botOf({
    ending: "-web",
    names: ["web", "api", "docs"].map((project) =>
      name(`reviewer-${project}`, "project", `acme/${project}`),
    ),
  }),
  one: botOf({ mentions: only("acme/web", true) }),
  paused: botOf({}),
  gone: botOf({ mentions: only("acme/docs", false) }),
  "add-some": botOf({
    missing: [
      {
        projectId: projectId("acme/infra"),
        label: "acme/infra",
        reason: "refused",
      },
    ],
  }),
  ended: botOf({}),
  "two-env": botOf({
    ending: "-acme-2",
    names: [name("reviewer-acme-2", "group", "acme")],
  }),
  hears: botOf({}),
  "who-list": botOf({}),
  "who-only": botOf({}),
  "who-refused": botOf({}),
};

function descriptor(
  provider: ConnectorTriggerDescriptor["provider"],
  narrowKind: "repo" | "project",
  installKeys: readonly string[],
  events: ReadonlyArray<{ readonly kind: string; readonly label: string }>,
): ConnectorTriggerDescriptor {
  return {
    provider,
    bindingSchema: {
      triggers: [
        {
          kind: "mention",
          label: "Mentioned",
          sender: "human",
          requiresExistingConversation: false,
          addressesBot: true,
          parameters: [],
        },
        ...events.map((event) => ({
          ...event,
          sender: "either" as const,
          requiresExistingConversation: false,
          addressesBot: false,
          parameters: [],
        })),
      ],
      scopeKinds: [narrowKind],
      mentionScope: { key: "all", label: "All", narrowKind },
    },
    installs: installKeys.map((installKey) => ({
      installKey,
      accountDisplayName: "acme",
    })),
  };
}

/** In the server's provider order. Jira isn't connected, so it has no install. */
const DESCRIPTORS: ConnectorTriggerDescriptor[] = [
  descriptor("github", "repo", [GITHUB_INSTALL_KEY], []),
  descriptor(
    "gitlab",
    "project",
    [INSTALL_KEY],
    [
      { kind: "merge_request.opened", label: "New merge requests" },
      {
        kind: "merge_request.updated",
        label: "New commits on a merge request",
      },
      { kind: "issue.opened", label: "New issues" },
      { kind: "pipeline.failed", label: "Failed pipelines" },
    ],
  ),
  descriptor("jira", "project", [], []),
];

const GITHUB_MENTION: ConnectorMentionChoice = {
  provider: "github",
  state: "everywhere",
  scopes: [],
  names: [
    {
      installKey: GITHUB_INSTALL_KEY,
      scopeKey: null,
      mentionName: "Reviewer",
      workspaceKey: "a".repeat(64),
      workspaceLabel: "acme",
      followsDisplayName: true,
    },
  ],
};

/** Slack is the bot's own app, so its entry here only offers that. */
const CHANNELS: BotChannel[] = [
  { provider: "slack", state: "not_connected" },
  { provider: "discord", state: "not_connected" },
  { provider: "teams", state: "not_connected" },
  { provider: "telegram", state: "not_connected" },
];

const DAN: ConnectorBotPeopleResponse["people"][number] = {
  person: "dan",
  displayName: "Dan Kim",
  username: "dankim",
  answer: "yes",
  answeredAt: "2026-12-25T09:00:00.000Z",
  version: "version-1",
};

/**
 * One bot's connector settings as the server holds them, for a bot that is also
 * on Slack and GitHub. A write moves them as the server would.
 */
export class BotGitlabWorld {
  private readonly connection: Connection | null;
  private readonly added: Bot | null;
  private bot: Bot | null;
  private bindings: ConnectorBindingDetails[];
  private readonly audience: ConnectorServiceAudience;
  private readonly people: ConnectorBotPeopleResponse["people"];
  /** The server keeps this person from who can message the bot. */
  private readonly refusesPeople: boolean;

  constructor(scene: GitlabScene, key: ConnectorBotKey) {
    this.connection =
      scene === "off"
        ? null
        : {
            installKey: INSTALL_KEY,
            state: scene === "ended" ? "ended" : "connected",
            account: "priya",
            projects: {
              all: false,
              count: PROJECTS.length,
              connected: PROJECTS,
            },
          };
    this.bot = BOTS[scene];
    this.added = ADDED[scene] ?? null;
    this.audience = scene === "who-only" ? "approved" : "anyone";
    this.people = scene === "who-list" ? [DAN] : [];
    this.refusesPeople = scene === "who-refused";
    const binding = (spec: {
      readonly index: number;
      readonly kind: string;
      readonly project: string;
      readonly paused: boolean;
      readonly receiverChatId: string | null;
    }): ConnectorBindingDetails => ({
      ...key,
      id: `66666666-6666-4666-8666-${String(spec.index).padStart(12, "0")}`,
      provider: "gitlab",
      installKey: INSTALL_KEY,
      scopeKey: `project:${projectId(spec.project)}`,
      triggers: [{ kind: spec.kind, parameters: {} }],
      createdByUserId: key.botOwnerKey,
      createdAt: STAMP,
      updatedAt: STAMP,
      paused: spec.paused,
      origin: "chat",
      receiverChatId: spec.receiverChatId,
    });
    this.bindings =
      scene === "hears" || scene === "paused"
        ? [
            binding({
              index: 1,
              kind: "merge_request.opened",
              project: "acme/web",
              paused: false,
              receiverChatId: null,
            }),
            binding({
              index: 2,
              kind: "pipeline.failed",
              project: "acme/infra",
              paused: scene === "paused",
              receiverChatId: "bot-row-idle-worker",
            }),
          ]
        : [];
  }

  /** Null for a call this world has no say in. */
  respond(
    request: BotConnectorSettingsRequest,
  ): BotConnectorSettingsResult | null {
    const gitlab = this.respondGitlab(request);
    if (gitlab !== null) return gitlab;
    switch (request.op) {
      case "options.list":
        return {
          kind: "ok",
          answer: {
            op: request.op,
            page: {
              options: PROJECTS.map(({ id, label }) => ({
                key: `project:${id}`,
                label,
              })),
              nextCursor: null,
            },
          },
        };
      case "bindings.list":
        return {
          kind: "ok",
          answer: {
            op: request.op,
            bindings: this.bindings,
            supportsPause: true,
          },
        };
      case "bindings.state": {
        const { bindingId, paused } = request.write;
        this.bindings = this.bindings.map((binding) =>
          binding.id === bindingId ? { ...binding, paused } : binding,
        );
        const binding = this.bindings.find(({ id }) => id === bindingId);
        return binding === undefined
          ? { kind: "not_found" }
          : { kind: "ok", answer: { op: request.op, binding } };
      }
      case "descriptors.list":
        return {
          kind: "ok",
          answer: {
            op: request.op,
            descriptors: { providers: DESCRIPTORS },
          },
        };
      case "mentions.list":
        return {
          kind: "ok",
          answer: {
            op: request.op,
            canEdit: true,
            mentions: [GITHUB_MENTION],
            waitingNames: [],
            githubRemoved: false,
            chatMentions: [],
          },
        };
      case "channels.list":
        return {
          kind: "ok",
          answer: { op: request.op, channels: CHANNELS },
        };
      case "service-audience.get":
        if (this.refusesPeople) return { kind: "not_found" };
        return {
          kind: "ok",
          answer: {
            op: request.op,
            audience: { audience: this.audience, updatedAt: null },
          },
        };
      case "people.list":
        if (this.refusesPeople) return { kind: "not_found" };
        return {
          kind: "ok",
          answer: { op: request.op, people: this.people },
        };
      default:
        return null;
    }
  }

  private respondGitlab(
    request: BotConnectorSettingsRequest,
  ): BotConnectorSettingsResult | null {
    switch (request.op) {
      case "service-name.get":
        return request.query.provider === "gitlab"
          ? { kind: "ok", answer: { op: request.op, name: null } }
          : null;
      case "gitlab.get":
        return this.gitlab(request.op);
      case "gitlab.add":
        this.bot = this.added;
        return this.gitlab(request.op);
      // Whatever is saved, somebody on GitLab has it already.
      case "gitlab.rename":
        return {
          kind: "gitlab_name_taken",
          username: `${request.write.base}${this.bot?.ending ?? ""}`,
        };
      case "gitlab.mentions": {
        const { scopes } = request.write;
        this.change({
          mentions:
            scopes === "all"
              ? "all"
              : PROJECTS.filter(({ id }) => scopes.includes(id)).map(
                  ({ id, label }) => ({
                    projectId: id,
                    label,
                    connected: true,
                  }),
                ),
        });
        return this.gitlab(request.op);
      }
      case "gitlab.remove":
        this.bot = null;
        this.bindings = [];
        return this.gitlab(request.op);
      default:
        return null;
    }
  }

  private change(change: Partial<Bot>): void {
    if (this.bot === null) throw new Error("the bot isn't on GitLab");
    this.bot = { ...this.bot, ...change };
  }

  private gitlab(
    op: "gitlab.get" | "gitlab.add" | "gitlab.mentions" | "gitlab.remove",
  ): BotConnectorSettingsResult {
    return {
      kind: "ok",
      answer: {
        op,
        gitlab: { connection: this.connection, bot: this.bot },
      },
    };
  }
}
