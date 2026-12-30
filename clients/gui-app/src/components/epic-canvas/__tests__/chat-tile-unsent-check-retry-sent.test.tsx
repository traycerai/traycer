import "./chat-tile-evicted-send-stubs";
import { waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { readUnsentMessage } from "@/stores/chats/unsent-message-store";
import { FIRST_TEXT } from "./chat-tile-evicted-send-support";
import { ready } from "./chat-tile-unsent-check-retry-support";

it("discards the old answer when Send again sends A", async () => {
  const { click, reply, sends, first } = await ready();
  click("Send again");
  await waitFor(() => expect(sends()).toEqual([FIRST_TEXT, FIRST_TEXT]));
  const saved = readUnsentMessage(first.messageId);
  expect(saved).not.toBeNull();
  await reply("accepted");
  expect(readUnsentMessage(first.messageId)).toEqual(saved);
  expect(sends()).toEqual([FIRST_TEXT, FIRST_TEXT]);
});
