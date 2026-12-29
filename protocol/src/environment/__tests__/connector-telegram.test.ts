import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  telegramBotsResponseReaderSchema,
  telegramBotsResponseSchema,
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

describe("the bots in Telegram", () => {
  const at = "2026-12-12T08:30:00+02:00";
  const list = (...taken: readonly object[]) => ({
    connected: 3,
    waiting: [],
    taken,
  });
  const active = { ...bot, activity: { lastAt: at, addedAt: null } };

  it("tells unknown, never active and active bots apart", () => {
    const written = list(
      bot,
      { ...bot, botChatId: "new", activity: { lastAt: null, addedAt: at } },
      { ...active, botChatId: "active" },
    );
    expect(telegramBotsResponseSchema.parse(written)).toEqual(written);
    expect(telegramBotsResponseReaderSchema.parse(written)).toEqual(written);
  });

  it("keeps a bot whose times it can't read, without them", () => {
    expect(
      telegramBotsResponseReaderSchema.parse(
        list(
          { ...active, activity: { ...active.activity, later: 1 } },
          { ...bot, activity: { lastAt: "yesterday", addedAt: null } },
        ),
      ),
    ).toEqual(list(active, bot));
  });

  // Why the server waits to be asked: a dashboard's answer passes through one.
  it("is refused by a strict reader from before the times", () => {
    const earlier = z.strictObject({
      connected: z.number(),
      waiting: z.array(z.never()),
      taken: z.array(
        z.strictObject({
          taskId: z.string(),
          botOwnerKey: z.string(),
          botChatId: z.string(),
        }),
      ),
    });
    expect(earlier.safeParse(list(bot)).success).toBe(true);
    expect(earlier.safeParse(list(active)).success).toBe(false);
  });
});
