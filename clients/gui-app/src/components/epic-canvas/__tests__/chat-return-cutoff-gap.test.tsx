import { it, expect, vi } from "vitest";
import { act, screen } from "@testing-library/react";
import {
  installCutoff,
  retainReader,
  required,
  openUninterruptedLocalChat,
} from "./chat-return-cutoff-support";
import {
  MOCK_HOST_DIRECTORY,
  MOCK_HOST_ENTRY,
  HOST_ID,
  CHAT_ARTIFACT,
  EPIC_ID,
  chatHarness,
  publishPoolDirectoryChange,
} from "./chat-tile-test-support";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";

installCutoff();

function hidePersonalRow() {
  const find = MOCK_HOST_DIRECTORY.findById;
  const spy = vi
    .spyOn(MOCK_HOST_DIRECTORY, "findById")
    .mockImplementation((id) => (id === HOST_ID ? null : find(id)));
  publishPoolDirectoryChange();
  return () => {
    spy.mockRestore();
    publishPoolDirectoryChange();
  };
}

it("loses continuity through a personal row gap even with a ready sibling", async () => {
  const chat = await retainReader();
  const editor = screen.getByTestId("composer-editor");
  act(() => chat.authority.connectOtherWindowFirst(HOST_ID));
  const primary = chat.handle.sessionGeneration;
  let restore: (() => void) | undefined;
  act(() => {
    restore = hidePersonalRow();
  });
  expect(screen.getByTestId("composer-editor") === editor).toBe(true);
  expect(
    screen.getByRole("button", { name: "Send" }).hasAttribute("disabled"),
  ).toBe(true);
  act(required(restore));
  expect(chat.authority.snapshot().leases).toContainEqual(
    expect.objectContaining({ hostId: HOST_ID, status: "ready" }),
  );
  chat.released();
  expect(chat.entry()?.session.sessionGeneration ?? primary).toBe(primary);
  expect(chatHarness.sent).toHaveLength(0);
});

it("showing a personal editor through a gap alone cannot count as a recovered reader", async () => {
  const chat = await openUninterruptedLocalChat();
  const editor = screen.getByTestId("composer-editor");
  const demand = () =>
    getChatSessionRegistry().peekOwner(EPIC_ID, CHAT_ARTIFACT.id, HOST_ID)
      ?.demand;
  expect(demand()).toBe(2);
  let restore: (() => void) | undefined;
  act(() => {
    vi.spyOn(MOCK_HOST_DIRECTORY, "hasFailedDiscovery").mockReturnValue(true);
    restore = hidePersonalRow();
  });
  expect(chat.authority.snapshot().editorRecoveries ?? []).toHaveLength(0);
  expect(screen.getByTestId("composer-editor") === editor).toBe(true);
  expect(
    screen.getByRole("button", { name: "Send" }).hasAttribute("disabled"),
  ).toBe(true);
  act(required(restore));
  expect(demand() ?? 0).toBeLessThan(2);
  expect(chatHarness.sent).toHaveLength(0);
});

it("a URL change and restoration with the same PID retires the primary", async () => {
  const chat = await retainReader();
  const generation = chat.service.localEndpointSequence;
  act(() => {
    chat.publish("ws://127.0.0.1:2/rpc");
    chat.publish(MOCK_HOST_ENTRY.websocketUrl);
  });
  expect(chat.service.localEndpointSequence).toBe(generation + 2);
  chat.released();
});

it("a missing row restored in one render still ends retention", async () => {
  const chat = await retainReader();
  act(() => {
    const restore = hidePersonalRow();
    restore();
  });
  chat.released();
});
