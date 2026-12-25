import { describe, expect, it } from "vitest";
import {
  botChannelAnswerReaderSchema,
  botChannelAnswerSchema,
  botChannelWriteSchema,
  botChannelsResponseReaderSchema,
  botChannelsResponseSchema,
  connectorBindingDetailsAnswerReaderSchema,
  connectorBindingDetailsListResponseReaderSchema,
  connectorBindingAllowResponseReaderSchema,
  connectorBindingListQuerySchema,
  connectorBindingListResponseReaderSchema,
  connectorBindingOptionsResponseReaderSchema,
  connectorBindingStateWriteSchema,
  connectorBindingWriteSchema,
  botTelegramClaimAnswerReaderSchema,
  botTelegramClaimAnswerSchema,
  connectorBindingAllowRequestSchema,
  connectorBindingDetailsReaderSchema,
  connectorUnnamedBotResponseReaderSchema,
  connectorUnnamedBotResponseSchema,
} from "@traycer/protocol/environment/connector-bot-settings";
import type {
  BotChannel,
  ConnectorUnnamedBotResponse,
} from "@traycer/protocol/environment/connector-bot-settings";

const NOT_CONNECTED = { provider: "slack", state: "not_connected" } as const;

const DISABLED = {
  provider: "slack",
  state: "connected",
  installKey: "T1",
  enabled: false,
  handle: null,
  groupId: null,
  refusal: null,
} as const;

const ENABLED = {
  ...DISABLED,
  enabled: true,
  handle: "triage-bot",
  groupId: "S1",
} as const;

const DISCORD: BotChannel = {
  provider: "discord",
  state: "connected",
  installKey: "D1",
  enabled: false,
};
const TEAMS: BotChannel = {
  provider: "teams",
  state: "connected",
  installKey: "M1",
  enabled: true,
};
const TELEGRAM: BotChannel = {
  provider: "telegram",
  state: "connected",
  installKey: "TG1",
  enabled: true,
  handle: "triage_bot",
};

const BOT = {
  taskId: "task-1",
  botOwnerKey: "owner-1",
  botChatId: "chat-1",
} as const;

describe("bot channels response", () => {
  it("accepts an empty list as the answer for a bot Slack is not offered to", () => {
    expect(botChannelsResponseSchema.parse({ channels: [] })).toEqual({
      channels: [],
    });
  });

  it("accepts a not_connected entry that has exactly its two keys", () => {
    expect(
      botChannelsResponseSchema.parse({ channels: [NOT_CONNECTED] }),
    ).toEqual({ channels: [NOT_CONNECTED] });
  });

  it("refuses a not_connected entry with a third key", () => {
    expect(
      botChannelsResponseReaderSchema.safeParse({
        channels: [{ ...NOT_CONNECTED, installKey: "T1" }],
      }).success,
    ).toBe(false);
  });

  it("refuses an extra key on a connected entry, even for the reader", () => {
    const withExtra = { ...ENABLED, workspaceName: "acme" };
    expect(
      botChannelsResponseSchema.safeParse({ channels: [withExtra] }).success,
    ).toBe(false);
    expect(
      botChannelsResponseReaderSchema.safeParse({ channels: [withExtra] })
        .success,
    ).toBe(false);
  });

  it("accepts four providers in the server's order", () => {
    const channels = [NOT_CONNECTED, DISCORD, TELEGRAM, TEAMS];
    expect(botChannelsResponseSchema.parse({ channels })).toEqual({ channels });
  });

  it("refuses a duplicate provider and a fifth entry", () => {
    expect(
      botChannelsResponseReaderSchema.safeParse({
        channels: [NOT_CONNECTED, DISCORD, TELEGRAM, TEAMS, ENABLED],
      }).success,
    ).toBe(false);
    expect(
      botChannelsResponseReaderSchema.safeParse({
        channels: [DISABLED, ENABLED],
      }).success,
    ).toBe(false);
  });

  it("requires Telegram's connected handle and refuses extra Discord or Teams keys", () => {
    expect(
      botChannelsResponseReaderSchema.safeParse({
        channels: [
          {
            provider: "telegram",
            state: "connected",
            installKey: "TG1",
            enabled: true,
          },
        ],
      }).success,
    ).toBe(false);
    for (const channel of [DISCORD, TEAMS]) {
      expect(
        botChannelsResponseReaderSchema.safeParse({
          channels: [{ ...channel, extra: "unexpected" }],
        }).success,
      ).toBe(false);
    }
  });

  it("refuses a state this build does not know instead of reading it as another", () => {
    expect(
      botChannelsResponseReaderSchema.safeParse({
        channels: [{ provider: "slack", state: "suspended" }],
      }).success,
    ).toBe(false);
  });

  it("lets the reader ignore a key added beside channels", () => {
    expect(
      botChannelsResponseReaderSchema.parse({
        channels: [NOT_CONNECTED],
        generatedAt: "2026-12-12T08:30:00.000Z",
      }),
    ).toEqual({ channels: [NOT_CONNECTED] });
  });

  it("refuses a refusal this build does not name", () => {
    expect(
      botChannelsResponseReaderSchema.safeParse({
        channels: [{ ...DISABLED, refusal: "rate_limited" }],
      }).success,
    ).toBe(false);
  });
});

