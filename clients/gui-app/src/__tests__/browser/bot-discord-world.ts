import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorBotPeopleResponse } from "@traycer/protocol/environment/connector-bot-people";
import type { ConnectorPlacesResponse } from "@traycer/protocol/environment/connector-places";
import type {
  DiscordBot,
  DiscordBotAdd,
  DiscordBotAddResponse,
  DiscordBotRefusal,
  DiscordServer,
  DiscordServersResponse,
  DiscordWaitingBot,
} from "@traycer/protocol/environment/connector-discord-bots";
import type {
  ConnectorAttemptRecord,
  ConnectorReturnStore,
} from "@traycer-clients/shared/platform/connector-return";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  DISCORD_ADMIN_LINK_USER_PATH,
  type DiscordAdminLink,
} from "@traycer/protocol/environment/connector-discord-pages";
import { jsonEnvironmentAnswer } from "../../../__tests__/create-fake-runner-host";
import { ConnectorListWorld, ENVIRONMENT_ID } from "./connector-list-world";
import { ConnectorPageRunner } from "./connector-page-runner";

const INSTALLED: Readonly<Record<string, string>> = {
  "Acme HQ": "55555555-0000-4000-8000-00000000000a",
  "Acme Community": "55555555-0000-4000-8000-00000000000b",
};
const SERVER_IDS: Readonly<Record<string, string>> = {
  "Acme HQ": "1001",
  "Acme Community": "1002",
};
/** Somebody the bot was told to answer. */
const DAN_KIM: ConnectorBotPeopleResponse["people"][number] = {
  person: "D1",
  displayName: "Dan Kim",
  username: "dankim",
  answer: "yes",
  answeredAt: "2026-12-25T09:00:00.000Z",
  version: "v1",
};
/** What the sign-in service answers for a bot that waits for an admin. */
const ADMIN_LINK: DiscordAdminLink = {
  url: "https://platform.traycer.ai/discord/admin/link",
  message: "Please add our bot: https://platform.traycer.ai/discord/admin/link",
  expiresAtMs: Date.parse("2027-01-01T00:00:00.000Z"),
};
const WAITING_ID = "66666666-0000-4000-8000-000000000001";
const SINCE = new Date();
SINCE.setHours(11, 2, 0, 0);

function serverNamed(name: string): DiscordServer {
  return {
    serverId: SERVER_IDS[name],
    name,
    state: "connected",
    install: {
      installKey: INSTALLED[name],
      ownershipGeneration: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      credentialRevision: 1,
    },
    openUrl: `https://discord.com/channels/${SERVER_IDS[name]}`,
    reconnectingSince: null,
    answersAsTraycer: false,
    bots: [],
    botCount: 0,
  };
}

/**
 * One bot in Discord as its server holds it, with the real way there and back.
 * `scene` names the state a page starts in; see `#start`.
 */
export class BotDiscordWorld {
  readonly #connectors = new ConnectorListWorld();
  readonly #opened: string[] = [];
  readonly #bot: ConnectorBotKey;
  readonly #title: string;
  #servers: DiscordServer[] = [];
  #waiting: DiscordWaitingBot[] = [];
  #readsAllMessages = true;
  #unread = false;
  #people = false;
  #waits = 0;
  /** The server that the next finished trip adds. */
  #approved: string | null = null;
  readonly runner: ConnectorPageRunner;

