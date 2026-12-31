import { describe, expect, it } from "vitest";
import { parseChatLink } from "../chat-link";

const EPIC_ID = "550e8400-e29b-41d4-a716-446655440000";
const BOT_CHAT_ID = "6ba7b810-9dad-41d1-80b4-00c04fd430c8";
const CHAT_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const LINK = `traycer://open/${EPIC_ID}/${BOT_CHAT_ID}/${CHAT_ID}`;

describe("parseChatLink", () => {
  it.each([
    ["a chat of the bot", CHAT_ID],
    ["the bot's own chat", BOT_CHAT_ID],
  ])("reads a link to %s", (_label, chatId) => {
    expect(
      parseChatLink(
        `traycer://open/${EPIC_ID}/${BOT_CHAT_ID}/${chatId}`,
        "traycer",
      ),
    ).toEqual({
      kind: "chatLink",
      epicId: EPIC_ID,
      botChatId: BOT_CHAT_ID,
      chatId,
    });
  });

  it.each([
    ["another scheme", LINK.replace("traycer://", "traycer-dev://")],
    ["two ids", `traycer://open/${EPIC_ID}/${BOT_CHAT_ID}`],
    ["four ids", `${LINK}/${CHAT_ID}`],
    ["a trailing slash", `${LINK}/`],
    ["a query", `${LINK}?from=slack`],
    ["a fragment", `${LINK}#top`],
    ["an uppercase id", LINK.replace(CHAT_ID, CHAT_ID.toUpperCase())],
    ["an id that is not a UUID", LINK.replace(CHAT_ID, "chat-1")],
    ["a dot segment", `traycer://open/${EPIC_ID}/../${CHAT_ID}`],
    ["a percent-encoded id", LINK.replace("-", "%2D")],
    ["a trailing newline", `${LINK}\n`],
    ["a trailing space", `${LINK} `],
    ["open spelled in capitals", LINK.replace("//open/", "//Open/")],
    ["another word than open", LINK.replace("//open/", "//opened/")],
  ])("refuses %s", (_label, url) => {
    expect(parseChatLink(url, "traycer")).toBeNull();
  });
});
