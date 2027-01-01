import { it, expect } from "vitest";
import { act } from "@testing-library/react";
import {
  required,
  installCutoff,
  retainReader,
} from "./chat-return-cutoff-support";
import { EPIC_ID, CHAT_ARTIFACT, HOST_ID } from "./chat-tile-test-support";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  installChatOpenExpectation,
  discardUnplacedChatOpenExpectation,
  readChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";

installCutoff();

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

it("a task reporting the chat evicted revokes the live reader", async () => {
  const chat = await retainReader();
  const task = required(getOpenEpicRegistry().peek(EPIC_ID)).store;
  act(() => task.setState({ evictedChatIds: new Set([CHAT_ARTIFACT.id]) }));
  chat.released();
});

it("retiring an expectation before render cannot restore the original reader", async () => {
  const chat = await retainReader();
  const key = { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id, hostId: HOST_ID };
  act(() => {
    const filed = installChatOpenExpectation(
      key,
      { ownerUserId: "owner-1", publicId: null },
      "chat",
    );
    expect(filed.kind).toBe("filed");
    discardUnplacedChatOpenExpectation(filed, { kind: "not-placed" });
    expect(readChatOpenExpectation(key)).toBeNull();
  });
  chat.released();
});
