import "./chat-tile-evicted-send-stubs";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { installDeliveryFixture } from "./chat-tile-reconnect-delivery-support";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  SECOND_TEXT,
  textInContent,
  TEAM_CREATOR_CHAT_SOURCE,
  mountOnItsHost,
  putInComposer,
  sendFramesOf,
  streams,
} from "./chat-tile-evicted-send-support";
import {
  persistKey,
  recordMapStorageKey,
  STORE_KEYS,
} from "@/lib/persist/keys";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import { HOST_ID } from "./chat-tile-evicted-send-mock-state";
import { windowedSnapshotWith } from "@/stores/chats/__tests__/request-test-support";

installDeliveryFixture();

async function openUncertainRow(parkSecond: boolean) {
  await mountOnItsHost(ADMITTED_SAVED_CREATOR_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
  const stream = streams[0];
  stream.sendCheckProtocolSupported = true;
  const checks = () => stream.sent.filter((f) => f.kind === "checkSend");
  putInComposer(FIRST_TEXT);
  fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
  await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
  const [first] = sendFramesOf(stream);
  expect(checks()).toEqual([]);
  act(() =>
    stream.callbacks.onConnectionStatus("reconnecting", null, null, null),
  );
  if (parkSecond) {
    putInComposer(SECOND_TEXT);
    fireEvent.keyDown(screen.getByTestId("composer-editor"), { key: "Enter" });
    await screen.findByText("Sends when reconnected");
  }
  const live = __getChatSessionRegistryForTests()
    .peek(CHAT_ADDRESS.epicId, CHAT_ADDRESS.chatId, HOST_ID)
    ?.store.getState();
  const snapshot = windowedSnapshotWith(
    { ...CHAT_ADDRESS, userId: TEAM_CREATOR_CHAT_SOURCE.ownerUserId },
    { role: "owner", canAct: true },
    [],
  );
  act(() => {
    stream.callbacks.onConnectionStatus("open", null, null, null);
    stream.callbacks.onWindowedSnapshot({
      ...snapshot,
      snapshot: {
        ...snapshot.snapshot,
        worktreeBinding: live?.worktreeBinding ?? null,
        chat: {
          ...snapshot.snapshot.chat,
          hostId: HOST_ID,
          settings: live?.chat?.settings ?? null,
        },
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "allowed" },
        publication: { kind: "published" },
      },
    });
  });
  const warning = "Couldn't check whether this was sent.";
  await screen.findByText(warning);
  expect(checks()).toHaveLength(1);
  const [check] = checks();
  expect(check.target).toEqual({
    clientActionId: first.clientActionId,
    messageId: first.messageId,
  });
  return { stream, check, first, warning };
}

it("only asks about an uncertain row and never sends it again after a receipt", async () => {
  const { stream, check, first, warning } = await openUncertainRow(false);
  act(() =>
    stream.callbacks.onSendStatus?.({
      ...check,
      kind: "sendStatus",
      status: "accepted",
    }),
  );
  await waitFor(() => expect(screen.queryByText(warning)).toBeNull());
  expect(screen.queryByText(FIRST_TEXT)).toBeNull();
  expect(sendFramesOf(stream)).toEqual([first]);
});

it("releases the next message when the tombstone was written but the answer was lost", async () => {
  const { stream, check, first, warning } = await openUncertainRow(true);
  await screen.findByText("Sends after the message above.");
  expect(sendFramesOf(stream)).toEqual([first]);
  const key = recordMapStorageKey(
    persistKey(STORE_KEYS.unsentMessages),
    first.messageId,
  );
  const write = localStorage.setItem.bind(localStorage);
  const spy = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation((k, value) => {
      write(k, value);
      if (k === key && value === "null") throw Error("answer lost");
    });
  try {
    act(() =>
      stream.callbacks.onSendStatus?.({
        ...check,
        kind: "sendStatus",
        status: "accepted",
      }),
    );
    await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(2));
    expect(
      sendFramesOf(stream).map((frame) => textInContent(frame.content)),
    ).toEqual([FIRST_TEXT, SECOND_TEXT]);
    expect(screen.queryByText(warning)).toBeNull();
    expect(spy.mock.calls.filter(([k]) => k === key)).toEqual([[key, "null"]]);
  } finally {
    spy.mockRestore();
  }
});
