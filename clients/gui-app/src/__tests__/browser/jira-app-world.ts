import {
  jiraAppRefusalSchema,
  type JiraAppBotsResponse,
  type JiraAppState,
} from "@traycer/protocol/environment/connector-jira-app";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";

export const JIRA_APP_KEY = "66666666-6666-4666-8666-666666666666";
const INSTALL_URL =
  "https://developer.atlassian.com/console/install/77777777-7777-4777-8777-777777777777?signature=fixture&product=jira";
const SITE_URL = "https://acme.atlassian.net";

function connected(name: string): JiraAppState {
  return {
    state: "connected",
    installKey: JIRA_APP_KEY,
    name,
    siteUrl: SITE_URL,
    manageUrl:
      "https://admin.atlassian.com/s/cloud-1/user-connected-apps/tab/installed",
  };
}

/** A bot in Jira by the name a page's address gives: a state, or a refusal. */
export function jiraAppOf(name: string | null, bot: string): JiraAppState {
  const refusal = jiraAppRefusalSchema.safeParse(name);
  if (refusal.success) return { state: "none", refusal: refusal.data };
  const waiting = { installKey: JIRA_APP_KEY, url: INSTALL_URL };
  switch (name) {
    case "none":
      return { state: "none", refusal: null };
    case "creating":
      return { state: "creating", installKey: JIRA_APP_KEY };
    case "install":
      return { state: "install", ...waiting };
    case "confirm":
      return { state: "confirm", ...waiting, siteUrls: [SITE_URL] };
    case "confirm-several":
      return {
        state: "confirm",
        ...waiting,
        siteUrls: [SITE_URL, "https://acme-labs.atlassian.net"],
      };
    case "connected":
      return connected(bot);
    default:
      return { state: "unavailable" };
  }
}

type JiraAppBot = JiraAppBotsResponse["bots"][number];

/** An environment's bots in Jira, moved as the server would move them. */
export class JiraAppWorld {
  readonly bots: JiraAppBot[] = ["Reviewer", "Triage"].map((title, index) => ({
    taskId: "task-1",
    botOwnerKey: `owner-${String(index)}`,
    botChatId: `chat-${String(index)}`,
    title,
    canEdit: true,
    jiraApp: jiraAppOf("none", title),
  }));

  /** What the next Connect answers; "creating" never answers. */
  connectAnswers = "install";

  move(title: string, state: string): void {
    const bot = this.bots.find((entry) => entry.title === title);
    if (bot === undefined) throw new Error(`no bot ${title}`);
    bot.jiraApp = jiraAppOf(state, title);
  }

  /** What Atlassian's row carries. */
  summary(): { readonly count: number; readonly siteUrls: readonly string[] } {
    const count = this.bots.filter(
      ({ jiraApp }) => jiraApp.state === "connected",
    ).length;
    return { count, siteUrls: count === 0 ? [] : [SITE_URL] };
  }

  private bot(key: ConnectorBotKey): JiraAppBot {
    const bot = this.bots.find(({ botChatId }) => botChatId === key.botChatId);
    if (bot === undefined) throw new Error(`no bot ${key.botChatId}`);
    return bot;
  }

  /** Null for a request that isn't about a bot in Jira. */
  answer(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> | null {
    switch (request.op) {
      case "jira-apps.list":
        return Promise.resolve({
          kind: "ok",
          answer: {
            op: request.op,
            available: true,
            // What moves later must not change an answer already given.
            bots: structuredClone(this.bots),
          },
        });
      case "jira-app.get":
        return Promise.resolve({
          kind: "ok",
          answer: { op: request.op, jiraApp: this.bot(request.bot).jiraApp },
        });
      case "jira-app.connect": {
        const bot = this.bot(request.bot);
        this.move(bot.title, this.connectAnswers);
        return bot.jiraApp.state === "creating"
          ? new Promise(() => undefined)
          : Promise.resolve({
              kind: "ok",
              answer: { op: request.op, jiraApp: bot.jiraApp },
            });
      }
      case "jira-app.confirm":
      case "jira-app.disconnect": {
        const bot = this.bot(request.write);
        this.move(
          bot.title,
          request.op === "jira-app.confirm" ? "connected" : "none",
        );
        return Promise.resolve({
          kind: "ok",
          answer: { op: request.op, jiraApp: bot.jiraApp },
        });
      }
      default:
        return null;
    }
  }
}
