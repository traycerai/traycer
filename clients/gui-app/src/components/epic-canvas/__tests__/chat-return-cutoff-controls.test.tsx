import { it, expect, vi } from "vitest";
import { act, screen, fireEvent } from "@testing-library/react";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  required,
  installCutoff,
  openReturningChat,
  retainReader,
} from "./chat-return-cutoff-support";
import {
  MOCK_HOST_DIRECTORY,
  MOCK_HOST_ENTRY,
  directoryListTestState,
  HOST_ID,
  CHAT_ARTIFACT,
  openChatOnComputer,
  chatHarness,
  publishPoolDirectoryChange,
  renderChatTileWithNode,
} from "./chat-tile-test-support";
installCutoff();

it("a continuously connected tile keeps ordinary Send through failed discovery", async () => {
  directoryListTestState.entries = [MOCK_HOST_ENTRY];
  const chat = await openChatOnComputer(true, "local", true, "owner-1");
  const streams = chatHarness.streamCreations();
  act(() => {
    vi.spyOn(MOCK_HOST_DIRECTORY, "hasFailedDiscovery").mockReturnValue(true);
    publishPoolDirectoryChange();
    chat.authority.advance(3600000);
  });
  expect(chat.authority.snapshot().editorRecoveries ?? []).toHaveLength(0);
  expect(chatHarness.streamCreations()).toBe(streams);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(chatHarness.sent.filter((f) => f.kind === "send")).toHaveLength(1);
});

it("a fresh mount has no ended wait, even when the old reader has gone", async () => {
  const chat = await retainReader();
  chat.view.unmount();
  await advanceLegendListTime(0);
  act(() => chat.replace());
  renderChatTileWithNode({
    ...CHAT_ARTIFACT,
    instanceId: "new-reader",
    ownerUserId: "owner-1",
  });
  await advanceLegendListTime(0);
  expect(chat.entry()?.demand).toBeGreaterThan(0);
  expect(chatHarness.sent).toHaveLength(0);
});

it("the cutoff does not join a warm reader for a tile already waiting on the pool", async () => {
  const chat = await openReturningChat();
  await chat.expire();
  chat.released();
  const streams = chatHarness.streamCreations();
  act(() => {
    chat.authority.advance(3600000);
    publishPoolDirectoryChange();
  });
  chat.released();
  expect(chatHarness.streamCreations()).toBe(streams);
  expect(chatHarness.sent).toHaveLength(0);
});

it("a second loss is governed by the next editor deadline", async () => {
  const chat = await retainReader();
  act(() => chat.lose());
  await advanceLegendListTime(0);
  const second = required(
    chat.authority
      .snapshot()
      .editorRecoveries?.find((item) => item.hostId === HOST_ID),
  );
  expect(second.deadline).toBeGreaterThan(chat.deadline);
  act(() => {
    chat.time.mockReturnValue(second.deadline);
    chat.authority.advance(second.deadline - chat.deadline);
  });
  await advanceLegendListTime(0);
  chat.released();
});
