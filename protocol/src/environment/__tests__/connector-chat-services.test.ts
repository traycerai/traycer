import { describe, expect, it } from "vitest";
import {
  chatServiceAnswerReaderSchema,
  chatServicesOf,
  chatServicesEntryOf,
  chatServicesResponseSchema,
  chatServicesResponseReaderSchema,
  waitingBotsResponseReaderSchema,
  type ChatService,
  type WaitingBot,
} from "@traycer/protocol/environment/connector-chat-services";

const SERVICE: ChatService = {
  provider: "slack",
  canEdit: false,
  account: "Acme",
  reconnect: false,
  whoCanConnect: null,
  organisationWide: false,
  waiting: {
    for: "workspace",
    turnedDown: false,
  },
  permissions: null,
  permissionsTurnedDown: true,
  pausedSince: null,
  removed: false,
  requestText: "Please approve Traycer.",
  channels: 2,
  threads: 1,
  everything: ["#eng"],
};

const BOT = { botOwnerKey: "owner-1", botChatId: "chat-1" };

describe("reading a bot's chat services", () => {
  it("keeps failures on the right bot and rejects a contradictory status", () => {
    const other = {
      ...BOT,
      botOwnerKey: "other",
      services: [],
      failed: ["slack"],
    };
    const answer = { bots: [{ ...BOT, services: [SERVICE] }, other] };
    const { bots } = chatServicesResponseReaderSchema.parse({
      bots: [answer.bots[0], { ...other, failed: ["slack", "future"] }],
    });
    expect(bots).toEqual(chatServicesResponseSchema.parse(answer).bots);
    expect(chatServicesEntryOf(bots, { ...other, taskId: "task" })).toEqual(
      other,
    );
    expect(
      chatServicesResponseReaderSchema.safeParse({
        bots: [{ ...other, services: [SERVICE] }],
      }).success,
    ).toBe(false);
  });

  it("drops the fields it does not know", () => {
    const answer = {
      later: 1,
      bots: [
        {
          ...BOT,
          later: 1,
          services: [
            {
              ...SERVICE,
              later: 1,
              waiting: { ...SERVICE.waiting, later: 1 },
            },
          ],
        },
      ],
    };

    expect(chatServicesResponseReaderSchema.parse(answer)).toEqual({
      bots: [{ ...BOT, services: [SERVICE] }],
    });
  });

  it("keeps what the admins approved for the bot", () => {
    const services = [{ ...SERVICE, waiting: null, approved: "bot" }];

    expect(
      chatServicesResponseReaderSchema.parse({ bots: [{ ...BOT, services }] }),
    ).toEqual({ bots: [{ ...BOT, services }] });
  });

  it("leaves out a service it cannot read, and keeps the bot and its others", () => {
    const unreadable = { ...SERVICE, permissions: "expired" };
    const other = { ...BOT, botChatId: "chat-2" };

    expect(
      chatServicesResponseReaderSchema.parse({
        bots: [
          { ...BOT, services: [unreadable, SERVICE] },
          { ...other, services: [unreadable] },
        ],
      }),
    ).toEqual({
      bots: [
        { ...BOT, services: [SERVICE] },
        { ...other, services: [] },
      ],
    });
  });

  it("keeps a service that hears everything in a place without a name", () => {
    const services = [{ ...SERVICE, everything: [""] }];

    expect(
      chatServicesResponseReaderSchema.parse({ bots: [{ ...BOT, services }] }),
    ).toEqual({ bots: [{ ...BOT, services }] });
  });

  it("reads a name that is no string as no name, and keeps the others", () => {
    const [bot] = chatServicesResponseReaderSchema.parse({
      bots: [{ ...BOT, services: [{ ...SERVICE, everything: [7, "#eng"] }] }],
    }).bots;

    expect(bot.services).toEqual([{ ...SERVICE, everything: ["", "#eng"] }]);
  });

  it("refuses an openUrl that is not https", () => {
    const answer = { service: SERVICE, openUrl: "http://slack.com/finish" };

    expect(chatServiceAnswerReaderSchema.safeParse(answer).success).toBe(false);
  });
});

describe("reading an environment's waiting bots", () => {
  const WAITING: WaitingBot = {
    ...BOT,
    taskId: "task-1",
    provider: "slack",
    title: "Reviewer",
    for: "workspace",
    canEdit: true,
  };

  it("drops the fields it does not know, and only the bots it cannot read", () => {
    const unreadable = { ...WAITING, provider: "matrix" };

    expect(
      waitingBotsResponseReaderSchema.parse({
        later: 1,
        bots: [unreadable, { ...WAITING, later: 1 }],
      }),
    ).toEqual({ bots: [WAITING] });
  });

  it("keeps a bot whose reason to wait it does not know, away from the workspace's", () => {
    const { bots } = waitingBotsResponseReaderSchema.parse({
      bots: [{ ...WAITING, for: "organisation" }],
    });

    expect(bots).toEqual([{ ...WAITING, for: "bot" }]);
  });
});

describe("chatServicesOf", () => {
  const bots = [
    { ...BOT, services: [SERVICE] },
    {
      ...BOT,
      botOwnerKey: "owner-2",
      services: [{ ...SERVICE, account: "Globex" }],
    },
  ];

  it("tells two bots with one chat id apart by their owner", () => {
    expect(
      chatServicesOf(bots, {
        ...BOT,
        taskId: "task-1",
        botOwnerKey: "owner-2",
      }),
    ).toEqual(bots[1].services);
  });

  it("gives no service for a bot the answer does not name", () => {
    expect(
      chatServicesOf(bots, { ...BOT, taskId: "task-1", botChatId: "chat-9" }),
    ).toEqual([]);
  });
});
