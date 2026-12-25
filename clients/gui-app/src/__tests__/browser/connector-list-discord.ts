import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type {
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { ConnectorEditableBot } from "@traycer/protocol/environment/connector-bot-settings";
import {
  DISCORD_ACCOUNT_USER_PATH,
  DISCORD_ADMIN_LINK_USER_PATH,
  type DiscordAccount,
} from "@traycer/protocol/environment/connector-discord-pages";
import type {
  DiscordBot,
  DiscordBotAdd,
  DiscordBotAddResponse,
  DiscordBotRefusal,
  DiscordServer,
  DiscordWaitingBot,
} from "@traycer/protocol/environment/connector-discord-bots";
import { usageBotKey } from "@traycer/protocol/environment/connector-usage";
import { jsonEnvironmentAnswer } from "../../../__tests__/create-fake-runner-host";

function numbered(prefix: string, index: number): string {
  return `${prefix}-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

const BOTS: readonly ConnectorEditableBot[] = [
  "Checkout Reviewer",
  "Release Notes",
  "Support Triage",
].map((title, index) => ({
  taskId: `task-${String(index)}`,
  botOwnerKey: `owner-${String(index)}`,
  botChatId: `chat-${String(index)}`,
  title,
  taskTitle: "Web app",
}));

function inServer(bot: ConnectorEditableBot, index: number): DiscordBot {
  const { taskId, botOwnerKey, botChatId, title } = bot;
  return {
    taskId,
    botOwnerKey,
    botChatId,
    title,
    id: numbered("77777777", index + 1),
    canEdit: true,
    state: "live",
    name: title,
    refusal: null,
  };
}

/** Discord as the server knows it: Traycer's servers there, and who waits. */
export class ConnectorListDiscord {
  /** False on a server that puts no bots into Discord servers. */
  served = false;
  bots: readonly ConnectorEditableBot[] = BOTS;
  /** The person's own account in Discord. */
  account: DiscordAccount = { linked: false, name: null };
  /** Discord takes its time with a disconnect. */
  slow = false;
  /** Discord refuses every later add for this reason. */
  refusal: DiscordBotRefusal["kind"] | null = null;
  readonly calls: string[] = [];
  private servers: readonly DiscordServer[] = [];
  /** Servers and waits ever made: an id is not given out again. */
  private joined = 0;
  private waited = 0;
  private waiting: readonly DiscordWaitingBot[] = [];
  private failing: string | null = null;
  /** The server that the last finished page put Traycer into. */
  private installed: string | null = null;

  /** Puts Traycer into a server, with this many of the bots. */
  join(name: string, bots: number, change: Partial<DiscordServer>): void {
    this.served = true;
    const index = ++this.joined;
    this.servers = [
      ...this.servers,
      {
        serverId: `90000000000000000${String(index)}`,
        name,
        state: "connected",
        install: {
          installKey: numbered("66666666", index),
          ownershipGeneration: numbered("88888888", index),
          credentialRevision: 1,
        },
        openUrl: `https://discord.com/channels/90000000000000000${String(index)}`,
        reconnectingSince: null,
        answersAsTraycer: false,
        bots: BOTS.slice(0, bots).map(inServer),
        botCount: bots,
        ...change,
      },
    ];
  }

  /** Takes Traycer's server out of the list, as if another page had. */
  forget(name: string): void {
    this.servers = this.servers.filter((server) => server.name !== name);
  }

  /** A bot that a server's admin has to let in, another one each time. */
  waitForAdmin(): void {
    this.served = true;
    this.waiting = [
      ...this.waiting,
      this.wait(BOTS[this.waiting.length], "admin"),
    ];
  }

  /** Fails every later call of this kind. */
  fail(op: string | null): void {
    this.failing = op;
  }

  /** Someone removed Traycer from the server, which costs it its bots. */
  lose(name: string): void {
    this.servers = this.servers.map((server) =>
      server.name === name
        ? {
            ...server,
            state: "removed",
            bots: server.bots.map((bot) => ({ ...bot, state: "lost" })),
            botCount: 0,
          }
        : server,
    );
  }

  /** Discord's page connected a server for the bot that waits. */
  finish(name: string): void {
    if (this.servers.some((server) => server.name === name))
      this.servers = this.servers.map((server) =>
        server.name === name ? { ...server, state: "connected" } : server,
      );
    else this.join(name, 0, {});
    this.installed = name;
  }

  private wait(
    bot: ConnectorEditableBot,
    whom: DiscordWaitingBot["for"],
  ): DiscordWaitingBot {
    const { taskId, botOwnerKey, botChatId, title } = bot;
    return {
      taskId,
      botOwnerKey,
      botChatId,
      title,
      id: numbered("99999999", ++this.waited),
      canEdit: true,
      for: whom,
    };
  }

  /** A wait that is cancelled, or a bot taken out of its server. */
  private remove(id: string): void {
    this.waiting = this.waiting.filter((wait) => wait.id !== id);
    this.servers = this.servers.map((server) => {
      const gone = server.bots.find((bot) => bot.id === id);
      if (gone === undefined) return server;
      return {
        ...server,
        bots: server.bots.filter((bot) => bot !== gone),
        // A bot that Discord refused was never counted.
        botCount: server.botCount - (gone.refusal === null ? 1 : 0),
      };
    });
  }

  private add(write: DiscordBotAdd): DiscordBotAddResponse {
    const key = usageBotKey({ ...write, title: "" });
    const index = BOTS.findIndex((bot) => usageBotKey(bot) === key);
    const server = this.servers.find(({ serverId, name }) =>
      write.waitingId === null
        ? serverId === write.serverId
        : name === this.installed,
    );
    if (server?.state !== "connected") {
      const { id } = this.wait(BOTS[index], "person");
      const install = server?.install ?? null;
      return { kind: "install_needed", waitingId: id, install };
    }
    const bot: DiscordBot = {
      ...inServer(BOTS[index], index),
      ...(this.refusal === null
        ? {}
        : { state: "adding", refusal: this.refused(BOTS[index], server) }),
    };
    this.waiting = this.waiting.filter(({ id }) => id !== write.waitingId);
    this.servers = this.servers.map((entry) =>
      entry === server
        ? {
            ...server,
            bots: [...server.bots.filter(({ id }) => id !== bot.id), bot],
            botCount: server.botCount + (bot.refusal === null ? 1 : 0),
          }
        : entry,
    );
    return {
      kind: "added",
      serverId: server.serverId,
      serverName: server.name,
      bot,
    };
  }

  private refused(
    { title }: ConnectorEditableBot,
    { name, install }: DiscordServer,
  ): DiscordBotRefusal {
    const serverName = name;
    switch (this.refusal) {
      case "name_taken":
        return {
          kind: this.refusal,
          serverName,
          name: title,
          suggestion: `${title} 2`,
        };
      case "needs_permission":
        return { kind: this.refusal, serverName, install };
      default:
        return { kind: "no_room", serverName };
    }
  }

  /** The sign-in service's part: the message to an admin, and the account. */
  respond({
    method,
    url,
  }: EnvironmentTransportRequest): EnvironmentTransportAnswer | null {
    const { pathname } = new URL(url);
    if (pathname === DISCORD_ACCOUNT_USER_PATH) {
      if (method === "DELETE") this.account = { linked: false, name: null };
      return jsonEnvironmentAnswer(this.account);
    }
    if (pathname !== DISCORD_ADMIN_LINK_USER_PATH) return null;
    const link = "https://traycer.invalid/discord/add/fixture";
    return jsonEnvironmentAnswer({
      url: link,
      message: `Can you add Traycer to our Discord server? ${link}`,
      expiresAtMs: Date.now() + 86_400_000,
    });
  }

  /** Null for what isn't Discord's to answer. */
  answer(
    request: BotConnectorSettingsRequest,
    environmentId: string,
  ): BotConnectorSettingsResult | null {
    // A server without Discord's bots has its own list of them.
    if (request.op === "bots.list" && !this.served) return null;
    if (request.op === "bots.list")
      return this.failing === request.op
        ? { kind: "unavailable" }
        : { kind: "ok", answer: { op: request.op, bots: this.bots } };
    if (!request.op.startsWith("discord.")) return null;
    if (request.op !== "discord.servers") this.calls.push(request.op);
    if (this.failing === request.op) return { kind: "unavailable" };
    switch (request.op) {
      case "discord.servers":
        return {
          kind: "ok",
          answer: {
            op: request.op,
            discord: this.served
              ? {
                  environmentId,
                  servers: [...this.servers],
                  waiting: [...this.waiting],
                  readsAllMessages: true,
                }
              : null,
          },
        };
      case "discord.add":
        return {
          kind: "ok",
          answer: { op: request.op, added: this.add(request.write) },
        };
      case "discord.remove":
        this.remove(request.write.id);
        return { kind: "ok", answer: { op: request.op, state: "ended" } };
      case "discord.disconnect": {
        if (this.slow)
          return { kind: "ok", answer: { op: request.op, state: "ending" } };
        const gone = request.write.installs.map((entry) => entry.installKey);
        this.servers = this.servers.filter(
          ({ install }) => !gone.includes(install.installKey),
        );
        return { kind: "ok", answer: { op: request.op, state: "ended" } };
      }
      default:
        return null;
    }
  }
}
