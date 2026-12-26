import { describe, expect, it } from "vitest";
import {
  discordBotAddSchema,
  discordServersResponseReaderSchema,
  discordServersResponseSchema,
} from "../connector-discord-bots";
import {
  discordAdminLinkForReturnReaderSchema,
  discordAdminLinkForReturnSchema,
} from "../connector-discord-pages";
import {
  connectorInstallCallbackResponseSchema,
  connectorInstallStartBodySchema,
} from "../connector-installs";
import { connectorReturnSelectionSchema } from "../connector-returns";

const waitingId = "0b7f6a3e-1f2d-4c5b-8a9e-6d7c8b9a0f1e";
const botKey = { taskId: "task-1", botOwnerKey: "user:1", botChatId: "chat-1" };
const install = {
  installKey: "4a1f0c52-6d3e-4b7a-9c8d-2e1f0a3b4c5d",
  ownershipGeneration: "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a",
  credentialRevision: 3,
};

describe("the bot an install is started for", () => {
  it("comes back with its whole name, however long its title is", () => {
    const discord = { waitingId, botName: "J".repeat(1_000) };
    const start = {
      actionSnapshot: { tools: null, install: null },
      discord,
    };
    expect(connectorInstallStartBodySchema.parse(start)).toEqual(start);
    const answer = {
      installKey: install.installKey,
      credentialRevision: 1,
      target: { kind: "personal" },
      discord: {
        serverId: "1100000000000000001",
        serverName: "Acme",
        ...discord,
      },
    };
    expect(connectorInstallCallbackResponseSchema.parse(answer)).toEqual(
      answer,
    );
  });

  const selection = {
    catalogueId: "discord",
    part: "events",
    offer: { tools: null, events: "disconnected" },
    actionSnapshot: { tools: null, install: null },
    serverId: null,
    discord: { waitingId, botName: "Juno" },
  };

  it("goes with Discord's events, for a first server and for one more", () => {
    for (const snapshot of [null, install]) {
      expect(
        connectorReturnSelectionSchema.safeParse({
          ...selection,
          actionSnapshot: { tools: null, install: snapshot },
        }).success,
      ).toBe(true);
    }
  });

  it("is refused for another service", () => {
    const linear = { ...selection, catalogueId: "linear" };
    expect(connectorReturnSelectionSchema.safeParse(linear).success).toBe(
      false,
    );
    expect(
      connectorReturnSelectionSchema.safeParse({
        ...linear,
        discord: undefined,
      }).success,
    ).toBe(true);
  });
});

describe("adding a bot to a server", () => {
  it("names a server, a waiting row or neither, never both", () => {
    const serverId = "1100000000000000001";
    const accepts = (at: {
      readonly serverId: string | null;
      readonly waitingId: string | null;
    }) =>
      discordBotAddSchema.safeParse({ ...botKey, ...at, name: null }).success;
    expect(accepts({ serverId, waitingId: null })).toBe(true);
    expect(accepts({ serverId: null, waitingId })).toBe(true);
    expect(accepts({ serverId: null, waitingId: null })).toBe(true);
    expect(accepts({ serverId, waitingId })).toBe(false);
  });
});

describe("answers of a later server", () => {
  const bot = {
    ...botKey,
    id: waitingId,
    title: "Juno",
    canEdit: true,
    state: "adding",
    name: "Juno",
    refusal: null,
  };
  const answer = {
    environmentId: "environment-1",
    servers: [
      {
        serverId: "1100000000000000001",
        name: "Acme",
        state: "connected",
        install,
        openUrl: "https://discord.com/channels/1100000000000000001",
        reconnectingSince: null,
        answersAsTraycer: false,
        bots: [bot],
        botCount: 1,
      },
    ],
    waiting: [],
    readsAllMessages: true,
  };

  it("keeps a bot whose refusal it doesn't know, without the reason", () => {
    expect(discordServersResponseSchema.parse(answer)).toEqual(answer);
    const [server] = answer.servers;
    const later = {
      ...answer,
      addedLater: 1,
      servers: [
        {
          ...server,
          addedLater: 1,
          bots: [{ ...bot, addedLater: 1, refusal: { kind: "a_later_one" } }],
        },
      ],
    };
    expect(discordServersResponseSchema.safeParse(later).success).toBe(false);
    expect(discordServersResponseReaderSchema.parse(later)).toEqual(answer);
  });

  it("reads a refusal it doesn't know as one to try again", () => {
    const later = { kind: "refused", code: "a_later_one" };
    expect(discordAdminLinkForReturnSchema.safeParse(later).success).toBe(
      false,
    );
    expect(discordAdminLinkForReturnReaderSchema.parse(later)).toEqual({
      kind: "refused",
      code: "service_down",
    });
  });
});