  constructor(scene: string, bot: ConnectorBotKey, title: string) {
    this.#bot = bot;
    this.#title = title;
    this.#start(scene);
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
    const base = new ConnectorPageRunner({
      environments: [],
      localHost: null,
      onRequest: (request) =>
        new URL(request.url).pathname === DISCORD_ADMIN_LINK_USER_PATH
          ? jsonEnvironmentAnswer(ADMIN_LINK)
          : this.#connectors.respond(request),
      answerBots: () => Promise.resolve({ kind: "unavailable" }),
    });
    this.runner = new Proxy<ConnectorPageRunner>(base, {
      get: (target, property) => {
        switch (property) {
          case "connectorReturnStore":
            return store;
          case "connectorReturnScheme":
            return "traycer-dev";
          case "onConnectorReturn":
            return () => ({ dispose: () => undefined });
          case "openExternalLink":
            return (url: string): Promise<void> => {
              this.#opened.push(url);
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
  }

  opened(): readonly string[] {
    return this.#opened;
  }

  /** The second server changes while the bot stays in Acme HQ. */
  setCommunityBot(state: "permission" | "lost"): void {
    const server = serverNamed("Acme Community");
    this.#servers = [
      ...this.#servers.filter((item) => item.serverId !== server.serverId),
      server,
    ];
    this.#join(
      server.name,
      state === "lost"
        ? { state }
        : {
            state: "adding",
            refusal: {
              kind: "needs_permission",
              serverName: server.name,
              install: server.install,
            },
          },
    );
  }

  /** Ends the open trip with Traycer in `name`, as Discord's page would. */
  approve(name: string): void {
    this.#approved = name;
    this.#servers = [...this.#servers, serverNamed(name)];
    this.#connectors.finish("discord", name, 0);
  }

  answer(
    request: BotConnectorSettingsRequest,
  ): BotConnectorSettingsResult | null {
    switch (request.op) {
      case "discord.servers":
        if (this.#unread) return { kind: "unavailable" };
        return {
          kind: "ok",
          answer: { op: request.op, discord: this.#read() },
        };
      case "discord.add":
        return {
          kind: "ok",
          answer: { op: request.op, added: this.#add(request.write) },
        };
      case "discord.remove": {
        const { id } = request.write;
        this.#waiting = this.#waiting.filter((wait) => wait.id !== id);
        this.#servers = this.#servers.map((server) => ({
          ...server,
          bots: server.bots.filter((bot) => bot.id !== id),
        }));
        return { kind: "ok", answer: { op: request.op, state: "ended" } };
      }
      case "places.list":
        return request.query.provider === "discord"
          ? {
              kind: "ok",
              answer: { op: request.op, page: this.#places() },
            }
          : null;
      case "people.list":
        return this.#people && request.query.provider === "discord"
          ? { kind: "ok", answer: { op: request.op, people: [DAN_KIM] } }
          : null;
      // Slack's row reads "Loading" until this is answered.
      case "chat-services.list":
        return { kind: "ok", answer: { op: request.op, services: null } };
      default:
        return null;
    }
  }

  /** What the bot hears in a server, as its panel lists it. */
  #places(): ConnectorPlacesResponse {
    const all = this.#readsAllMessages;
    return {
      places: [
        {
          place: "1",
          thread: null,
          name: "#alerts",
          kind: "public",
          inPlace: null,
          level: all ? "everything" : "mentions",
          receiverChatId: "bot-row-idle-worker",
          posts: all ? { count: 214, more: false } : null,
          setBy: null,
          updatedAt: SINCE.toISOString(),
        },
      ],
      threads: [
        {
          place: "2",
          thread: "3",
          name: "why does the checkout test fail on staging?",
          kind: "public",
          inPlace: "#web",
          level: all ? "everything" : "mentions",
          receiverChatId: null,
          posts: null,
          setBy: null,
          updatedAt: SINCE.toISOString(),
        },
      ],
      counts: { places: 6, threads: 2 },
      levels: all
        ? {
            place: ["everything", "mentions"],
            thread: ["everything", "mentions"],
          }
        : { place: ["mentions"], thread: ["mentions"] },
      nextCursor: null,
    };
  }

  #read(): DiscordServersResponse {
    return {
      environmentId: ENVIRONMENT_ID,
      servers: this.#servers,
      waiting: this.#waiting,
      readsAllMessages: this.#readsAllMessages,
    };
  }

  #botIn(serverName: string, over: Partial<DiscordBot>): DiscordBot {
    return {
      ...this.#bot,
      id: `77777777-0000-4000-8000-00000000${SERVER_IDS[serverName]}`,
      title: this.#title,
      canEdit: true,
      state: "live",
      name: this.#title,
      refusal: null,
      ...over,
    };
  }

  #join(serverName: string, over: Partial<DiscordBot>): DiscordBot {
    const bot = this.#botIn(serverName, over);
    this.#servers = this.#servers.map((server) =>
      server.name === serverName ? { ...server, bots: [bot] } : server,
    );
    return bot;
  }

  #add({ name, serverId, waitingId }: DiscordBotAdd): DiscordBotAddResponse {
    const known = this.#servers.find(
      (server) =>
        server.serverId === serverId ||
        (waitingId !== null && server.name === this.#approved),
    );
    if (known === undefined) {
      this.#waits += 1;
      return {
        kind: "install_needed",
        waitingId: `66666666-0000-4000-8000-00000001${String(this.#waits).padStart(4, "0")}`,
        install: null,
      };
    }
    this.#approved = null;
    this.#waiting = [];
    return {
      kind: "added",
      serverId: known.serverId,
      serverName: known.name,
      bot: this.#join(known.name, {
        ...(waitingId === null ? {} : { id: waitingId }),
        ...(name === null ? {} : { name }),
      }),
    };
  }

  #waitsForAdmin(): DiscordWaitingBot {
    return {
      ...this.#bot,
      id: WAITING_ID,
      title: this.#title,
      canEdit: true,
      for: "admin",
    };
  }

  #start(scene: string): void {
    const acme = serverNamed("Acme HQ");
    const community = serverNamed("Acme Community");
    const { install, name: serverName } = acme;
    const refuse = (refusal: DiscordBotRefusal): void => {
      this.#join(acme.name, { state: "adding", refusal });
    };
    this.#servers = [acme];
    const scenes: Readonly<Record<string, () => void>> = {
      off: () => {
        this.#servers = [];
      },
      known: () => undefined,
      "two-known": () => {
        this.#servers = [acme, community];
      },
      on: () => {
        this.#join(acme.name, {});
      },
      people: () => {
        this.#people = true;
        this.#join(acme.name, {});
      },
      "mentions-only": () => {
        this.#readsAllMessages = false;
        this.#join(acme.name, {});
      },
      unread: () => {
        this.#unread = true;
      },
      removing: () => {
        this.#join(acme.name, { state: "removing" });
      },
      "on-two": () => {
        this.#servers = [acme, community];
        this.#join(acme.name, {});
        this.#join(community.name, {});
      },
      admin: () => {
        this.#servers = [];
        this.#waiting = [this.#waitsForAdmin()];
      },
      adding: () => {
        this.#join(acme.name, { state: "adding" });
      },
      "name-taken": () => {
        refuse({
          kind: "name_taken",
          name: this.#title,
          suggestion: `Acme ${this.#title}`,
          serverName,
        });
      },
      "name-taken-live": () => {
        this.#join(acme.name, {
          refusal: {
            kind: "name_taken",
            name: this.#title,
            suggestion: `Acme ${this.#title}`,
            serverName,
          },
        });
      },
      full: () => {
        refuse({ kind: "no_room", serverName });
      },
      "lost-then-permission": () => {
        this.#servers = [community, acme];
        this.#join(community.name, { state: "lost" });
        refuse({ kind: "needs_permission", serverName, install });
      },
      permission: () => {
        refuse({ kind: "needs_permission", serverName, install });
      },
      removed: () => {
        this.#join(acme.name, { state: "lost" });
      },
      reconnecting: () => {
        this.#servers = [{ ...acme, reconnectingSince: SINCE.toISOString() }];
        this.#join(acme.name, {});
      },
    };
    if (!Object.hasOwn(scenes, scene)) throw new Error(`no scene ${scene}`);
    scenes[scene]();
  }
}