describe("bot channel write", () => {
  const enable = {
    ...BOT,
    provider: "slack",
    installKey: "T1",
    enabled: true,
    handle: "triage-bot",
  } as const;
  const disable = { ...enable, enabled: false, handle: null } as const;

  it("accepts enabling with a handle and disabling with none", () => {
    expect(botChannelWriteSchema.parse(enable)).toEqual(enable);
    expect(botChannelWriteSchema.parse(disable)).toEqual(disable);
  });

  it("refuses enabling without a handle and disabling with one", () => {
    expect(
      botChannelWriteSchema.safeParse({ ...enable, handle: null }).success,
    ).toBe(false);
    expect(
      botChannelWriteSchema.safeParse({ ...disable, handle: "triage-bot" })
        .success,
    ).toBe(false);
  });

  it("accepts handles of lowercase letters, digits, dots, underscores and hyphens up to 80 characters", () => {
    for (const handle of [
      "a",
      "0bot",
      "triage-bot",
      "on_call.v2",
      "a".repeat(80),
    ]) {
      expect(
        botChannelWriteSchema.safeParse({ ...enable, handle }).success,
      ).toBe(true);
    }
  });

  it("refuses a handle the server does not take", () => {
    for (const handle of [
      "",
      "has space",
      "a@b",
      "@triage",
      "<x>",
      "a|b",
      "a&b",
      "Triage-Bot",
      "-lead",
      ".lead",
      "_lead",
      "a".repeat(81),
      "traycer-retired-abc",
      "traycer-retired-",
    ]) {
      expect(
        botChannelWriteSchema.safeParse({ ...enable, handle }).success,
      ).toBe(false);
    }
  });

  it("holds a read channel's handle to the same rule", () => {
    for (const handle of ["Triage-Bot", "traycer-retired-abc"]) {
      expect(
        botChannelsResponseReaderSchema.safeParse({
          channels: [{ ...ENABLED, handle }],
        }).success,
      ).toBe(false);
    }
  });

  it("carries no environment id: a write that names one is refused", () => {
    expect(
      botChannelWriteSchema.safeParse({ ...enable, environmentId: "env-1" })
        .success,
    ).toBe(false);
  });

  it("requires scope keys for Discord and team plus scope keys for Teams enables", () => {
    const discord = {
      ...BOT,
      provider: "discord",
      installKey: "D1",
      enabled: true,
      scopeKey: "channel:C1",
    } as const;
    const teams = {
      ...BOT,
      provider: "teams",
      installKey: "M1",
      enabled: true,
      teamKey: "team:T1",
      scopeKey: "channel:C1",
    } as const;
    expect(botChannelWriteSchema.parse(discord)).toEqual(discord);
    expect(botChannelWriteSchema.parse(teams)).toEqual(teams);
    expect(
      botChannelWriteSchema.safeParse({ ...discord, scopeKey: undefined })
        .success,
    ).toBe(false);
    expect(
      botChannelWriteSchema.safeParse({ ...teams, teamKey: undefined }).success,
    ).toBe(false);
    expect(
      botChannelWriteSchema.safeParse({ ...teams, scopeKey: undefined })
        .success,
    ).toBe(false);
  });

  it("keeps Telegram enable and Discord or Teams disable writes minimal", () => {
    for (const write of [
      { ...BOT, provider: "telegram", installKey: "TG1", enabled: true },
      { ...BOT, provider: "discord", installKey: "D1", enabled: false },
      { ...BOT, provider: "teams", installKey: "M1", enabled: false },
    ]) {
      expect(botChannelWriteSchema.parse(write)).toEqual(write);
    }
    for (const write of [
      { ...BOT, provider: "discord", installKey: "D1", enabled: true },
      { ...BOT, provider: "teams", installKey: "M1", enabled: true },
    ]) {
      expect(botChannelWriteSchema.safeParse(write).success).toBe(false);
    }
  });
});

