import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import type { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { ConnectorPageRunner } from "./connector-page-runner";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";

/**
 * The answers of a bot's Sentry triggers for `?settings-triggers=<scene>`:
 * `normal`, `projects-loading`, `projects-failed`, `projects-held` (their
 * reads wait for `answerProjects`), `rules-loading`,
 * `rules-failed` (both only after the list's first read), `rules-unsent`,
 * `rules-same-name` (two alerts of one name, in two projects),
 * `counting` (only All projects and the first project ever get a number),
 * `save-failed`, `stored`, `many-projects` and `github-events` (GitHub alone,
 * with every event it offers). `&settings-triggers-long` gives a project and a
 * rule 120-character names.
 *
 * The list's own scenes hold what a press changes: `listed` (one by hand on
 * every project, one from chat), `listed-worker` (both for the bot's worker),
 * `listed-rule-gone`, `listed-lost` (the service has no account any more),
 * `listed-services` (Sentry beside GitHub and Linear) and `listed-refused`
 * (no press is saved).
 */

const INSTALL_KEY = "55555555-5555-4555-8555-555555555555";
const ENVIRONMENT_ID = "77777777-7777-4777-8777-777777777777";
const STAMP = "2026-12-12T08:30:00.000Z";
const PAGE_SIZE = 20;
const GITHUB_KEY = "12345678";
const LONG_NAME = "payments-reconciliation-and-settlement-".repeat(4);
const BY_LEVEL = { fatal: 9, error: 58, warning: 48, info: 70, debug: 27 };
const WEEKS: Readonly<Record<string, number>> = {
  all: 212,
  "project:1": 96,
  "project:2": 41,
  "project:3": 52,
  "project:4": 23,
};

function event(kind: string, label: string, parameter: string) {
  return {
    kind,
    label,
    sender: "system" as const,
    requiresExistingConversation: false,
    addressesBot: false,
    parameters: [
      { key: parameter, type: "string-list" as const, required: false },
    ],
  };
}

const DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "sentry",
  bindingSchema: {
    triggers: [
      event("issue.created", "Issue created", "levels"),
      event("issue.regressed", "Issue regressed", "levels"),
      event("issue.resolved", "Issue resolved", "levels"),
      event("issue.assigned", "Issue assigned", "levels"),
      event("alert.triggered", "Alert triggered", "rules"),
    ],
    scopeKinds: ["project", "all"],
  },
  installs: [{ installKey: INSTALL_KEY, accountDisplayName: null }],
};

const GITHUB: ConnectorTriggerDescriptor = {
  provider: "github",
  bindingSchema: {
    triggers: [
      event("pull_request.opened", "Pull request opened", "branches"),
      event("push", "Push", "branches"),
    ],
    scopeKinds: ["repo"],
  },
  installs: [{ installKey: GITHUB_KEY, accountDisplayName: "acme" }],
};

/** GitHub with every event it offers, the longest list of any service. */
const GITHUB_EVENTS: ConnectorTriggerDescriptor = {
  ...GITHUB,
  bindingSchema: {
    triggers: [
      ["pull_request_opened", "Pull request opened"],
      ["pull_request_updated", "Pull request updated"],
      ["pull_request_merged", "Pull request merged"],
      ["pull_request_closed", "Pull request closed"],
      ["review_requested", "Review requested"],
      ["review_submitted", "Review submitted"],
      ["issue_opened", "Issue opened"],
      ["issue_assigned", "Issue assigned"],
      ["issue_labeled", "Issue labeled"],
      ["check_run_failed", "Check run failed"],
      ["check_suite_failed", "Check suite failed"],
    ].map(([kind, label]) => ({
      ...event(kind, label, "branches"),
      parameters: [],
    })),
    scopeKinds: ["repo", "all"],
  },
};

const LINEAR: ConnectorTriggerDescriptor = {
  provider: "linear",
  bindingSchema: {
    triggers: [event("issue.created", "Issue created", "labels")],
    scopeKinds: ["team", "all"],
  },
  installs: [],
};

