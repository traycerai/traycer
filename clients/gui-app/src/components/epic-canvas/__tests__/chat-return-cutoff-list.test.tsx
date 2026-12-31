import { it, expect } from "vitest";
import { act } from "@testing-library/react";
import {
  required,
  installCutoff,
  retainReader,
  openReturningChat,
} from "./chat-return-cutoff-support";
import {
  EPIC_ID,
  CHAT_ARTIFACT,
  HOST_ID,
  chatHarness,
} from "./chat-tile-test-support";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { installChatOpenExpectation } from "@/lib/chats/chat-open-expectations";

installCutoff();

it.each(["before", "after"])(
  "a list recovers %s expiry with no change to the lease",
  async (when) => {
    const chat = await openReturningChat();
    await chat.content("Recovered", true);
    const streams = chatHarness.streamCreations();
    if (when === "after") await chat.expire();
    act(() => chat.fail(false));
    if (when === "before") await chat.expire();
    chat.check();
    act(() => chat.replace());
    chat.check();
    expect(chatHarness.streamCreations()).toBe(streams);
  },
);

it("a changed expectation cannot open another owner under retention", async () => {
  const chat = await retainReader();
  const gen = chat.handle.sessionGeneration;
  act(() => {
    const result = installChatOpenExpectation(
      { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id, hostId: HOST_ID },
      { ownerUserId: "owner-1", publicId: null },
      "chat",
    );
    expect(result.kind).toBe("filed");
  });
  expect(chat.entry()?.session.sessionGeneration ?? gen).toBe(gen);
  chat.released();
});

it.each(["list", "removal"])(
  "a coalesced %s change retires the reader in either order",
  async (first) => {
    const chat = await retainReader();
    const revoke = () => chat.authority.removeLocalRegistration();
    act(() => {
      if (first === "removal") revoke();
      chat.fail(false);
      if (first === "list") revoke();
      chat.fail(true);
      chat.authority.publishRegistry([HOST_ID]);
    });
    chat.released();
  },
);

it("a task reporting the chat evicted revokes the live reader", async () => {
  const chat = await retainReader();
  const task = required(getOpenEpicRegistry().peek(EPIC_ID)).store;
  act(() => task.setState({ evictedChatIds: new Set([CHAT_ARTIFACT.id]) }));
  chat.released();
});