describe("Telegram claim answer", () => {
  it("accepts only HTTPS links on t.me", () => {
    const url = "https://t.me/claim?start=abc";
    expect(botTelegramClaimAnswerSchema.parse({ url })).toEqual({ url });
    for (const rejected of ["http://t.me/claim", "https://example.com/claim"]) {
      expect(
        botTelegramClaimAnswerReaderSchema.safeParse({ url: rejected }).success,
      ).toBe(false);
    }
  });
});

describe("bot channel answer", () => {
  it("accepts a settled enabled channel and a settled disabled one", () => {
    expect(botChannelAnswerSchema.parse({ channel: ENABLED })).toEqual({
      channel: ENABLED,
    });
    expect(botChannelAnswerSchema.parse({ channel: DISABLED })).toEqual({
      channel: DISABLED,
    });
  });

  it("refuses an answer Slack has not settled", () => {
    const unsettled = [
      { ...ENABLED, handle: null },
      { ...ENABLED, groupId: null },
      { ...DISABLED, handle: "triage-bot" },
      { ...DISABLED, groupId: "S1" },
    ];
    for (const channel of unsettled) {
      expect(botChannelAnswerSchema.safeParse({ channel }).success).toBe(false);
      expect(botChannelAnswerReaderSchema.safeParse({ channel }).success).toBe(
        false,
      );
    }
  });

  it("refuses a not_connected entry as a write's answer", () => {
    expect(
      botChannelAnswerReaderSchema.safeParse({ channel: NOT_CONNECTED })
        .success,
    ).toBe(false);
  });
});

