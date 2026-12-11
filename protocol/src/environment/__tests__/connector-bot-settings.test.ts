import { describe, expect, it } from "vitest";
import {
  botChannelAnswerReaderSchema,
  botChannelAnswerSchema,
  botChannelWriteSchema,
  botChannelsResponseReaderSchema,
  botChannelsResponseSchema,
  connectorBindingListResponseReaderSchema,
  connectorBindingOptionsResponseReaderSchema,
  connectorBindingWriteSchema,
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

  it("refuses more than one entry, because an environment has one Slack account", () => {
    expect(
      botChannelsResponseReaderSchema.safeParse({
        channels: [DISABLED, ENABLED],
      }).success,
    ).toBe(false);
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

  it("takes a write without an environment id and refuses one that names it", () => {
    expect(connectorBindingWriteSchema.parse(binding)).toEqual(binding);
    expect(
      connectorBindingWriteSchema.safeParse({
        ...binding,
        environmentId: "env-1",
      }).success,
    ).toBe(false);
  });

  it("reads a list whose bindings carry the resolved environment, dropping it", () => {
    expect(
      connectorBindingListResponseReaderSchema.parse({
        bindings: [{ ...binding, environmentId: "env-1" }],
      }),
    ).toEqual({ bindings: [binding] });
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
