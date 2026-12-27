import { describe, expect, it } from "vitest";
import {
  telegramChannelResponseReaderSchema,
  telegramChannelResponseSchema,
  telegramClaimAnswerSchema,
  telegramDismissRequestSchema,
} from "../connector-telegram";

const setupId = "11111111-1111-4111-8111-111111111111";
const installKey = "22222222-2222-4222-8222-222222222222";
const bot = { taskId: "task", botOwnerKey: "owner", botChatId: "chat" };

describe("a bot's Telegram channel", () => {
  it("drops fields a newer server adds, which the server itself may not send", () => {
    const known = {
      canEdit: true,
      state: {
        kind: "connected",
        installKey,
        connectionId: "33333333-3333-4333-8333-333333333333",
        username: "acme_notes_bot",
        enabled: true,
        openLink: "https://t.me/acme_notes_bot",
        groups: ["Launch team"],
      },
      notices: [{ kind: "rejoin_groups", count: 3 }],
    };
    const newer = {
      ...known,
      state: { ...known.state, later: 1 },
      notices: [{ ...known.notices[0], later: 1 }],
      later: 1,
    };

    expect(telegramChannelResponseReaderSchema.parse(newer)).toEqual(known);
    expect(telegramChannelResponseSchema.safeParse(newer).success).toBe(false);
    expect(telegramChannelResponseSchema.parse(known)).toEqual(known);
  });

  it.each([
    "http://t.me/newbot/traycer_bot/notes_k4m8q2_bot",
    "https://t.me.example.com/newbot",
    "https://example.com/t.me",
    "tg://resolve?domain=notes_k4m8q2_bot",
  ])("never answers a claim with %s", (url) => {
    expect(
      telegramClaimAnswerSchema.safeParse({
        url,
        setupId,
        codeEndsAt: 1,
        setupEndsAt: 2,
      }).success,
    ).toBe(false);
  });

  it("dismisses one thing: a setup or a bot that is gone", () => {
    const accepts = (body: object) =>
      telegramDismissRequestSchema.safeParse({ ...bot, ...body }).success;

    expect(accepts({ setupId })).toBe(true);
    expect(accepts({ installKey })).toBe(true);
    expect(accepts({})).toBe(false);
    expect(accepts({ setupId, installKey })).toBe(false);
  });
});
