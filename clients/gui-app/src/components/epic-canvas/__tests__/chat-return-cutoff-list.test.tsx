import { it, expect, onTestFinished, vi } from "vitest";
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
  poolChatRoutingTestState,
} from "./chat-tile-test-support";
import { ChatServingWitnessContext } from "@/lib/chats/chat-serving-witness";
import { isChatContinuingOnItsHost } from "@/lib/chats/chat-continuing-on-host";
import { PoolChatServingWitness } from "@/lib/chats/pool-chat-serving-witness";
import {
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  installChatOpenExpectation,
  discardUnplacedChatOpenExpectation,
  readChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";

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

it("a recovered list ends retention even if the next read fails in the same commit", async () => {
  const chat = await retainReader();
  act(() => {
    chat.fail(false);
    chat.fail(true);
  });
  chat.released();
});

it("a task reporting the chat evicted revokes the live reader", async () => {
  const chat = await retainReader();
  const task = required(getOpenEpicRegistry().peek(EPIC_ID)).store;
  act(() => task.setState({ evictedChatIds: new Set([CHAT_ARTIFACT.id]) }));
  chat.released();
});

it("rechecks the task's eviction when discovery recovers at a ready lease", async () => {
  const witness = new PoolChatServingWitness();
  onTestFinished(() => witness.dispose());
  const retain = vi.spyOn(witness, "retain");
  poolChatRoutingTestState.wrapTile = (content) => (
    <ChatServingWitnessContext value={witness}>
      {content}
    </ChatServingWitnessContext>
  );
  const chat = await retainReader();
  const task = required(getOpenEpicRegistry().peek(EPIC_ID));
  handleHostIds.set(task, HOST_ID);
  act(() => {
    task.store.setState({ evictedChatIds: new Set([CHAT_ARTIFACT.id]) });
    chat.fail(false);
  });
  expect(retain).toHaveBeenCalledWith({
    epicId: EPIC_ID,
    chatId: CHAT_ARTIFACT.id,
    hostId: HOST_ID,
  });
  expect(chat.authority.snapshot().leases).toContainEqual(
    expect.objectContaining({ hostId: HOST_ID, status: "ready" }),
  );
  // An open snapshot outranks an older eviction report under ordinary routing.
  const key = { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id, hostId: HOST_ID };
  expect(isChatContinuingOnItsHost(key)).toBe(true);
  chat.check();
  act(() => {
    chat.owner.onConnectionStatus("reconnecting", null, null, null);
    task.store.setState({ evictedChatIds: new Set([CHAT_ARTIFACT.id]) });
  });
  expect(isChatContinuingOnItsHost(key)).toBe(false);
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