function descriptorsOf(scene: string): readonly ConnectorTriggerDescriptor[] {
  if (scene === "listed-lost") return [{ ...DESCRIPTOR, installs: [] }];
  if (scene === "github-events") return [GITHUB_EVENTS];
  return scene === "listed-services"
    ? [DESCRIPTOR, GITHUB, LINEAR]
    : [DESCRIPTOR];
}

/** The environment's connector list, where the form reads the account's name. */
const CONNECTOR_SERVICES = {
  connectors: [
    {
      catalogueId: "sentry",
      tools: null,
      events: {
        status: "connected",
        installs: [
          {
            id: INSTALL_KEY,
            environmentId: ENVIRONMENT_ID,
            provider: "sentry",
            vendorAccountId: "acme",
            vendorAccountLabel: "Acme",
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
          ownershipGeneration: "88888888-8888-4888-8888-888888888888",
          credentialRevision: 1,
        },
      },
    },
  ],
};

/** PagerDuty's own test reached the environment's webhook at 13:58. */
const PAGERDUTY_WEBHOOK = {
  installKey: "99999999-9999-4999-8999-999999999999",
  ownershipGeneration: "88888888-8888-4888-8888-888888888888",
  state: "on",
  testAskedAt: null,
  testArrivedAt: new Date(new Date().setHours(13, 58, 0, 0)).toISOString(),
};

function connectorAnswer(path: string): object | null {
  if (path.endsWith("/connector-services")) return CONNECTOR_SERVICES;
  return path.endsWith("/pagerduty/webhook") ? PAGERDUTY_WEBHOOK : null;
}

/** A signed-in runner whose one environment is the person's own. */
class TriggerRunner extends ConnectorPageRunner {
  constructor(hostId: string) {
    super({
      // The computer the bot runs on: the form asks it whose it is.
      localHost: {
        hostId,
        websocketUrl: "ws://127.0.0.1:9/rpc",
        version: "0.0.0-fixture",
        pid: 1,
        systemHostName: "fixture",
        displayName: "This computer",
        availability: "available",
      },
      environments: [],
      onRequest: ({ url }) => {
        const answer = connectorAnswer(new URL(url).pathname);
        return answer && { status: 200, text: JSON.stringify(answer) };
      },
      answerBots: () => Promise.resolve({ kind: "unavailable" }),
    });
  }

  override listEnvironments(): Promise<EnvironmentDirectoryResult> {
    return Promise.resolve({
      kind: "ok",
      list: {
        environments: [
          {
            environmentId: ENVIRONMENT_ID,
            ownerKind: "user",
            ownerId: "fixture-viewer",
            roomId: "fixture-room",
            label: "Personal",
            effectiveRole: "owner",
            kind: "personal",
            hostCount: 1,
            providerHandle: null,
          },
        ],
      },
    });
  }
}

/** Signs the runner in, so the page's reads of the server go through it. */
export function signInTriggerRunner(hostId: string): MockRunnerHost {
  const runner = new TriggerRunner(hostId);
  void runner.signInFixture();
  return runner;
}

function projects(scene: string, long: boolean) {
  const names =
    scene === "many-projects"
      ? Array.from(
          { length: 60 },
          (_, index) => `service-${String(index + 1).padStart(2, "0")}`,
        )
      : ["api", "checkout-web", "mobile", "payments"];
  if (long) names[0] = LONG_NAME.slice(0, 120);
  return names.map((label, index) => ({
    key: `project:${String(index + 1)}`,
    label,
  }));
}

/** Two alerts of one name, told apart only by their project, and one alone. */
const SAME_NAME_RULES = (
  [
    ["id:1", "Send a notification for high priority issues", "backend", true],
    [
      "id:2",
      "Send a notification for high priority issues",
      "web-checkout-frontend",
      false,
    ],
    ["id:3", "Checkout error spike", "backend", true],
  ] as const
).map(([key, label, project, sendsToTraycer], index) => ({
  key,
  label,
  sendsToTraycer,
  projects: [{ key: `project:${String(index + 1)}`, name: project }],
}));

function rules(scene: string, long: boolean) {
  if (scene === "rules-same-name") return SAME_NAME_RULES;
  return [
    long ? LONG_NAME.slice(0, 120) : "Checkout error spike",
    "Payment failures",
    "Slow transactions",
  ].map((label, index) => ({
    key: `id:${String(index + 1)}`,
    label,
    sendsToTraycer: index === 0 && scene !== "rules-unsent",
  }));
}

export function triggerFormWorld(input: {
  readonly scene: string;
  readonly long: boolean;
  readonly botKey: {
    readonly taskId: string;
    readonly botOwnerKey: string;
    readonly botChatId: string;
  };
  readonly viewerId: string;
  /** Who made the list's triggers, and the worker of the bot that gets them. */
  readonly authorId: string;
  readonly workerId: string;
}) {
  const { scene, long, botKey } = input;
  const countRequests: Array<{ want: string; scopeKeys: readonly string[] }> =
    [];
  let ruleReads = 0;
  let projectsOutcome: "listed" | "failed" | null =
    scene === "projects-held" ? null : "listed";
  let heldProjects: Array<() => void> = [];
  const stored: ConnectorBindingDetails = {
    ...botKey,
    id: "66666666-6666-4666-8666-666666666666",
    provider: "sentry",
    installKey: INSTALL_KEY,
    scopeKey: "all",
    triggers: [{ kind: "issue.created", parameters: {} }],
    createdByUserId: input.viewerId,
    createdAt: STAMP,
    updatedAt: STAMP,
    paused: false,
    origin: "manual",
  };
  const byAuthor = {
    ...stored,
    createdByUserId: input.authorId,
    receiverChatId: scene === "listed-worker" ? input.workerId : null,
  };
  const all: ConnectorBindingDetails =
    scene === "listed-rule-gone"
      ? {
          ...byAuthor,
          triggers: [
            { kind: "alert.triggered", parameters: { rules: ["Old rule"] } },
          ],
        }
      : byAuthor;
  const fromChat: ConnectorBindingDetails = {
    ...byAuthor,
    id: "99999999-9999-4999-8999-999999999999",
    scopeKey: "project:2",
    triggers: [{ kind: "issue.created", parameters: { levels: ["fatal"] } }],
    origin: "chat",
  };
  const repository: ConnectorBindingDetails = {
    ...byAuthor,
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    provider: "github",
    installKey: GITHUB_KEY,
    scopeKey: "repo:1",
    triggers: [
      { kind: "pull_request.opened", parameters: {} },
      { kind: "push", parameters: { branches: ["main"] } },
    ],
  };
  const removed = new Map<string, ConnectorBindingDetails>();
  let rows: readonly ConnectorBindingDetails[] = !scene.startsWith("listed")
    ? []
    : [all, fromChat, ...(scene === "listed-services" ? [repository] : [])];
  if (scene === "stored") rows = [stored];

  const rowsAnswer = (
    request: BotConnectorSettingsRequest,
  ): BotConnectorSettingsResult | null => {
    if (request.op === "bindings.list")
      return {
        kind: "ok",
        answer: { op: request.op, bindings: [...rows], supportsPause: true },
      };
    if (
      request.op !== "bindings.state" &&
      request.op !== "bindings.remove" &&
      request.op !== "bindings.restore"
    )
      return null;
    if (scene === "listed-refused") return { kind: "unavailable" };
    if (request.op === "bindings.remove") {
      const { bindingId } = request.query;
      const row = rows.find(({ id }) => id === bindingId);
      if (row !== undefined) removed.set(bindingId, row);
      rows = rows.filter(({ id }) => id !== bindingId);
      return { kind: "ok", answer: { op: request.op, restorable: true } };
    }
    const { bindingId } = request.write;
    const row =
      rows.find(({ id }) => id === bindingId) ?? removed.get(bindingId);
    if (row === undefined) return { kind: "not_found" };
    const binding =
      request.op === "bindings.state"
        ? { ...row, paused: request.write.paused }
        : row;
    rows = rows.some(({ id }) => id === bindingId)
      ? rows.map((entry) => (entry.id === bindingId ? binding : entry))
      : [binding, ...rows];
    return { kind: "ok", answer: { op: request.op, binding } };
  };

  const options = (
    scopeKind: string,
    cursor: string | undefined,
  ): Promise<BotConnectorSettingsResult> => {
    if (scopeKind === "repo")
      return Promise.resolve({
        kind: "ok",
        answer: {
          op: "options.list",
          page: {
            options: [{ key: "repo:1", label: "acme/checkout-web" }],
            nextCursor: null,
          },
        },
      });
    if (scopeKind === "alert") {
      ruleReads += 1;
      if (ruleReads > 1 && scene === "rules-loading")
        return new Promise(() => undefined);
      if (ruleReads > 1 && scene === "rules-failed")
        return Promise.resolve({ kind: "unavailable" });
      return Promise.resolve({
        kind: "ok",
        answer: {
          op: "options.list",
          page: {
            options: rules(scene, long),
            nextCursor: null,
            manageUrl: "https://acme.sentry.io/issues/alerts/",
          },
        },
      });
    }
    if (scene === "projects-loading") return new Promise(() => undefined);
    if (projectsOutcome === null)
      return new Promise<void>((resolve) => heldProjects.push(resolve)).then(
        () => options(scopeKind, cursor),
      );
    if (scene === "projects-failed" || projectsOutcome === "failed")
      return Promise.resolve({ kind: "unavailable" });
    const listed = projects(scene, long);
    const start = cursor === undefined ? 0 : Number(cursor);
    const end = start + PAGE_SIZE;
    return Promise.resolve({
      kind: "ok",
      answer: {
        op: "options.list",
        page: {
          options: listed.slice(start, end),
          nextCursor: end < listed.length ? String(end) : null,
        },
      },
    });
  };

  return {
    countRequests: () => [...countRequests],
    /** Settles the held reads of the projects, and each later one; null holds them. */
    answerProjects(outcome: "listed" | "failed" | null): void {
      projectsOutcome = outcome;
      if (outcome === null) return;
      const held = heldProjects;
      heldProjects = [];
      for (const settle of held) settle();
    },
    /** Null for a request the Sentry world has no say in. */
    answer(
      request: BotConnectorSettingsRequest,
    ): Promise<BotConnectorSettingsResult> | null {
      const listed = rowsAnswer(request);
      if (listed !== null) return Promise.resolve(listed);
      switch (request.op) {
        case "descriptors.list":
          return Promise.resolve({
            kind: "ok",
            answer: {
              op: request.op,
              descriptors: { providers: [...descriptorsOf(scene)] },
            },
          });
        case "options.list":
          return options(request.query.scopeKind, request.query.cursor);
        case "counts.list": {
          const { want, scopeKeys } = request.query;
          countRequests.push({ want, scopeKeys });
          if (
            scene === "counting" &&
            scopeKeys.some((key) => key !== "all" && key !== "project:1")
          )
            return new Promise(() => undefined);
          return Promise.resolve({
            kind: "ok",
            answer: {
              op: request.op,
              counts: scopeKeys.map((scopeKey) => ({
                scopeKey,
                week:
                  want === "week"
                    ? (WEEKS[scopeKey] ?? Number(scopeKey.split(":")[1]))
                    : null,
                byLevel: want === "levels" ? BY_LEVEL : null,
                open: null,
              })),
            },
          });
        }
        case "bindings.create":
        case "bindings.update":
          return Promise.resolve(
            scene === "save-failed"
              ? { kind: "unavailable" }
              : {
                  kind: "ok",
                  answer: {
                    op: request.op,
                    binding: {
                      ...request.binding,
                      paused: false,
                      origin: "manual",
                    },
                  },
                },
          );
        default:
          return null;
      }
    },
  };
}