describe("connector binding wire", () => {
  const binding = {
    id: "binding-1",
    provider: "slack",
    installKey: "T1",
    ...BOT,
    scopeKey: "channel:C1",
    triggers: [{ kind: "mention", parameters: {} }],
    createdByUserId: "user-1",
    createdAt: "2026-12-12T08:30:00.000Z",
    updatedAt: "2026-12-12T08:30:00.000Z",
  } as const;

  it("accepts an optional trimmed proposal reference on the strict list query", () => {
    expect(connectorBindingListQuerySchema.parse(BOT)).toEqual(BOT);
    expect(
      connectorBindingListQuerySchema.parse({
        ...BOT,
        proposalRef: " card-1 ",
      }),
    ).toEqual({ ...BOT, proposalRef: "card-1" });
    for (const invalid of [
      { ...BOT, environmentId: "env-1" },
      { ...BOT, proposalRef: " " },
      { ...BOT, proposalRef: "x".repeat(65) },
    ]) {
      expect(connectorBindingListQuerySchema.safeParse(invalid).success).toBe(
        false,
      );
    }
  });

  it("takes a write without an environment id and refuses one that names it", () => {
    expect(connectorBindingWriteSchema.parse(binding)).toEqual(binding);
    expect(
      connectorBindingWriteSchema.safeParse({
        ...binding,
        environmentId: "env-1",
      }).success,
    ).toBe(false);
  });

  it("keeps binding writes strict and separate from server-owned state", () => {
    expect(
      connectorBindingWriteSchema.safeParse({
        ...binding,
        paused: true,
        origin: "chat",
      }).success,
    ).toBe(false);

    const state = {
      ...BOT,
      bindingId: binding.id,
      paused: true,
      updatedAt: binding.updatedAt,
    };
    expect(connectorBindingStateWriteSchema.parse(state)).toEqual(state);
    for (const invalid of [
      { ...state, taskId: undefined },
      { ...state, botOwnerKey: undefined },
      { ...state, botChatId: undefined },
      { ...state, bindingId: undefined },
      { ...state, paused: undefined },
      { ...state, updatedAt: undefined },
      { ...state, origin: "chat" },
      { ...state, extra: true },
    ]) {
      expect(connectorBindingStateWriteSchema.safeParse(invalid).success).toBe(
        false,
      );
    }
  });

  it("reads pause and origin with safe defaults and exposes server support", () => {
    expect(
      connectorBindingDetailsListResponseReaderSchema.parse({
        bindings: [binding],
      }),
    ).toEqual({
      bindings: [{ ...binding, paused: false, origin: "manual" }],
      supportsPause: false,
    });
    expect(
      connectorBindingDetailsListResponseReaderSchema.parse({
        bindings: [{ ...binding, paused: true, origin: "chat", extra: true }],
        supportsPause: true,
        futureField: true,
      }),
    ).toEqual({
      bindings: [{ ...binding, paused: true, origin: "chat" }],
      supportsPause: true,
    });
    expect(
      connectorBindingDetailsAnswerReaderSchema.parse({
        binding: { ...binding, paused: true, origin: "chat" },
      }),
    ).toEqual({ binding: { ...binding, paused: true, origin: "chat" } });
  });

  it("reads Allow's detailed binding and preserves alreadyAdded", () => {
    for (const alreadyAdded of [false, true]) {
      expect(
        connectorBindingAllowResponseReaderSchema.parse({
          binding: { ...binding, paused: false, origin: "chat" },
          alreadyAdded,
        }),
      ).toEqual({
        binding: { ...binding, paused: false, origin: "chat" },
        alreadyAdded,
      });
    }
    for (const response of [
      { binding: { ...binding, paused: false, origin: "chat" } },
      {
        binding: { ...binding, paused: false, origin: "chat" },
        alreadyAdded: "yes",
      },
      {
        binding: { ...binding, paused: false, origin: "invalid" },
        alreadyAdded: false,
      },
    ]) {
      expect(
        connectorBindingAllowResponseReaderSchema.safeParse(response).success,
      ).toBe(false);
    }
  });

  it("reads explicit proposal decisions and requires a bound decision to match one visible row", () => {
    for (const state of ["unseen", "removed", "disconnected"] as const) {
      expect(
        connectorBindingDetailsListResponseReaderSchema.parse({
          bindings: [binding],
          proposalDecision: { state },
        }).proposalDecision,
      ).toEqual({ state });
    }

    const bound = {
      state: "bound",
      bindingId: binding.id,
      createdAt: binding.createdAt,
    } as const;
    expect(
      connectorBindingDetailsListResponseReaderSchema.parse({
        bindings: [binding],
        proposalDecision: bound,
      }).proposalDecision,
    ).toEqual(bound);
    for (const response of [
      { bindings: [], proposalDecision: bound },
      {
        bindings: [binding],
        proposalDecision: { ...bound, createdAt: "2026-12-12T08:31:00.000Z" },
      },
      {
        bindings: [
          binding,
          { ...binding, createdAt: "2026-12-12T08:31:00.000Z" },
        ],
        proposalDecision: bound,
      },
    ]) {
      expect(
        connectorBindingDetailsListResponseReaderSchema.safeParse(response)
          .success,
      ).toBe(false);
    }
  });

  it("reads a list whose bindings carry the resolved environment, dropping it", () => {
    expect(
      connectorBindingListResponseReaderSchema.parse({
        bindings: [
          {
            ...binding,
            environmentId: "env-1",
            paused: true,
            origin: "chat",
          },
        ],
        supportsPause: true,
      }),
    ).toEqual({ bindings: [binding] });
  });

  it("accepts the strict Allow request keyed by the proposal and rule", () => {
    const request = {
      ...BOT,
      proposalRef: "proposal-block-1",
      installKey: "install-1",
      installSnapshot: {
        state: "connected",
        installKeys: ["install-1"],
      },
      catalogueId: "sentry",
      scopeKey: "project:checkout-web",
      eventKind: "issue.created",
      filters: { levels: ["fatal"] },
    };

    expect(connectorBindingAllowRequestSchema.parse(request)).toEqual(request);
    expect(
      connectorBindingAllowRequestSchema.safeParse({
        ...request,
        scopeKind: "project",
      }).success,
    ).toBe(false);
    expect(
      connectorBindingAllowRequestSchema.safeParse({
        ...request,
        unreviewed: true,
      }).success,
    ).toBe(false);
  });

  it("reads originRef through the detail readers while leaving the legacy reader separate", () => {
    const details = {
      ...binding,
      paused: false,
      origin: "chat",
      originRef: "proposal-block-1",
    };

    expect(connectorBindingDetailsReaderSchema.parse(details)).toEqual(details);
    expect(
      connectorBindingDetailsReaderSchema.parse({
        ...details,
        originRef: null,
      }),
    ).toEqual({ ...details, originRef: null });
    const olderDetails = connectorBindingDetailsReaderSchema.parse(binding);
    expect(olderDetails).toMatchObject({ paused: false, origin: "manual" });
    expect(olderDetails).not.toHaveProperty("originRef");
    expect(
      connectorBindingDetailsListResponseReaderSchema.parse({
        bindings: [details],
      }),
    ).toEqual({ bindings: [details], supportsPause: false });
    expect(
      connectorBindingDetailsAnswerReaderSchema.parse({ binding: details }),
    ).toEqual({ binding: details });
    expect(
      connectorBindingListResponseReaderSchema.parse({
        bindings: [details],
      }),
    ).toEqual({ bindings: [binding] });
    expect(connectorBindingWriteSchema.safeParse(details).success).toBe(false);
  });

  it("reads an options page and drops a key added to an option", () => {
    expect(
      connectorBindingOptionsResponseReaderSchema.parse({
        options: [{ key: "channel:C1", label: "general", private: true }],
        nextCursor: null,
      }),
    ).toEqual({
      options: [{ key: "channel:C1", label: "general" }],
      nextCursor: null,
    });
  });
});

describe("the answer about Linear's unnamed bot", () => {
  const bot = { taskId: "task-1", botOwnerKey: "owner-1", botChatId: "c-1" };
  const older = {
    kind: "bot",
    bot,
    name: "Reviewer",
    stored: true,
    canChange: true,
  };
  const choice = { bot, name: "Reviewer" };

  it.each([
    { ...older, choices: [choice] },
    { kind: "nobody", canChange: false },
    { kind: "none", canChange: false },
  ])("is read as $kind, without a newer server's keys", (answer) => {
    expect(connectorUnnamedBotResponseSchema.parse(answer)).toStrictEqual(
      answer,
    );
    const later = { ...bot, later: true };
    const read: ConnectorUnnamedBotResponse =
      connectorUnnamedBotResponseReaderSchema.parse({
        ...answer,
        later: true,
        ...(answer.kind === "bot" && {
          bot: later,
          choices: [{ ...choice, bot: later, later: true }],
        }),
      });
    expect(read).toStrictEqual(answer);
  });

  it("refuses a bot answer that omits choices", () => {
    expect(
      connectorUnnamedBotResponseReaderSchema.safeParse(older).success,
    ).toBe(false);
  });
});
